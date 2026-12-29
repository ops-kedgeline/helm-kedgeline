"""The bridge against a small stand-in for the server: first with
scripted glasses, then with the emulator."""
import json
import os
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from conftest import FAST, ROOT, ask, card, info, info_bar, main_lua, note, page, wait_for

from bridge import relay as relay_module
from bridge.api import Api
from bridge.link import EmulatorLink
from bridge.messages import encode, encode_info_bar, parse
from bridge.relay import Relay

TOKEN = "device-token"


class FakeServer:
    """The device routes of the contract, with cards kept in memory."""

    def __init__(self):
        self.lock = threading.Lock()
        self.cards = []
        self.events = []  # every event as received, retries included
        self.applied = set()  # event_ids
        self.glances = {}  # event_id -> reply
        self.glance_ids = []
        self.info_bars = []  # the body of each request
        self.replies = {}  # what the wearer says -> the card the server makes of it
        self.problems = []  # one per coming POST: "503", "409", "drop" or "applied, then drop"
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                self.reply(*fake.next(self))

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                problem = fake.problems.pop(0) if fake.problems else None
                result = None
                if problem in (None, "applied, then drop"):
                    result = fake.post(self, body)
                else:
                    fake.note(self.path, body)
                if problem in ("503", "409"):
                    self.reply(int(problem), {"error": "Starting" if problem == "503" else "This card is closed."})
                elif problem:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.close_connection = True
                else:
                    self.reply(*result)

            def reply(self, status, body=None):
                data = b"" if body is None else json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_):
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.http.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, daemon=True).start()

    def add(self, *pages, options=(), status="queued", confirm=False):
        with self.lock:
            made = card(*pages, id=f"card-{len(self.cards) + 1}", options=options, confirm=confirm)
            made |= {"status": status, "answer": None}
            self.cards.append(made)
            return made

    def next(self, request):
        if request.headers["Authorization"] != f"Bearer {TOKEN}":
            return 401, {"error": "Wrong token"}
        end = time.monotonic() + int(request.path.partition("?wait=")[2])
        while time.monotonic() < end:
            with self.lock:
                for card in sorted(self.cards, key=lambda c: not c["options"]):
                    if card["status"] == "queued":
                        return 200, {"card": card}
            time.sleep(0.02)
        return 204, None

    def note(self, path, body):
        """Remember a POST, whether or not it gets through."""
        if path == "/v1/device/info-bar":
            self.info_bars.append(body)
        elif path == "/v1/device/glance":
            self.glance_ids.append(body["event_id"])
        else:
            self.events.append(body)

    def post(self, request, body):
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"
        with self.lock:
            self.note(request.path, body)
            if request.path == "/v1/device/info-bar":
                waiting = [bool(c["options"]) for c in self.cards if c["status"] == "held"]
                return 200, info_bar(waiting.count(True), waiting.count(False))
            event_id = body["event_id"]
            if request.path == "/v1/device/glance":
                if event_id not in self.glances:
                    self.glances[event_id] = self.glance(body["seen"])
                return 200, self.glances[event_id]
            new = event_id not in self.applied
            if new:
                self.applied.add(event_id)
                self.apply(body)
            reply = self.replies.get(body.get("text")) or self.replies.get(body["type"])
            return 200, {"applied": new} | ({"card": reply} if reply else {})

    def apply(self, event):
        card = next((c for c in self.cards if c["id"] == event.get("card_id")), None)
        if event["type"] == "delivered":
            card["status"] = "delivered"
        elif event["type"] == "answer":
            card.update(status="answered", answer=event["option"])
        elif event["type"] in ("timeout", "later"):
            card["status"] = "held"

    def glance(self, seen):
        for card in self.cards:
            if card["options"] and card["status"] in ("held", "delivered") and card["id"] not in seen:
                return {"card": card}
        for card in self.cards:
            if not card["options"] and card["status"] == "held":
                card["status"] = "delivered"
                return {"card": card}
        return {"card": None}

    def types(self):
        return [e["type"] for e in self.events]


class ScriptedLink:
    """Glasses that do as the test says. `on_send(packet, seq)` returns the
    messages they answer with."""

    def __init__(self, on_send):
        self.on_send = on_send
        self.sent = []  # (time, packet), without the info bars
        self.bars = []

    def start(self, on_message):
        self.say = lambda words: on_message(b"\x20" + words.encode())

    def send(self, packet):
        if packet[0] == 0x0C:
            return self.bars.append(packet)
        self.sent.append((time.monotonic(), packet))
        for words in self.on_send(packet, packet[3]):
            self.say(words)

    def close(self):
        pass


@pytest.fixture
def server():
    fake = FakeServer()
    yield fake
    fake.http.shutdown()
    fake.http.server_close()


@pytest.fixture
def run(server, monkeypatch):
    """Runs the relay on a link, with short waits."""
    for name, value in dict(
        POLL_WAIT_S=1, RESEND_S=0.3, CARD_LIT_S=0.4, PAGE_LIT_S=0.4, RETRY_S=0.05, AWAY_S=0.5
    ).items():
        monkeypatch.setattr(relay_module, name, value)
    running = []

    def start(link):
        relay = Relay(Api(server.url, TOKEN), link)
        thread = threading.Thread(target=relay.run, daemon=True)
        thread.start()
        running.append((relay, thread, link))
        if isinstance(link, ScriptedLink):
            assert wait_for(lambda: hasattr(link, "say")), "the relay did not start the link"
        return link

    start.relay = lambda: running[-1][0]
    yield start
    for relay, thread, link in running:
        relay.stop()
        thread.join(3)
        assert not thread.is_alive()
        link.close()


def got(_, seq):
    return [f"got {seq} 85"]


def say(run, link, words, seq=0):
    """The wearer holds the button, speaks and presses."""
    link.say(f"talk {seq}")
    run.relay().hear(words)
    link.say(f"said {seq}")


def todos(*pages):
    return card(*pages, id="list", loops=True)


def texts(link):
    """What was sent of cards, without the numbers and options."""
    return [p[5:].decode().split("\x1f")[0] for _, p in link.sent]


# Bytes -----------------------------------------------------------------------


def test_packets_match_the_contract():
    assert encode(7, info("Hi")) == b"\x0a\x00\x04\x07\x04Hi"
    assert encode(255, ask("Ship it?", "yes", "no", confirm=True)) == b"\x0a\x00\x11\xff\x09Ship it?\x1fyes\x1fno"
    assert encode(255, ask("Ship it?", "yes"))[4] == 8
    assert encode(1, card("Now?", options=["yes", "no", "later"], rows=[2, 1])).endswith(b"Now?\x1fyes\x1eno\x1flater")
    two = card("one", "two", options=["yes"])
    assert [encode(1, two, n)[4:] for n in (0, 1)] == [b"\x0aone", b"\x08two\x1fyes"], "the options come with the last page"
    assert len(encode(1, card("x" * 500, options=["y" * 50] * 3))) <= 240
    assert len(encode(1, card("\u00e9" * 500))) <= 240
    long = card("one", "two")
    assert [encode(1, long, n)[4:] for n in (0, 1)] == [b"\x06one", b"\x00two"], "keep the first, and more follows"
    assert [encode(1, todos("one", "two"), n)[4:] for n in (0, 1)] == [b"\x02one", b"\x02two"], "goes round, and is not kept"
    assert encode(1, note("Agents are off"))[4] == 0
    full = page(*["x" * 20] + ["x" * 23] * 8 + ["x" * 20])
    assert encode(7, full)[5:].decode() == full["pages"][0], "ten full lines are not cut"
    assert parse(b"\x20got 7 85") == ("got", 7, 85)
    assert encode_info_bar(info_bar(1, 3, offset_min=-300, time=False)) == b"\x0c\x00\x1b\x3e1798148490 -300 1 3 123000"
    assert encode_info_bar(info_bar(controls={"press": "speak", "hold": "back", "double_press": "none", "tap": "next", "double_tap": "back", "triple_tap": "speak"})).endswith(b" 230132")
    assert parse(b"\x20glance") == ("glance",)
    assert parse(b"\x20said 7") == ("said", 7)
    assert parse(b"\x20bar 85") == ("bar", 85)
    for junk in b"", b"ready", b"\x20", b"\x20got 7", b"\x20got x y", b"\x20\xff":
        assert parse(junk) is None


# Scripted glasses --------------------------------------------------------------


def test_sends_again_at_once_on_awake(server, run):
    card = server.add("Hi")
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 1 else ["awake"])
    run(link)
    assert wait_for(lambda: card["status"] == "delivered")
    assert len(link.sent) == 2
    assert link.sent[0][1] == link.sent[1][1], "same seq"
    assert link.sent[1][0] - link.sent[0][0] < 0.2
    assert server.events[0]["battery"] == 85


def test_three_tries_then_a_pause_and_the_card_is_not_lost(server, run):
    card = server.add("Hi")
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    assert wait_for(lambda: len(link.sent) == 3)
    assert card["status"] == "queued" and server.events == []
    assert wait_for(lambda: card["status"] == "delivered")
    times = [t for t, _ in link.sent]
    assert len(times) == 4
    assert all(0.25 < b - a < 0.45 for a, b in zip(times[:2], times[1:3]))
    assert times[3] - times[2] > 0.75  # RESEND_S + AWAY_S


def test_a_question_is_not_shown_again_when_only_the_receipts_got_lost(server, run):
    card = server.add("Ship it?", options=["yes", "no"])
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    assert wait_for(lambda: len(link.sent) == 4)
    assert len({packet for _, packet in link.sent}) == 1, "the same seq, so the glasses know it"
    link.say(f"answer {link.sent[0][1][3]} 1")
    assert wait_for(lambda: card["answer"] == 1)


@pytest.mark.parametrize("sent_before", [1, 3])
def test_an_answer_counts_even_if_the_receipts_got_lost(server, run, sent_before):
    """Given while the bridge still tries (1), or after it gave up (3)."""
    card = server.add("Ship it?", options=["yes", "no"])
    link = run(ScriptedLink(lambda p, seq: []))
    assert wait_for(lambda: len(link.sent) == sent_before)
    if sent_before == 3:
        time.sleep(0.4)  # RESEND_S and a bit: now the bridge thinks they are away
    link.say(f"answer {link.sent[0][1][3]} 1")
    assert wait_for(lambda: card["status"] == "answered")
    assert card["answer"] == 1
    assert server.types() == ["delivered", "answer"]
    assert len(link.sent) == sent_before, "not shown again"


def test_a_question_the_wearer_asks_to_see_is_shown_again(server, run):
    card = server.add("Ship it?", options=["yes", "no"])
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    assert wait_for(lambda: len(link.sent) == 3)
    card["status"] = "held"
    time.sleep(0.4)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 4)
    assert link.sent[3][1][3] != link.sent[0][1][3], "a new seq, or the glasses would stay dark"


@pytest.mark.parametrize("problem", ["503", "drop", "applied, then drop"])
def test_retries_an_event_with_the_same_id(server, run, problem):
    server.problems = [problem, problem]
    card = server.add("Ship it?", options=["yes", "no"])
    run(ScriptedLink(lambda p, seq: [f"got {seq} 85", f"answer {seq} 1"]))
    assert wait_for(lambda: card["status"] == "answered")
    assert card["answer"] == 1
    assert server.types() == ["delivered"] * 3 + ["answer"]
    ids = [e["event_id"] for e in server.events]
    assert len(set(ids[:3])) == 1
    assert ids[3] != ids[0]


def test_a_refused_event_is_not_sent_again_and_blocks_nothing(server, run):
    server.problems = ["409"]
    card = server.add("Ship it?", options=["yes", "no"])
    run(ScriptedLink(lambda p, seq: [f"got {seq} 85", f"answer {seq} 1"]))
    assert wait_for(lambda: card["status"] == "answered")
    assert server.types() == ["delivered", "answer"]


def test_a_glance_whose_reply_got_lost_is_not_lost(server, run):
    """The server marks held cards as delivered when it answers a glance."""
    card = server.add("deploy ok", status="held")
    server.problems = ["applied, then drop"]
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 3)  # the glasses don't hear it either
    assert card["status"] == "delivered"
    time.sleep(0.5)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 4)
    assert b"deploy ok" in link.sent[3][1]
    assert len(server.glance_ids) == 3 and len(set(server.glance_ids)) == 1
    time.sleep(0.5)
    link.say("glance")
    assert wait_for(lambda: len(set(server.glance_ids)) == 2), "a new glance has a new id"


def test_one_card_at_a_time(server, run):
    for i in range(3):
        server.add(f"card {i}")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"] * 3)
    times = [t for t, _ in link.sent]
    assert len(times) == 3, "none is shown twice"
    assert all(b - a >= 0.4 for a, b in zip(times, times[1:]))


def test_nothing_is_sent_while_an_ask_is_lit(server, run):
    server.add("Ship it?", options=["yes", "no"])
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    server.add("Hi")
    time.sleep(1)
    assert len(link.sent) == 1
    link.say(f"later {link.sent[0][1][3]}")
    assert wait_for(lambda: server.types() == ["delivered", "later", "delivered"])
    assert len({e["event_id"] for e in server.events}) == 3


def test_answers_a_look_at_the_info_bar(server, run):
    server.problems = ["503"]
    server.add("rain at 4pm", status="held")
    link = run(ScriptedLink(lambda p, seq: []))
    link.say("bar 64")
    assert wait_for(lambda: link.bars == [encode_info_bar(info_bar(0, 1))])
    assert server.info_bars == [{"battery": 64}] * 2
    assert server.cards[0]["status"] == "held", "counting uses nothing up"


def test_an_old_press_is_forgotten(server, run, monkeypatch):
    monkeypatch.setattr(relay_module, "GLANCE_MAX_AGE_S", -1)
    link = run(ScriptedLink(lambda p, seq: []))
    link.say("bar 64")
    link.say("glance")
    time.sleep(0.3)
    assert server.info_bars == [] and server.glance_ids == [] and link.sent == []


def test_a_press_cuts_the_wait_for_a_card_short(server, run, monkeypatch):
    """Pressed once to darken the card, once more for the info bar, and again to glance."""
    monkeypatch.setattr(relay_module, "CARD_LIT_S", 30)
    server.add("Hi")
    server.add("rain at 4pm", status="held")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    link.say("bar 85")
    assert wait_for(lambda: len(link.bars) == 2)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 2)
    assert b"rain at 4pm" in link.sent[1][1]


def test_a_card_by_itself_is_followed_by_the_info_bar(server, run):
    server.add("rain at 4pm", status="held")
    question = server.add("Ship it?", options=["yes", "no"])
    link = run(ScriptedLink(got))
    assert wait_for(lambda: link.bars == [encode_info_bar(info_bar(0, 1))])
    assert server.info_bars == [{"battery": 85}]
    link.say(f"later {link.sent[0][1][3]}")
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 2)
    assert b"rain at 4pm" in link.sent[1][1], "on to the next one, not to the same question again"
    time.sleep(0.1)
    assert len(link.bars) == 1, "the wearer asked for that one, so the count is known"
    assert question["status"] == "held"


def test_a_card_is_shown_even_if_the_info_bar_cannot_be_had(server, run):
    server.problems = [None, "409"]  # delivered, and then the info bar
    server.add("Hi")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: len(server.info_bars) == 1)
    server.add("Two")
    assert wait_for(lambda: len(link.sent) == 2)
    assert len(link.bars) <= 1


# What the wearer says ------------------------------------------------------------


def test_the_pages_of_a_list_go_round(server, run):
    server.replies["todo"] = todos("Buy rope", "Mend the sail")
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    for sent in 1, 2, 3:
        assert wait_for(lambda: len(link.sent) == sent)
        link.say("glance")
    assert wait_for(lambda: len(link.sent) == 4)
    assert texts(link) == ["Buy rope", "Mend the sail"] * 2
    assert len({p[3] for _, p in link.sent}) == 4, "a new seq each time, or the glasses would not show it"
    assert server.types() == ["said"] and server.glance_ids == [], "the server is asked once, and told nothing it knows"


def test_after_the_last_page_of_a_long_card_comes_what_waits(server, run):
    server.add("rain at 4pm", status="held")
    server.add("one", "two")
    link = run(ScriptedLink(got))
    for sent in 1, 2:
        assert wait_for(lambda: len(link.sent) == sent)
        link.say("glance")
    assert wait_for(lambda: texts(link) == ["one", "two", "rain at 4pm"])
    assert len(server.glance_ids) == 1
    assert server.types() == ["delivered"], "only what came by itself: the server gave out the other one as shown"
    assert len(link.bars) == 1


@pytest.mark.parametrize("end", ["bar", "card"])
def test_a_card_with_pages_ends_at_a_look_or_another_card(server, run, end):
    server.replies["todo"] = todos("Buy rope", "Mend the sail")
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: len(link.sent) == 1)
    if end == "bar":
        link.say("bar 85")
    else:
        server.add("Site is down")
    assert wait_for(lambda: len(link.bars) == 1)
    link.say("glance")
    assert wait_for(lambda: len(server.glance_ids) == 1)
    assert len(link.sent) == (1 if end == "bar" else 2)


def test_a_page_whose_receipts_got_lost_is_not_shown_twice(server, run):
    """The next press can only come from glasses that show it: without it they would be dark by now."""
    server.replies["todo"] = todos("one", "two", "three")
    link = ScriptedLink(lambda p, seq: [] if 1 < len(link.sent) < 5 else got(p, seq))
    run(link)
    say(run, link, "todo")
    assert wait_for(lambda: len(link.sent) == 1)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 4), "tried three times"
    time.sleep(0.5)
    link.say("glance")
    assert wait_for(lambda: texts(link) == ["one", *["two"] * 3, "three"])


def test_what_the_words_are_about(server, run):
    server.replies = {"todo": todos("Buy rope", "Mend the sail"), "ahoy": note("Agents are off")}
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: len(link.sent) == 1)
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 2)
    say(run, link, "ahoy", link.sent[1][1][3])  # about the second page
    assert wait_for(lambda: len(link.sent) == 3)
    assert texts(link)[2] == "Agents are off"
    say(run, link, "helm hello", link.sent[2][1][3])  # about a note is about nothing
    said = lambda: [e for e in server.events if e["type"] == "said"]
    assert wait_for(lambda: len(said()) == 3)
    assert [(e.get("card_id"), e.get("page")) for e in said()] == [(None, None), ("list", 1), (None, None)]
    assert "delivered" not in server.types()
    link.say("glance")
    assert wait_for(lambda: len(server.glance_ids) == 1), "a note ends the list"


def test_an_answer_can_bring_up_another_card(server, run):
    server.add("Ship it?", options=["yes", "no"])
    server.replies["answer"] = server.add("Shipped", status="delivered")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    link.say(f"answer {link.sent[0][1][3]} 0")
    assert wait_for(lambda: texts(link) == ["Ship it?", "Shipped"])
    assert wait_for(lambda: len(link.bars) == 2), "it lights up by itself, so the info bar follows"
    server.add("Rain at 4")
    assert wait_for(lambda: texts(link) == ["Ship it?", "Shipped", "Rain at 4"]), "shown once, and nothing is stuck"


def test_a_question_as_a_reply_is_reported_and_not_shown_again(server, run):
    question = server.add("How long?", options=["5 min", "10 min"], status="delivered")
    server.replies["timer"] = question
    link = run(ScriptedLink(got))
    say(run, link, "timer")
    assert wait_for(lambda: len(link.sent) == 1)
    link.say(f"later {link.sent[0][1][3]}")
    link.say("glance")
    assert wait_for(lambda: len(server.glance_ids) == 1)
    time.sleep(0.2)
    assert len(link.sent) == 1, "the wearer just went past it"
    assert question["status"] == "held"


def test_the_same_note_is_shown_each_time(server, run):
    server.replies["ahoy"] = note("Agents are off")
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    say(run, link, "ahoy")
    assert wait_for(lambda: len(link.sent) == 3)
    assert len({p for _, p in link.sent}) == 1, "tried three times"
    time.sleep(1)
    assert len(link.sent) == 3, "and then never by itself"
    say(run, link, "ahoy")
    assert wait_for(lambda: len(link.sent) == 4)
    assert link.sent[3][1][3] != link.sent[0][1][3], "a new seq, or the glasses would stay dark"


@pytest.mark.parametrize("problem", ["503", "drop", "applied, then drop"])
def test_a_command_is_tried_again_and_its_reply_shown_once(server, run, problem):
    server.problems = [problem, problem]
    server.replies["todo"] = todos("Buy rope")
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: len(link.sent) == 1)
    time.sleep(0.3)
    assert len(link.sent) == 1
    assert server.types() == ["said"] * 3 and len({e["event_id"] for e in server.events}) == 1


def test_a_refused_command_shows_nothing_and_blocks_nothing(server, run):
    server.problems = ["409"]
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: server.types() == ["said"])
    server.add("Hi")
    assert wait_for(lambda: server.types() == ["said", "delivered"])
    assert texts(link) == ["Hi"]


def test_an_old_reply_does_not_light_the_glasses(server, run, monkeypatch, caplog):
    monkeypatch.setattr(relay_module, "GLANCE_MAX_AGE_S", -1)
    server.replies["todo"] = todos("Buy rope")
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: "too late" in caplog.text), "but it is written down"
    assert link.sent == []


@pytest.mark.parametrize("options", [(), ("yes", "no")])
def test_a_reply_waits_for_what_is_lit(server, run, options):
    server.replies["todo"] = todos("Buy rope")
    card = server.add("Site is down", options=options)
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    run.relay()._inbox.put((time.monotonic(), ("reply", server.replies["todo"])))
    time.sleep(0.2)
    assert len(link.sent) == 1
    if options:
        link.say(f"answer {link.sent[0][1][3]} 0")
    assert wait_for(lambda: len(link.sent) == 2)
    assert texts(link)[1] == "Buy rope"
    assert card["status"] == ("answered" if options else "delivered")


def test_a_card_waits_until_the_page_was_read(server, run, monkeypatch):
    monkeypatch.setattr(relay_module, "PAGE_LIT_S", 1)
    server.replies["todo"] = todos("Buy rope")
    link = run(ScriptedLink(got))
    say(run, link, "todo")
    assert wait_for(lambda: len(link.sent) == 1)
    server.add("Site is down")
    assert wait_for(lambda: len(link.sent) == 2)
    assert link.sent[1][0] - link.sent[0][0] >= 1


def test_a_reply_about_the_card_that_is_lit_comes_at_once(server, run, monkeypatch):
    monkeypatch.setattr(relay_module, "CARD_LIT_S", 30)
    server.replies["fix it"] = note("Agents are off")
    server.add("Build failed")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    say(run, link, "fix it", link.sent[0][1][3])
    assert wait_for(lambda: len(link.sent) == 2), "the card is not lit any more"


@pytest.mark.parametrize("end", ["said 0", "hush 0", None])
def test_cards_wait_while_the_wearer_speaks(server, run, monkeypatch, end):
    """The glasses keep only one until then, so a second would push the first one out."""
    monkeypatch.setattr(relay_module, "TALK_S", 30 if end else 1)
    link = run(ScriptedLink(got))
    link.say("talk 0")
    cards = [server.add("One"), server.add("Two")]
    time.sleep(0.7)
    assert link.sent == []
    if end:
        link.say(end)
    assert wait_for(lambda: all(c["status"] == "delivered" for c in cards)), "also if the glasses went away"
    assert texts(link) == ["One", "Two"]


def test_a_card_that_crossed_with_the_wearers_hold_gets_its_time_after_it(server, run):
    link = ScriptedLink(lambda p, seq: ["talk 0", *got(p, seq)] if len(link.sent) == 1 else got(p, seq))
    run(link)
    cards = [server.add("One"), server.add("Two")]
    assert wait_for(lambda: len(link.sent) == 1)
    time.sleep(0.7)
    assert len(link.sent) == 1
    done = time.monotonic()
    link.say("hush 0")
    assert wait_for(lambda: cards[1]["status"] == "delivered")
    assert link.sent[1][0] - done >= 0.4  # CARD_LIT_S


def test_a_full_screen_gets_the_time_to_read_it(server, run, monkeypatch):
    monkeypatch.setattr(relay_module, "READ", 100)
    link = run(ScriptedLink(got))
    full = server.add("x" * 150)
    after = server.add("Two")
    assert wait_for(lambda: full["status"] == "delivered")
    shown = link.sent[0][0]
    assert wait_for(lambda: after["status"] == "delivered")
    assert link.sent[1][0] - shown >= 2.4, "150 characters, and a second for the way there"


def test_a_long_question_goes_on_to_its_options(server, run):
    link = run(ScriptedLink(got))
    question = server.add("one", "two", options=["Yes", "No"])
    after = server.add("After")
    assert wait_for(lambda: question["status"] == "delivered")
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 2)
    assert texts(link) == ["one", "two"]
    time.sleep(0.5)
    assert after["status"] == "queued", "nothing comes in between"
    link.say(f"answer {link.sent[1][1][3]} 1")
    assert wait_for(lambda: question["status"] == "answered") and question["answer"] == 1
    assert [e["type"] for e in server.events if e.get("card_id") == question["id"]] == ["delivered", "answer"], "shown once"
    assert wait_for(lambda: after["status"] == "delivered")


@pytest.mark.parametrize("word", ["later", "timeout"])
def test_a_long_question_put_off_on_its_first_page(server, run, word):
    link = run(ScriptedLink(got))
    question = server.add("one", "two", options=["Yes", "No"])
    assert wait_for(lambda: question["status"] == "delivered")
    link.say(f"{word} {link.sent[0][1][3]}")
    assert wait_for(lambda: question["status"] == "held")
    time.sleep(0.3)
    assert texts(link) == ["one"]


def test_the_glasses_leave_in_the_middle_of_a_question(server, run):
    link = run(ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) == 1 else []))
    question = server.add("one", "two", options=["Yes", "No"])
    assert wait_for(lambda: question["status"] == "delivered")
    link.say("glance")
    assert wait_for(lambda: question["status"] == "held", 4), "it waits again"


def test_the_round_begins_again_after_the_last_question(server, run):
    questions = [server.add(text, options=["Yes", "No"], status="held") for text in ("One?", "Two?")]
    link = run(ScriptedLink(got))
    shown = lambda: [data for _, data in link.sent if data[0] == 0x0A]
    for number in range(1, 4):  # the third is the first again
        link.say("glance")
        assert wait_for(lambda: len(shown()) == number), number
        assert (b"One?" if number != 2 else b"Two?") in shown()[-1]
        link.say(f"later {shown()[-1][3]}")
    assert wait_for(lambda: server.types() == ["delivered", "later"] * 3)
    questions[1]["status"] = "answered"
    link.say("glance")  # only the one that was just up is left
    assert wait_for(lambda: len(server.glance_ids) == 6)
    time.sleep(0.3)
    assert len(shown()) == 3 and len(server.glance_ids) == 6, "it is not asked for ever"


# The whole way: server, bridge, emulator ---------------------------------------


@pytest.fixture
def glasses(run, tmp_path, monkeypatch):
    monkeypatch.setattr(relay_module, "CARD_LIT_S", 1.5)
    monkeypatch.setattr(relay_module, "PAGE_LIT_S", 2.5)
    monkeypatch.setattr(relay_module, "RESEND_S", 2)
    script = tmp_path / "main.lua"
    script.write_text(main_lua(**{**FAST, "ASK_S": 2, "GLANCE_S": 3}), encoding="utf-8")
    emu = run(EmulatorLink(script)).emulator
    assert wait_for(lambda: emu._button._long_cb is not None)
    time.sleep(0.2)
    return emu


def lit(emu):
    return not emu._display.power_save()


def look(emu):
    """Press for the info bar, and again for what waits."""
    emu.inject_button_single()
    assert wait_for(lambda: lit(emu))
    time.sleep(1.6)  # WAKE_S, with room for a busy computer: from here on a press is a new one
    face = emu.get_framebuffer().tobytes()
    emu.inject_button_single()
    assert wait_for(lambda: lit(emu) and emu.get_framebuffer().tobytes() != face)
    time.sleep(0.1)  # let the whole screen draw


def test_cards_arrive_one_after_another(server, glasses):
    cards = [server.add("deploy ok"), server.add("PR 12 merged")]
    assert wait_for(lambda: all(c["status"] == "delivered" for c in cards), timeout=10)
    assert server.types() == ["delivered", "delivered"]
    assert len({e["event_id"] for e in server.events}) == 2
    assert wait_for(lambda: not lit(glasses))


def test_ask_times_out_comes_back_on_a_glance_and_is_answered(server, glasses):
    card = server.add("Ship it?", options=["yes", "no"], confirm=True)
    assert wait_for(lambda: card["status"] == "delivered")
    assert wait_for(lambda: card["status"] == "held")  # timeout
    time.sleep(0.5)
    assert not lit(glasses), "it never lights the glasses again by itself"
    look(glasses)
    time.sleep(0.4)
    glasses.inject_button_single()
    time.sleep(0.4)
    glasses.inject_button_long()
    time.sleep(0.6)
    glasses.inject_button_long()
    assert wait_for(lambda: card["status"] == "answered")
    assert card["answer"] == 1
    assert server.types() == ["delivered", "timeout", "delivered", "answer"]


def test_a_look_goes_through_what_waits_one_by_one(server, glasses):
    question = server.add("Ship it?", options=["yes", "no"], status="held")
    cards = [server.add("deploy ok", status="held"), server.add("rain at 4pm", status="held")]
    look(glasses)
    time.sleep(0.3)
    for waiting in cards:  # past both options and on with "Next card", then past the first card
        assert waiting["status"] == "held"
        for _ in range(2 if waiting is cards[0] else 1):
            glasses.inject_button_single()
            time.sleep(0.4)
        if waiting is cards[0]:
            glasses.inject_button_long()
        assert wait_for(lambda: waiting["status"] == "delivered")
        time.sleep(0.4)
    assert question["status"] == "held"
    last = glasses.get_framebuffer().tobytes()
    glasses.inject_button_single()
    assert wait_for(lambda: not lit(glasses), 4), "nothing is left"
    assert len(server.glances) == 3
    assert last != glasses.get_framebuffer().tobytes()


def test_what_the_wearer_says_goes_to_the_server(server, run):
    card = server.add("Build failed")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: card["status"] == "delivered")
    relay, seq = run.relay(), link.sent[0][1][3]
    link.say(f"talk {seq}")
    relay.hear("try it")
    relay.hear("again")
    link.say(f"said {seq}")
    assert wait_for(lambda: "said" in server.types())
    link.say("talk 0")
    link.say("said 0")  # nothing was said
    link.say("talk 0")
    relay.hear("never mind")
    link.say("hush 0")
    link.say("talk 0")
    relay.hear("Hello")
    link.say("said 0")
    assert wait_for(lambda: server.types().count("said") == 2)
    said = [(e["text"], e.get("card_id")) for e in server.events if e["type"] == "said"]
    assert said == [("try it again", card["id"]), ("Hello", None)]


def test_todo_on_the_glasses(server, run, glasses):
    server.replies["todo"] = todos("Buy rope", "Mend the sail")
    look = lambda: glasses.get_framebuffer().tobytes()
    glasses.inject_button_single()
    assert wait_for(lambda: lit(glasses))
    time.sleep(1.6)
    glasses.inject_button_long()
    time.sleep(0.3)
    run.relay().hear("todo")
    glasses.inject_button_single()
    seen = []
    for _ in range(3):  # the first, the second, and the first again
        time.sleep(0.5)
        assert lit(glasses)
        seen.append(look())
        glasses.inject_button_single()
    assert seen[0] == seen[2] != seen[1]
    time.sleep(0.5)
    glasses.inject_button_double()
    time.sleep(0.3)
    assert lit(glasses), "the bar"
    glasses.inject_button_double()
    assert wait_for(lambda: not lit(glasses), 1)
    assert server.types() == ["said"] and server.glance_ids == []


def start_bridge(server, *args, **env):
    env = os.environ | {"HELM_API_URL": server.url, "HELM_DEVICE_TOKEN": TOKEN} | env
    command = [sys.executable, "-m", "bridge", *args]
    return subprocess.Popen(command, cwd=ROOT, env=env, stderr=subprocess.PIPE, text=True)


# SDL's dummy driver runs the real window code without opening a window
@pytest.mark.parametrize("args, env", [(["--headless"], {}), ([], {"SDL_VIDEODRIVER": "dummy"})])
def test_the_program_itself(server, tmp_path, args, env):
    card = server.add("Hi")
    process = start_bridge(server, *args, TEMP=str(tmp_path), **env)
    try:
        assert wait_for(lambda: card["status"] == "delivered", timeout=20)
        assert process.poll() is None
    finally:
        process.kill()
        process.communicate()


def test_the_program_needs_a_token(server):
    process = start_bridge(server, "--headless", HELM_DEVICE_TOKEN="")
    _, error = process.communicate(timeout=20)
    assert process.returncode == 1 and "HELM_DEVICE_TOKEN" in error
