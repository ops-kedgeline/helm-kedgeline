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
from conftest import FAST, ROOT, main_lua, wait_for, watch

from bridge import relay as relay_module
from bridge.api import Api
from bridge.link import EmulatorLink
from bridge.messages import encode, encode_watch, parse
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
        self.watches = []  # the body of each request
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

    def add(self, text, options=(), status="queued", confirm=False):
        with self.lock:
            card = {
                "id": f"card-{len(self.cards) + 1}",
                "kind": "ask" if options else "info",
                "text": text,
                "options": list(options),
                "confirm": confirm,
                "status": status,
                "answer": None,
            }
            self.cards.append(card)
            return card

    def next(self, request):
        if request.headers["Authorization"] != f"Bearer {TOKEN}":
            return 401, {"error": "Wrong token"}
        end = time.monotonic() + int(request.path.partition("?wait=")[2])
        while time.monotonic() < end:
            with self.lock:
                for card in sorted(self.cards, key=lambda c: c["kind"] != "ask"):
                    if card["status"] == "queued":
                        return 200, {"card": card}
            time.sleep(0.02)
        return 204, None

    def note(self, path, body):
        """Remember a POST, whether or not it gets through."""
        if path == "/v1/device/watch":
            self.watches.append(body)
        elif path == "/v1/device/glance":
            self.glance_ids.append(body["event_id"])
        else:
            self.events.append(body)

    def post(self, request, body):
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"
        with self.lock:
            self.note(request.path, body)
            if request.path == "/v1/device/watch":
                waiting = [c["kind"] for c in self.cards if c["status"] == "held"]
                return 200, watch(waiting.count("ask"), waiting.count("info"))
            event_id = body["event_id"]
            if request.path == "/v1/device/glance":
                if event_id not in self.glances:
                    self.glances[event_id] = self.glance(body["seen"])
                return 200, self.glances[event_id]
            new = event_id not in self.applied
            if new:
                self.applied.add(event_id)
                self.apply(body)
            return 200, {"applied": new}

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
            if card["kind"] == "ask" and card["status"] in ("held", "delivered") and card["id"] not in seen:
                return {"kind": "card", "card": card}
        for card in self.cards:
            if card["kind"] == "info" and card["status"] == "held":
                card["status"] = "delivered"
                return {"kind": "card", "card": card}
        return {"kind": "empty"}

    def types(self):
        return [e["type"] for e in self.events]


class ScriptedLink:
    """Glasses that do as the test says. `on_send(packet, seq)` returns the
    messages they answer with."""

    def __init__(self, on_send):
        self.on_send = on_send
        self.sent = []  # (time, packet)

    def start(self, on_message):
        self.say = lambda words: on_message(b"\x20" + words.encode())

    def send(self, packet):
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
        POLL_WAIT_S=1, RESEND_S=0.3, CARD_LIT_S=0.4, RETRY_S=0.05, AWAY_S=0.5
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


# Bytes -----------------------------------------------------------------------


def test_packets_match_the_contract():
    assert encode(7, {"kind": "info", "text": "Hi"}) == b"\x0a\x00\x03\x07Hi"
    card = {"kind": "ask", "text": "Ship it?", "options": ["yes", "no"], "confirm": True}
    assert encode(255, card) == b"\x0b\x00\x11\xff\x01Ship it?\x1fyes\x1fno"
    card.update(text="x" * 500, options=["y" * 50] * 3)
    assert len(encode(1, card)) <= 200
    assert len(encode(1, {"kind": "info", "text": "\u00e9" * 500})) <= 200
    assert parse(b"\x20got 7 85") == ("got", 7, 85)
    assert encode_watch(watch(1, 3, offset_min=-300, time=False)) == b"\x0c\x00\x14\x3e1798148490 -300 1 3"
    assert parse(b"\x20glance") == ("glance",)
    assert parse(b"\x20said 7") == ("said", 7)
    assert parse(b"\x20watch 85") == ("watch", 85)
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
    card = server.add("Ship it?", ["yes", "no"])
    link = ScriptedLink(lambda p, seq: got(p, seq) if len(link.sent) > 3 else [])
    run(link)
    assert wait_for(lambda: len(link.sent) == 4)
    assert len({packet for _, packet in link.sent}) == 1, "the same seq, so the glasses know it"
    link.say(f"answer {link.sent[0][1][3]} 1")
    assert wait_for(lambda: card["answer"] == 1)


@pytest.mark.parametrize("sent_before", [1, 3])
def test_an_answer_counts_even_if_the_receipts_got_lost(server, run, sent_before):
    """Given while the bridge still tries (1), or after it gave up (3)."""
    card = server.add("Ship it?", ["yes", "no"])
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
    card = server.add("Ship it?", ["yes", "no"])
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
    card = server.add("Ship it?", ["yes", "no"])
    run(ScriptedLink(lambda p, seq: [f"got {seq} 85", f"answer {seq} 1"]))
    assert wait_for(lambda: card["status"] == "answered")
    assert card["answer"] == 1
    assert server.types() == ["delivered"] * 3 + ["answer"]
    ids = [e["event_id"] for e in server.events]
    assert len(set(ids[:3])) == 1
    assert ids[3] != ids[0]


def test_a_refused_event_is_not_sent_again_and_blocks_nothing(server, run):
    server.problems = ["409"]
    card = server.add("Ship it?", ["yes", "no"])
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
    assert wait_for(lambda: server.types() == ["delivered"])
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
    server.add("Ship it?", ["yes", "no"])
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    server.add("Hi")
    time.sleep(1)
    assert len(link.sent) == 1
    link.say(f"later {link.sent[0][1][3]}")
    assert wait_for(lambda: server.types() == ["delivered", "later", "delivered"])
    assert len({e["event_id"] for e in server.events}) == 3


def test_answers_a_look_at_the_watch(server, run):
    server.problems = ["503"]
    server.add("rain at 4pm", status="held")
    link = run(ScriptedLink(lambda p, seq: []))
    link.say("watch 64")
    assert wait_for(lambda: len(link.sent) == 1)
    assert link.sent[0][1] == encode_watch(watch(0, 1))
    assert server.watches == [{"battery": 64}] * 2
    assert server.cards[0]["status"] == "held", "counting uses nothing up"


def test_an_old_press_is_forgotten(server, run, monkeypatch):
    monkeypatch.setattr(relay_module, "GLANCE_MAX_AGE_S", -1)
    link = run(ScriptedLink(lambda p, seq: []))
    link.say("watch 64")
    link.say("glance")
    time.sleep(0.3)
    assert server.watches == [] and server.glance_ids == [] and link.sent == []


def test_a_press_cuts_the_wait_for_a_card_short(server, run, monkeypatch):
    """Pressed once to darken the card, once more for the watch, and again to glance."""
    monkeypatch.setattr(relay_module, "CARD_LIT_S", 30)
    server.add("Hi")
    server.add("rain at 4pm", status="held")
    link = run(ScriptedLink(got))
    assert wait_for(lambda: server.types() == ["delivered"])
    link.say("watch 85")
    assert wait_for(lambda: len(link.sent) == 2)
    assert link.sent[1][1] == encode_watch(watch(0, 1))
    link.say("glance")
    assert wait_for(lambda: len(link.sent) == 3)
    assert b"rain at 4pm" in link.sent[2][1]


# The whole way: server, bridge, emulator ---------------------------------------


@pytest.fixture
def glasses(run, tmp_path, monkeypatch):
    monkeypatch.setattr(relay_module, "CARD_LIT_S", 1.5)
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
    """Press for the watch, and again for what waits."""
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
    card = server.add("Ship it?", ["yes", "no"], confirm=True)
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
    question = server.add("Ship it?", ["yes", "no"], status="held")
    cards = [server.add("deploy ok", status="held"), server.add("rain at 4pm", status="held")]
    look(glasses)
    time.sleep(0.3)
    for waiting in cards:  # past both options, then past the first card
        assert waiting["status"] == "held"
        for _ in range(2 if waiting is cards[0] else 1):
            glasses.inject_button_single()
            time.sleep(0.4)
        assert wait_for(lambda: waiting["status"] == "delivered")
        time.sleep(0.4)
    assert question["status"] == "held"
    last = glasses.get_framebuffer().tobytes()
    glasses.inject_button_single()
    assert wait_for(lambda: not lit(glasses), 1), "nothing is left"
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
    assert wait_for(lambda: "message" in server.types())
    link.say("talk 0")
    link.say("said 0")  # nothing was said
    link.say("talk 0")
    relay.hear("never mind")
    link.say("hush 0")
    link.say("talk 0")
    relay.hear("Hello")
    link.say("said 0")
    assert wait_for(lambda: server.types().count("message") == 2)
    said = [(e["text"], e.get("card_id")) for e in server.events if e["type"] == "message"]
    assert said == [("try it again", card["id"]), ("Hello", None)]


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
