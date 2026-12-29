"""The glasses on a simulated clock: hours pass in seconds, and the same events
always give the same result.

frame.sleep() and frame.standby() do not wait here. They move the clock on to
the next planned event, and frame.time follows it. Everything runs on the script's own thread, so nothing
depends on how busy the computer is.
"""
import heapq
import itertools
import logging
import tempfile
from dataclasses import dataclass, field
from types import SimpleNamespace

import numpy as np
from conftest import main_lua, written
from halo_emulator import HaloEmulator
from halo_emulator.event_queue import Event
from halo_emulator.stubs import time_stubs
from halo_emulator.stubs.system import _WAKE_SOURCES, EmulatorStopException

from bridge.messages import parse

PRESS_AFTER_S = {"button_single": 0.3, "button_double": 0.5, "button_long": 1.0}


@dataclass
class Lit:
    """One stretch of time with the display on and the same thing on it. A question and its
    confirm screen are one thing."""
    start: float
    end: float | None = None
    lines: list = field(default_factory=list)  # every line drawn, in order
    presses: list = field(default_factory=list)  # (time, kind), without the press that woke Halo
    after: list = field(default_factory=list)  # the same, reported once it was dark again
    bar: list = field(default_factory=list)  # every text drawn in the bar, in order
    light: float = 0  # seconds x share of an all-white screen's light
    by: str = ""  # what woke Halo for it

    @property
    def seconds(self):
        return self.end - self.start

    @property
    def chimes(self):
        """It lit up for the full or half hour. A packet that woke Halo just then and got lost lights nothing itself."""
        return self.by == "timeout" or self.by == "ble" and not self.lines


class SimulatedGlasses:
    """Plan events with at(), then run(). `loses_wake` says what happens to the
    event that wakes Halo: lost as in the emulator, or, as on the glasses, kept,
    with a press reported once the button is released."""

    def __init__(self, loses_wake=False, measure_light=False, **constants):
        self.now = 0.0
        self.lit = []  # Lit
        self.said = []  # (time, words) from the glasses
        self.pressed = []  # when each press was reported
        self.on_say = None  # called with each words
        self.wakes = {}  # wake source -> how often
        self.awake_s = 0.0  # time spent in frame.sleep(), so not in standby
        self.arrivals = []  # when each Bluetooth packet arrived
        self._loses_wake = loses_wake
        self._measure_light = measure_light
        self._plan, self._order = [], itertools.count()
        self._script = main_lua(**constants)
        self._down = False  # the button is still held from the press that woke Halo
        self._waking = None  # kind of a press that woke Halo and is still to be reported
        self._confirms = False  # a question was at its confirm screen, and has not ended since
        self._wiped = False  # what was below the bar is gone, and nothing is drawn yet
        self._by = ""  # what woke Halo last
        self._share = None  # light of the current picture, None = not measured yet

    def at(self, when, action):
        heapq.heappush(self._plan, (when, next(self._order), action))

    def after(self, seconds, action):
        self.at(self.now + seconds, action)

    def send(self, packet):
        self.arrivals.append(self.now)
        self._events.put(Event("ble", packet))

    def press(self, kind):
        if not self._down:
            self._events.put(Event(f"button_{kind}"))

    def tap(self, kind="single"):
        """On the frame. A knock feels the same to the sensor."""
        self._events.put(Event("imu_tap", kind))

    def run(self):
        """Until nothing is planned and the glasses are asleep."""
        problems = _Problems()
        log = logging.getLogger("halo_emulator")
        real, time_stubs._time = time_stubs._time, SimpleNamespace(monotonic=lambda: self.now)
        with tempfile.TemporaryDirectory(prefix="helm_sim_") as folder:
            self.emu = emu = HaloEmulator(folder, print_handler=lambda line: None)
            with open(f"{folder}/main.lua", "w", encoding="utf-8") as file:
                file.write(self._script)
            self._events = emu._event_queue
            self._wrap(emu)
            log.addHandler(problems)
            try:
                emu.start("main.lua")
                emu._lua_thread.join(120)
                assert not emu._lua_thread.is_alive(), f"stuck at {self.now:.1f} s"
            finally:
                emu.stop()
                time_stubs._time = real
                log.removeHandler(problems)
        assert emu.get_error() is None, emu.get_error()
        assert not problems.found, problems.found  # an error in a callback is only logged
        return self

    # What the script calls ---------------------------------------------------

    def _wrap(self, emu):
        emu._system._poll = self._sleep
        emu._system._wait_for_wake = self._standby
        display = emu._display
        power_save, bitmap, rect = display.power_save, display.bitmap, display.rect

        def switch(*args):
            if args and args[0] is False and not self.is_lit:
                self.lit.append(Lit(self.now, by=self._by))
                self._by = ""
            if args and args[0] is True and self.is_lit:
                self.lit[-1].end = self.now
            return power_save(*args)

        def note_rect(x, y, *rest):
            if y == 42 and self.is_lit:
                self._wiped = True
            self._share = None
            return rect(x, y, *rest)

        def note_bitmap(x, y, width, form, offset, data):
            assert self.is_lit, "drew on a dark display"
            self._share = None
            line, small = written(data, width)
            if small:
                self.lit[-1].bar.append(line)
            else:
                self._begin(line)
                self.lit[-1].lines.append(line)
            return bitmap(x, y, width, form, offset, data)

        display.power_save, display.bitmap, display.rect = switch, note_bitmap, note_rect
        for kind in ("single", "double", "long"):
            self._watch_button(emu._button, kind)
        emu._bluetooth.add_send_listener(self._said)

    def _watch_button(self, button, kind):
        name = f"fire_{kind}"
        fire = getattr(button, name)

        def fired(*args):
            self.pressed.append(self.now)
            if self._waking == kind:
                self._waking = None
            elif self.is_lit:
                self.lit[-1].presses.append((self.now, kind))
            elif self.lit:
                self.lit[-1].after.append((self.now, kind))
            return fire(*args)

        setattr(button, name, fired)

    @property
    def is_lit(self):
        return bool(self.lit) and self.lit[-1].end is None

    def _said(self, data):
        words = parse(data)
        assert words, data
        self.said.append((self.now, words))
        if words[0] in ("answer", "later", "timeout"):
            self._confirms = False
        if self.on_say:
            self.on_say(words)

    def _sleep(self, seconds):
        self.awake_s += seconds
        end = self.now + seconds
        while self._plan and self._plan[0][0] <= end:
            self._next_event()
        self._pass(end)

    def _standby(self, seconds):
        deadline = self.now + seconds if seconds else None
        while True:
            for event in self._events.drain():
                if source := _WAKE_SOURCES.get(event.type):
                    self._by = source
                    self._woken_by(event)
                    self.wakes[source] = self.wakes.get(source, 0) + 1
                    return source
            if not self._plan:
                assert not self.is_lit, "asleep with the display on"
                self.emu._stop_event.set()
                raise EmulatorStopException
            if deadline and self._plan[0][0] > deadline:
                self._pass(deadline)
                self._by = "timeout"
                return "timeout"
            self._next_event()

    def _woken_by(self, event):
        if self._loses_wake:
            return
        if event.type in PRESS_AFTER_S:
            self._down = True
            self.after(PRESS_AFTER_S[event.type], lambda: self._released(event))
        else:
            self._events.put(event)

    def _released(self, event):
        self._down = False
        self._waking = event.type.removeprefix("button_")
        self._events.put(event)

    def _next_event(self):
        when, _, action = heapq.heappop(self._plan)
        self._pass(max(when, self.now))
        action()

    def _begin(self, line=None):
        """Something else is on the display now, or, without a line, only the bar."""
        if (line == "Send?" or line and self._confirms) and not self.lit[-1].lines and len(self.lit) > 1:
            gone = self.lit.pop()  # a hold that outlasted the light: the question goes on
            self.lit[-1].end = None
            self.lit[-1].presses += self.lit[-1].after + gone.presses
        self._confirms = self._confirms or line == "Send?"
        if self._wiped and (not self._confirms or not line) and self.lit[-1].start < self.now:
            self.lit[-1].end = self.now
            self.lit.append(Lit(self.now))
        self._wiped = False

    def _pass(self, until):
        if self.is_lit and until > self.now:
            self._begin()
        if self._measure_light and self.is_lit:
            if self._share is None:
                self._share = float(np.asarray(self.emu.get_framebuffer().convert("RGB")).mean() / 255)
            self.lit[-1].light += self._share * (until - self.now)
        self.now = until


class _Problems(logging.Handler):
    def __init__(self):
        super().__init__(logging.ERROR)
        self.found = []

    def emit(self, record):
        self.found.append(record.getMessage())
