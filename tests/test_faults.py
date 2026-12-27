"""The real server, bridge and glasses script with a bad network between them.
Whatever fails: nothing is lost, nothing is shown twice, and nobody's answer
changes. The random choices come from fixed seeds, so a failure can be repeated."""
import random
import socket
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import card_line, main_lua, wait_for
from stack import Bridge, Server, call, tool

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


class Wearer:
    """Answers every question with a long press and writes down what was lit.
    Must be there before the glasses start."""

    def __init__(self, emulator, answers=True):
        self.saw = []
        display = emulator._display
        bitmap, power_save = display.bitmap, display.power_save
        self._lines = []

        def note(x, y, width, form, offset, data):
            line = card_line(data if isinstance(data, bytes) else data.encode("latin-1"), width)
            if line is not None:
                self._lines.append(line)
                if answers and line.startswith("> "):  # a hold on anything else would begin a message
                    threading.Timer(1.5, emulator.inject_button_long).start()  # held for a second after it lit
            return bitmap(x, y, width, form, offset, data)

        def switch(*args):
            if args and args[0] is True and self._lines:
                self.saw.append(" ".join(self._lines))
                self._lines = []
            return power_save(*args)

        display.bitmap, display.power_save = note, switch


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
        call(f"{server.url}/v1/asks", {"question": f"Question {n}", "options": ["Yes", "No"], "source": "test"})
    cards = lambda: call(f"{server.url}/v1/cards")["cards"]
    done = lambda: all(c["status"] == ("answered" if c["kind"] == "ask" else "delivered") for c in cards())
    assert wait_for(done, 60), [(c["text"], c["status"], c["gate_reason"]) for c in cards()]
    assert {(c["answer"], c["answered_via"]) for c in cards() if c["kind"] == "ask"} == {(0, "glasses")}
    wait_for(lambda: len(set(wearer.saw)) >= 6)  # the last card may still be lit
    time.sleep(1)
    if news_may_repeat:
        wearer.saw = [s for n, s in enumerate(wearer.saw) if s[0] == "Q" or s not in wearer.saw[:n]]
    assert sorted(wearer.saw) == sorted([f"News {n}" for n in range(3)] + [f"Question {n} > Yes" for n in range(3)])


def test_requests_and_replies_get_lost(server, impatient):
    dice = random.Random(7)
    network = BadNetwork(server.port, lambda: dice.choices([None, "refuse", "lose the reply"], [5, 2, 3])[0])
    bridge = Bridge(network.url)
    wearer = Wearer(bridge.emulator)
    with bridge:
        send_and_check(server, wearer)
    assert network.happened["refuse"] >= 3 and network.happened["lose the reply"] >= 3, network.happened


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
        bridge.emulator.inject_button_single()  # the watch
        time.sleep(1.5)
        bridge.emulator.inject_button_single()  # what waits
        assert wait_for(lambda: any("Held card" in screen for screen in wearer.saw), 20), wearer.saw


def test_the_server_dies_while_a_question_is_open(server):
    bridge = Bridge(server.url)
    wearer = Wearer(bridge.emulator, answers=False)
    with bridge:
        ask = call(f"{server.url}/v1/asks", {"question": "Ship it?", "options": ["Yes", "No"], "source": "test"})
        status = lambda: call(f"{server.url}/v1/cards/{ask['id']}")["status"]
        assert wait_for(lambda: status() == "delivered", 10)
        server.kill()
        time.sleep(1.2)  # the hold must begin after the screen was lit
        bridge.emulator.inject_button_long()  # answered while there is no server
        assert wait_for(lambda: wearer.saw == ["Ship it? > Yes"], 5)
        server.start()
        assert wait_for(lambda: status() == "answered", 40)
        assert tool(server.url, "check_answer", id=ask["id"])["answer"] == "Yes"
        time.sleep(1)
        assert wearer.saw == ["Ship it? > Yes"]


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
