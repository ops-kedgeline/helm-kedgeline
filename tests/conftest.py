"""The glasses as the tests see them: the emulator running device/main.lua."""
import json
import re
import textwrap
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from halo_emulator import HaloEmulator
from halo_emulator.stubs.system import _WAKE_SOURCES, EmulatorStopException

from bridge.messages import encode, encode_info_bar, parse

ROOT = Path(__file__).parent.parent
SHOTS = ROOT / "tests" / "output"
FAST = dict(CARD_S=1, ASK_S=1.5, BAR_S=2, GLANCE_S=0.8, HOLD_S=0.3, CLICK_S=0, LATE_S=0.3, TAP_S=0.3, READ=200)
LETTERS = json.loads((ROOT / "shared/text13.json").read_text(encoding="utf-8"))["hex"]
LETTERS = {bytes.fromhex(LETTERS[i * 26:i * 26 + 26]): chr(32 + i) for i in range(96)}
SMALL = {bytes.fromhex(dots): name for name, dots in json.loads((ROOT / "shared/fixtures/small.json").read_text(encoding="utf-8")).items()}
CONTROLS = dict(press="next", hold="speak", double_press="back", tap="none", double_tap="none", triple_tap="none")
ROWS = dict(time=True, battery=True, waiting=True, hours24=True, chime=True)


def written(data, width):
    """(the text of a line, whether it is in the bar). Each line is drawn as one picture."""
    dots = data if isinstance(data, bytes) else data.encode("latin-1")
    cols = width // 8
    small = len(dots) == cols * 7
    return "".join((SMALL if small else LETTERS)[dots[col::cols]] for col in range(cols)), small


def wait_for(check, timeout=5.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


def main_lua(**constants):
    """device/main.lua with some of the numbers at its top changed."""
    lua = (ROOT / "device" / "main.lua").read_text(encoding="utf-8")
    for name, value in constants.items():
        lua, changed = re.subn(rf"(?m)^local {name} = [\d.]+", f"local {name} = {value}", lua)
        assert changed == 1, name
    return lua


def fit(text, lines):
    """As the server wraps and cuts it."""
    wrapped = [line for part in text.split("\n") for line in textwrap.wrap(part, 20)]
    return "\n".join(wrapped if len(wrapped) <= lines else [*wrapped[:lines - 1], wrapped[lines - 1][:18] + ".."])


def card(*pages, id="c", options=(), rows=None, confirm=False, loops=False):
    """What the server sends of a card, in the contract a ScreenCard."""
    return {"id": id, "pages": list(pages), "options": list(options), "rows": rows or [1] * len(options), "confirm": confirm, "loops": loops}


def info(text):
    return card(fit(text, 10))


def page(*lines):
    """Of a list that goes round, such as the to-dos."""
    return card("\n".join(lines), loops=True)


def note(text):
    """From the server itself, such as why nothing happened."""
    return card(text, id=None)


def long_ask(*options, confirm=False):
    """A question of two pages, with the options on the second."""
    return card("one\ntwo\n1/2", "three", options=options, confirm=confirm)


def ask(text, *options, confirm=False):
    return card(fit(text, 6), options=options, confirm=confirm)


def info_bar(questions=0, cards=0, utc=1798148490, offset_min=0, talk=True, controls=CONTROLS, **show):
    """The server's reply to a press. By default Thu 24 Dec 2026, 21:41:30."""
    return {"show": ROWS | show, "utc": utc, "offset_min": offset_min, "questions": questions, "cards": cards, "talk": talk, "controls": CONTROLS | controls}


class Glasses:
    """`press_after` says what happens to the event that wakes Halo. None is
    what the emulator does: it is lost. A number is what the glasses do: a
    packet is delivered, a press fires its callback that many seconds later."""

    def __init__(self, folder, press_after=None, **constants):
        (folder / "main.lua").write_text(main_lua(**constants), encoding="utf-8")
        self.printed = []
        self.drawn = []  # every line of text, of a card or question, in order
        self.bar = []  # the parts of the top bar as it is now
        self.bars = []  # and as it was before
        self.below = []  # what is on the screen below it now
        self.naps = 0  # frame.sleep() calls
        self.asleep = False  # in frame.standby()
        self.emu = HaloEmulator(folder, print_handler=self.printed.append)
        system, display = self.emu._system, self.emu._display
        sleep, standby = system._poll, system._wait_for_wake

        def count_nap(seconds):
            self.naps += 1
            sleep(seconds)

        def watch_standby(seconds):
            self.asleep = True
            try:
                if press_after is None:
                    return standby(seconds)
                return self._standby_like_hardware(press_after)
            finally:
                self.asleep = False

        rect = display.rect

        def note_rect(x, y, *rest):
            if y == 1:  # the bar is wiped, to be drawn anew
                self.bars.append(self.bar)
                self.bar = []
            elif y == 42:  # all below it is
                self.below = []
            rect(x, y, *rest)

        clear = display.clear

        def note_clear(*args):
            self.below = []
            clear(*args)

        bitmap = display.bitmap

        def note_bitmap(x, y, width, form, offset, data):
            line, small = written(data, width)
            (self.bar if small else self.drawn).append(line)
            if not small:
                self.below.append(line)
            bitmap(x, y, width, form, offset, data)

        system._poll, system._wait_for_wake = count_nap, watch_standby
        display.bitmap, display.rect, display.clear = note_bitmap, note_rect, note_clear
        self.emu.start("main.lua")
        assert self.rests(10), self.emu.get_error()
        assert self.said == ["bar 85"], "it asks for the time once"
        self.emu.clear_bluetooth_sent()
        self.naps = 0

    def _standby_like_hardware(self, press_after):
        events = self.emu._event_queue
        while not self.emu._stop_event.is_set():
            waiting = events.drain()
            for event in waiting:
                if event.type.startswith("button") and press_after:
                    threading.Timer(press_after, events.put, [event]).start()
                else:
                    events.put(event)
            for event in waiting:
                if event.type in _WAKE_SOURCES:
                    return _WAKE_SOURCES[event.type]
            time.sleep(0.001)
        raise EmulatorStopException

    @property
    def dark(self):
        return self.emu._display.power_save()

    def lit(self, timeout=5):
        return wait_for(lambda: not self.dark, timeout)

    def rests(self, timeout=5):
        """Dark and in standby."""
        return wait_for(lambda: self.asleep and self.dark, timeout)

    def only_bar(self, timeout=1):
        """Lit, with nothing on the screen but the bar."""
        found = wait_for(lambda: not self.dark and not self.below, timeout)
        time.sleep(0.05)  # until the script listens
        return found

    @property
    def said(self):
        """Every message so far, e.g. ["got 1 85", "answer 1 0"]."""
        words = [parse(data) for data in self.emu.get_bluetooth_sent()]
        assert None not in words
        return [" ".join(map(str, w)) for w in words]

    def says(self, words, timeout=5):
        return wait_for(lambda: words in self.said, timeout)

    def send(self, seq, card, page=0):
        self.emu.inject_bluetooth_data(encode(seq, card, page))

    def show(self, seq, card, **bar):
        """What the phone does: send, and send again if Halo says "awake". Then the info bar follows."""
        self.emu.clear_bluetooth_sent()
        options = card["rows"] if len(card["pages"]) == 1 else []  # else they come with the last page
        drawn = len(self.drawn) + len(card["pages"][0].split("\n")) + len(options)
        self.send(seq, card)
        assert wait_for(lambda: self.said)
        if self.said == ["awake"]:
            self.send(seq, card)
        assert self.says(f"got {seq} 85")
        self.send_info_bar(**{"questions": 1 if card.get("options") else 0} | bar)
        assert self.lit()
        assert wait_for(lambda: len(self.drawn) >= drawn), "not every line was drawn"
        time.sleep(0.05)  # until the script listens

    def send_info_bar(self, *args, **kwargs):
        self.emu.inject_bluetooth_data(encode_info_bar(info_bar(*args, **kwargs)))

    def look(self, *args, **kwargs):
        """Press, see the bar, and press again for what waits. The emulator
        loses the press that wakes, so for WAKE_S a second one is taken for it."""
        self.press()
        assert self.says("bar 85") and self.lit()
        self.send_info_bar(*args, **kwargs)
        time.sleep(1.6)  # WAKE_S, with room for a busy computer
        assert not self.dark
        self.press()

    def press(self, kind="single"):
        getattr(self.emu, f"inject_button_{kind}")()

    def tap(self, kind="single"):
        """On the frame."""
        self.emu.inject_imu_tap(kind)

    def hold(self):
        time.sleep(0.4)  # HOLD_S in FAST, so that the hold counts as begun after lighting up
        self.press("long")

    def draws(self, line, timeout=5):
        """Wait until this is the last line drawn, or, with a > in front, the option chosen last."""
        found = wait_for(lambda: self.drawn and (self.chosen if line.startswith("> ") else self.drawn[-1]) == line, timeout)
        time.sleep(0.05)  # until the script listens again: with CLICK_S = 0 a press right now would be lost
        return found

    @property
    def chosen(self):
        """The marked one of the options drawn last. They are all as wide as the longest."""
        for line in reversed(self.drawn):
            if not line.startswith("  "):
                return line.rstrip()

    def bar_is(self, *parts, timeout=5):
        return wait_for(lambda: self.bar == list(parts), timeout)

    def save(self, name):
        """Save a picture, green only. Returns the light used."""
        SHOTS.mkdir(exist_ok=True)
        assert wait_for(lambda: self.emu.get_framebuffer().convert("L").getbbox()), "nothing was drawn"
        image = self.emu.get_framebuffer().convert("RGB")
        image.save(SHOTS / f"{name}.png")
        pixels = np.asarray(image)
        light = float(pixels.mean() / 255)
        print(f"light {name}: {light:.2%}")
        assert light > 0
        assert pixels[:, :, [0, 2]].max() == 0, "the glasses use the green channel only"
        return light


@pytest.fixture
def glasses(tmp_path):
    """Starts glasses with FAST waits: glasses(press_after=None, CARD_S=4, ...)."""
    started = []

    def start(press_after=None, **constants):
        started.append(Glasses(tmp_path, press_after, **(FAST | constants)))
        return started[-1]

    yield start
    for g in started:
        error = g.emu.get_error()
        g.emu.stop()
        assert error is None
