"""The glasses as the tests see them: the emulator running device/main.lua."""
import json
import re
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from halo_emulator import HaloEmulator
from halo_emulator.stubs.system import _WAKE_SOURCES, EmulatorStopException

from bridge.messages import encode, encode_watch, parse

ROOT = Path(__file__).parent.parent
SHOTS = ROOT / "tests" / "output"
MAX_LIGHT = 0.02  # a screen may use 2% of the light of an all-white one
FAST = dict(CARD_S=1, ASK_S=1.5, WATCH_S=2, GLANCE_S=0.8, HOLD_S=0.3)
LETTERS = json.loads((ROOT / "shared/text13.json").read_text(encoding="utf-8"))["hex"]
LETTERS = {bytes.fromhex(LETTERS[i * 26:i * 26 + 26]): chr(32 + i) for i in range(96)}
ICONS = {dots: name for name, dots in json.loads((ROOT / "shared/fixtures/icons.json").read_text(encoding="utf-8")).items()}
ROWS = dict(time=True, battery=True, waiting=True, hours24=True, chime=True)


def card_line(dots, width):
    """The text of one line of a card, which is drawn as a picture. None for a pictogram."""
    cols = width // 8
    return "".join(LETTERS[dots[col::cols]] for col in range(cols)) if len(dots) == cols * 13 else None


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


def info(text):
    return {"kind": "info", "text": text}


def page(*lines):
    """Of the to-do list, or a note."""
    return {"kind": "page", "text": "\n".join(lines)}


def ask(text, *options, confirm=False):
    return {"kind": "ask", "text": text, "options": options, "confirm": confirm}


def watch(questions=0, cards=0, utc=1798148490, offset_min=0, talk=True, **show):
    """The server's reply to a press. By default Thu 24 Dec 2026, 21:41:30."""
    return {"show": ROWS | show, "utc": utc, "offset_min": offset_min, "questions": questions, "cards": cards, "talk": talk}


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
        self.naps = 0  # frame.sleep() calls
        self.asleep = False  # in frame.standby()
        self.emu = HaloEmulator(folder, print_handler=self.printed.append)
        system, display = self.emu._system, self.emu._display
        sleep, standby, text = system._poll, system._wait_for_wake, display.text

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

        def note_text(txt, x, y, color):
            if y < 52:  # a part of the bar
                self.bar.append(txt)
                self.bar_x = x
            else:
                self.drawn.append(txt)
            text(txt, x, y, color)

        rect = display.rect

        def note_rect(x, y, *rest):
            if y == 1:  # the bar is wiped, to be drawn anew
                self.bars.append(self.bar)
                self.bar = []
            rect(x, y, *rest)

        bitmap = display.bitmap

        def note_bitmap(x, y, width, form, offset, data):
            dots = data if isinstance(data, bytes) else data.encode("latin-1")
            if (words := card_line(dots, width)) is not None:
                self.drawn.append(words)
            else:  # a pictogram, for a space in the bar
                line = self.bar[-1]
                at = (x - self.bar_x) // 8
                assert line[at] == " ", "a pictogram is drawn over a letter"
                self.bar[-1] = line[:at] + ICONS[dots.hex().upper()] + line[at + 1:]
            bitmap(x, y, width, form, offset, data)

        system._poll, system._wait_for_wake, display.text, display.bitmap, display.rect = count_nap, watch_standby, note_text, note_bitmap, note_rect
        self.emu.start("main.lua")
        assert self.rests(10), self.emu.get_error()
        assert self.said == ["watch 85"], "it asks for the time once"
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

    @property
    def said(self):
        """Every message so far, e.g. ["got 1 85", "answer 1 0"]."""
        words = [parse(data) for data in self.emu.get_bluetooth_sent()]
        assert None not in words
        return [" ".join(map(str, w)) for w in words]

    def says(self, words, timeout=5):
        return wait_for(lambda: words in self.said, timeout)

    def send(self, seq, card):
        self.emu.inject_bluetooth_data(encode(seq, card))

    def show(self, seq, card):
        """What the phone does: send, and send again if Halo says "awake"."""
        self.emu.clear_bluetooth_sent()
        self.send(seq, card)
        assert wait_for(lambda: self.said)
        if self.said == ["awake"]:
            self.send(seq, card)
        assert self.says(f"got {seq} 85")
        assert self.lit()
        time.sleep(0.05)  # let the whole screen draw

    def send_watch(self, *args, **kwargs):
        self.emu.inject_bluetooth_data(encode_watch(watch(*args, **kwargs)))

    def look(self, *args, **kwargs):
        """Press, see the bar, and press again for what waits. The emulator
        loses the press that wakes, so for WAKE_S a second one is taken for it."""
        self.press()
        assert self.says("watch 85") and self.lit()
        self.send_watch(*args, **kwargs)
        time.sleep(1.6)  # WAKE_S, with room for a busy computer
        assert not self.dark
        self.press()

    def press(self, kind="single"):
        getattr(self.emu, f"inject_button_{kind}")()

    def hold(self):
        time.sleep(0.4)  # HOLD_S in FAST, so that the hold counts as begun after lighting up
        self.press("long")

    def draws(self, line, timeout=5):
        """Wait until this is the last line drawn."""
        return wait_for(lambda: self.drawn and self.drawn[-1] == line, timeout)

    def bar_is(self, *parts, timeout=5):
        return wait_for(lambda: self.bar == list(parts), timeout)

    def save(self, name):
        """Save a picture and check the battery rules. Returns the light used."""
        SHOTS.mkdir(exist_ok=True)
        image = self.emu.get_framebuffer().convert("RGB")
        image.save(SHOTS / f"{name}.png")
        pixels = np.asarray(image)
        light = float(pixels.mean() / 255)
        print(f"light {name}: {light:.2%}")
        assert 0 < light <= MAX_LIGHT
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
