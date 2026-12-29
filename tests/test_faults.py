"""The real server, bridge and glasses script with a bad network between them.
Whatever fails: nothing is lost, nothing is shown twice, and nobody's answer
changes. The random choices come from fixed seeds, so a failure can be repeated."""
import random
import re
import socket
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import main_lua, wait_for
from stack import Bridge, Server, Wearer, call, switch_on, tool

from bridge import relay as relay_module
from bridge.link import EmulatorLink


class BadNetwork:
    """Sits between the bridge and the server. `fault` is asked before every
    connection: None, "refuse" (never arrives), "lose the reply" (the server did
    the work, but the bridge can't know), or a number of seconds of delay."""

    def __init__(self, port, fault=lambda: None):
        self.fault = fault
        self.happened = Counter()
        self._port = port
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.url = f"http://127.0.0.1:{self._listener.getsockname()[1]}"
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._carry, args=(client,), daemon=True).start()

    def _carry(self, client):
        fault = self.fault()
        self.happened["delay" if isinstance(fault, (int, float)) else fault] += 1
        with client:
            if fault == "refuse":
                return
            if isinstance(fault, (int, float)):
                time.sleep(fault)
            try:
                with socket.create_connection(("127.0.0.1", self._port)) as server:
                    threading.Thread(target=self._pump, args=(client, server), daemon=True).start()
                    while data := server.recv(65536):
                        if fault != "lose the reply":
                            client.sendall(data)
            except OSError:
                pass  # one side is gone, which is what this class is for
            try:
                # On Linux, close() alone does not hang up while _pump still reads from it
                client.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    @staticmethod
    def _pump(client, server):
        try:
            while data := client.recv(65536):
                server.sendall(data)
        except OSError:
            pass

    def close(self):
        self._listener.close()


@pytest.fixture
def server(tmp_path):
    with Server(tmp_path) as running:
        yield running


@pytest.fixture
def impatient(monkeypatch):
    """Shorter pauses between tries, so that the test sees more of them."""
    monkeypatch.setattr(relay_module, "RETRY_S", 0.1)
    monkeypatch.setattr(relay_module, "RETRY_MAX_S", 0.5)
    monkeypatch.setattr(relay_module, "RESEND_S", 0.6)
    monkeypatch.setattr(relay_module, "AWAY_S", 1)


def send_and_check(server, wearer, news_may_repeat=False):
    """Three cards and three questions: each is seen once and answered once."""
    for n in range(3):
        call(f"{server.url}/v1/cards", {"text": f"News {n}", "source": "test", "urgency": "high"})
        call(f"{server.url}/v1/cards", {"text": f"Question {n}", "options": ["Yes", "No"], "source": "test"})
    cards = lambda: call(f"{server.url}/v1/cards")["cards"]
    done = lambda: all(c["status"] == ("answered" if c["options"] else "delivered") for c in cards())
    assert wait_for(done, 60), [(c["text"], c["status"], c["gate_reason"]) for c in cards()]
    assert {(c["answer"], c["answered_via"]) for c in cards() if c["options"]} == {(0, "glasses")}
    wait_for(lambda: len(set(wearer.saw)) >= 6)  # the last card may still be lit
    time.sleep(1)
    if news_may_repeat:
        saw = re.findall(r"News \d|Question \d > Yes No", " ".join(wearer.saw))  # one may have replaced another while lit
        wearer.saw = [s for n, s in enumerate(saw) if s[0] == "Q" or s not in saw[:n]]
    assert sorted(wearer.saw) == sorted([f"News {n}" for n in range(3)] + [f"Question {n} > Yes No" for n in range(3)])


def test_requests_and_replies_get_lost(server, impatient):
    dice = random.Random(7)
    network = BadNetwork(server.port, lambda: dice.choices([None, "refuse", "lose the reply"], [5, 2, 3])[0])
    bridge = Bridge(network.url)
    wearer = Wearer(bridge.emulator)
    with bridge:
        send_and_check(server, wearer)
    assert network.happened["refuse"] >= 3 and network.happened["lose the reply"] >= 3, network.happened


TODOS = ["Ask the harbour master about our berth", "Buy rope for the anchor and a new lantern", "Mend the sail before the storm comes in",
         "Paint the name on the bow again"]


def say_todo(server, bridge):
    """Two pages of to-dos on the server, and the wearer asks for them."""
    switch_on(server.url, "todo")
    call(f"{server.url}/v1/todos", {"add": TODOS})
    bridge.emulator.inject_button_single()
    time.sleep(1.6)
    bridge.emulator.inject_button_long()
    time.sleep(0.6)
    bridge.hear("todo")
    bridge.emulator.inject_button_single()


def test_a_command_gets_lost(server, impatient):
    """The first try never arrives, and the reply to the second is lost."""
    faults = []
    network = BadNetwork(server.port, lambda: faults.pop(0) if faults else None)
    bridge = Bridge(network.url)
    wearer = Wearer(bridge.emulator)
    send = bridge.hear
    bridge.hear = lambda words: (faults.extend(["refuse", "lose the reply"]), send(words))
    with bridge:
        say_todo(server, bridge)
        assert wait_for(lambda: wearer.lines[-1:] == ["1/2"], 10), wearer.lines
        assert wait_for(lambda: any("1/2" in screen for screen in wearer.saw), 12)
        time.sleep(1)
    assert " ".join(wearer.saw).count("1/2") == 1, "shown once"
    assert network.happened["refuse"] == network.happened["lose the reply"] == 1
    assert [e["what"] for e in call(f"{server.url}/v1/log")["entries"]].count("command") == 1


def test_the_list_comes_too_late(server, impatient, monkeypatch):
    monkeypatch.setattr(relay_module, "GLANCE_MAX_AGE_S", 2)
    network = BadNetwork(server.port)
    bridge = Bridge(network.url)
    wearer = Wearer(bridge.emulator)
    send = bridge.hear
    bridge.hear = lambda words: (setattr(network, "fault", lambda: 3), send(words))
    with bridge:
        say_todo(server, bridge)
        time.sleep(5)
        assert not any("1/2" in screen for screen in [*wearer.saw, *wearer.lines]), "no light out of the blue"
        assert wait_for(bridge.emulator._display.power_save, 8)


def test_a_slow_connection(server):
    network = BadNetwork(server.port, lambda: 1.5)
    bridge = Bridge(network.url)
    wearer = Wearer(bridge.emulator)
    with bridge:
        with ThreadPoolExecutor() as pool:
            asked = pool.submit(tool, server.url, "ask_user", question="Lunch?", options=["Yes", "No"])
            assert asked.result(30)["answer"] == "Yes"
        # A press for news is answered too, a little late
        sent = call(f"{server.url}/v1/cards", {"text": "Held card", "source": "test"})
        assert sent["status"] == "held"
        time.sleep(0.5)
        bridge.emulator.inject_button_single()  # the info bar
        time.sleep(1.5)
        bridge.emulator.inject_button_single()  # what waits
        assert wait_for(lambda: any("Held card" in screen for screen in wearer.saw), 20), wearer.saw


def test_the_server_dies_while_a_question_is_open(server):
    bridge = Bridge(server.url)
    wearer = Wearer(bridge.emulator, answers=False)
    with bridge:
        ask = call(f"{server.url}/v1/cards", {"text": "Ship it?", "options": ["Yes", "No"], "source": "test"})
        status = lambda: call(f"{server.url}/v1/cards/{ask['id']}")["status"]
        assert wait_for(lambda: status() == "delivered", 10)
        server.kill()
        time.sleep(1.2)  # the hold must begin after the screen was lit
        bridge.emulator.inject_button_long()  # answered while there is no server
        assert wait_for(lambda: wearer.saw == ["Ship it? > Yes No"], 5)
        server.start()
        assert wait_for(lambda: status() == "answered", 40)
        assert tool(server.url, "check_answer", id=ask["id"])["answer"] == "Yes"
        time.sleep(1)
        assert wearer.saw == ["Ship it? > Yes No"]


def test_the_bridge_starts_before_the_server(tmp_path, impatient):
    server = Server(tmp_path)
    bridge = Bridge(server.url)
    wearer = Wearer(bridge.emulator)
    with bridge:
        time.sleep(1)
        with server:
            call(f"{server.url}/v1/cards", {"text": "Good morning", "source": "test", "urgency": "high"})
            assert wait_for(lambda: wearer.saw == ["Good morning"], 20)


class BadBluetooth(EmulatorLink):
    """Loses packets to the glasses, and their receipts. What the wearer pressed
    always arrives: the glasses are awake and connected then."""

    def __init__(self, seed, script):
        super().__init__(script)
        self._dice = random.Random(seed)
        self.lost = Counter()

    def _loses(self, what, chance):
        lost = self._dice.random() < chance
        self.lost[what] += lost
        return lost

    def send(self, packet):
        if not self._loses("packets", 0.35):
            super().send(packet)

    def start(self, on_message):
        super().start(lambda data: self._loses("receipts", 0.35) and b"got" in data or on_message(data))


@pytest.mark.parametrize("seed", [3])
def test_bluetooth_loses_packets(server, impatient, tmp_path, seed):
    script = tmp_path / "main.lua"
    script.write_text(main_lua(CARD_S=2), encoding="utf-8")
    link = BadBluetooth(seed, script)
    bridge = Bridge(server.url, link)
    wearer = Wearer(bridge.emulator)
    with bridge:
        send_and_check(server, wearer, news_may_repeat=True)
    assert link.lost["packets"] >= 2 and link.lost["receipts"] >= 2, link.lost


@pytest.mark.parametrize("seed", [3, 4])
def test_the_list_over_bad_bluetooth(server, impatient, tmp_path, seed):
    """Every page comes in its turn, and none is left out."""
    script = tmp_path / "main.lua"
    script.write_text(main_lua(), encoding="utf-8")
    link = BadBluetooth(seed, script)
    bridge = Bridge(server.url, link)
    wearer = Wearer(bridge.emulator)
    with bridge:
        say_todo(server, bridge)
        turns = ["1/2", "2/2"] * 2
        for n in range(1, 5):
            seen = lambda: re.findall("[12]/2", " ".join([*wearer.saw, *wearer.lines]))
            assert wait_for(lambda: len(seen()) == n, 5), wearer.lines
            time.sleep(2)  # by then the bridge has a receipt, or gave up
            assert seen() == turns[:n]
            bridge.emulator.inject_button_single()
    assert link.lost["packets"] >= 1 and link.lost["receipts"] >= 1, link.lost
