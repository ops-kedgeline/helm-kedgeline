"""One made-up day on the glasses, 07:00 to 23:00, on simulated time. It adds up
everything that costs charge and fails when a total goes over its limit.

The day comes from the real server (server/test/day.test.ts). These are counts,
not milliamps: what each one costs has to be measured on real glasses."""
import json

import pytest
from conftest import ROOT, watch
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_watch

DAY = json.loads((ROOT / "shared/fixtures/day.json").read_text(encoding="utf-8"))
MINUTE = 60
REPLY_S = 0.6  # from the glasses asking for news to the answer arriving
READ_S = 2.0  # from the screen lighting up to the first press
NEXT_S = 1.5  # between presses

# A little above today's totals. Lower a limit when a change saves something.
# Raise one only on purpose.
LIMITS = {
    "screen on, seconds": 206,
    "light, seconds of an all-white screen": 1.4,
    "awake, seconds": 221,
    "packets to the glasses": 64,
    "packets from the glasses": 102,
    "wake-ups, without motion": 42,
}


def live_through(day, motion_every_s=MINUTE, **constants):
    glasses = SimulatedGlasses(measure_light=True, **constants)
    waiting = {}  # reply to the coming glance

    def show(number, light):
        glasses.send(encode(number, light["card"]))
        kinds = [] if light["wearer"] == "nothing" else light["wearer"].split(", ")
        if kinds and light["card"]["confirm"] and kinds[-1] == "long":
            kinds.append("long")
        for n, kind in enumerate(kinds):
            glasses.after(READ_S + n * NEXT_S, lambda kind=kind: glasses.press(kind))

    def reply(words):
        """The first press shows the watch. When something waits, the wearer presses again."""
        if words[0] == "watch":
            something = any(light["card"] for light in waiting.values())
            glasses.after(REPLY_S, lambda: glasses.send(encode_watch(watch(cards=int(something), date=False, battery=False, waiting=False))))
            if something:
                glasses.after(READ_S, lambda: glasses.press("single"))
        elif words[0] == "glance":
            number, light = waiting.popitem()
            glasses.after(REPLY_S, lambda: show(number, light))

    glasses.on_say = reply
    for number, light in enumerate(day, 1):
        when = light["at"] * MINUTE + 1
        if light["why"] == "glance":
            glasses.at(when, lambda n=number, light=light: (waiting.clear(), waiting.update({n: light}), glasses.press("single")))
        else:
            glasses.at(when, lambda n=number, light=light: show(n, light))
    for when in range(30, 960 * MINUTE, motion_every_s):
        glasses.at(when, glasses.move)
    return glasses.run()


def totals(glasses):
    return {
        "screen on, seconds": sum(lit.seconds for lit in glasses.lit),
        "light, seconds of an all-white screen": sum(lit.light for lit in glasses.lit),
        "awake, seconds": glasses.awake_s,
        "packets to the glasses": len(glasses.arrivals),
        "packets from the glasses": len(glasses.said),
        "wake-ups, without motion": sum(n for source, n in glasses.wakes.items() if source != "imu"),
    }


@pytest.fixture(scope="module")
def glasses():
    return live_through(DAY["lights"])


def test_the_day_went_as_planned(glasses):
    looks = sum(light["why"] == "glance" for light in DAY["lights"])
    assert len(glasses.lit) == looks + sum(light["card"] is not None for light in DAY["lights"])
    answers = [words for _, words in glasses.said if words[0] == "answer"]
    expected = [light for light in DAY["lights"] if "long" in light["wearer"]]
    assert [words[2] for words in answers] == [1 if "single" in light["wearer"] else 0 for light in expected]


def test_a_day_stays_within_its_battery_limits(glasses):
    used = totals(glasses)
    for name, limit in LIMITS.items():
        print(f"{name}: {used[name]:.1f} of {limit}")
    over = {name: round(used[name], 2) for name, limit in LIMITS.items() if used[name] > limit}
    assert not over, "this change uses more of the battery"


def test_motion_costs_wake_ups_but_no_time(glasses):
    still = live_through(DAY["lights"], motion_every_s=960 * MINUTE)
    assert glasses.wakes["imu"] > 900
    assert totals(still) == pytest.approx(totals(glasses), rel=0.01)
