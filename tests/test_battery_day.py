"""One made-up day on the glasses, 07:00 to 23:00, on simulated time. It adds up
everything that costs charge and fails when a total goes over its limit.

The day comes from the real server (server/test/day.test.ts). These are counts,
not milliamps: what each one costs has to be measured on real glasses."""
import itertools
import json

import pytest
from conftest import ROOT, page, info_bar
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_info_bar

DAY = json.loads((ROOT / "shared/fixtures/day.json").read_text(encoding="utf-8"))
MINUTE = 60
REPLY_S = 0.6  # from the glasses asking for news to the answer arriving
TURN_S = 10  # the bridge sends a card only when the one before is done
MORNING = 1768460400  # 07:00 on 15 January 2026, in UTC
READ_S = 2.0  # from the screen lighting up to the first press
NEXT_S = 1.5  # between presses
SPEAK_S = 2.0  # a short command
SCROLL_S = 4.0  # to read a page before the next
DISPLAY_MA = 20  # what the display adds, by Brilliant's own bench test

# A little above today's totals. Lower a limit when a change saves something.
# Raise one only on purpose.
LIMITS = {
    "screen on, seconds": 975,  # about 330 of them because the bar stays until 10 s after the last press
    "light, seconds of an all-white screen": 1.35,
    "awake, seconds": 990,  # 15 of them dark, for holds that outlast the light
    "packets to the glasses": 257,  # 30 for the half hours, one after each card that comes by itself, and one after each round
    "packets from the glasses": 390,
    "wake-ups, without motion": 40,
}


def live_through(day, motion_every_s=MINUTE, **constants):
    glasses = SimulatedGlasses(measure_light=True, **constants)
    waiting = []  # what the next presses bring up
    numbers = itertools.count(1)

    def show(card, wearer, asked_for=False):
        number = next(numbers) % 255 + 1
        if not asked_for:
            by_itself.add(number)
        glasses.send(encode(number, {"id": "c"} | card))
        kinds = [] if wearer == "nothing" else wearer.split(", ")
        if kinds and card["confirm"] and kinds[-1] == "long" and not asked_for:
            kinds.append("long")
        for n, kind in enumerate(kinds):
            glasses.after(READ_S + n * NEXT_S, lambda kind=kind: glasses.press(kind))

    def reply(words):
        """The first press lights the bar. When something waits, the wearer goes through all of it."""
        if words[0] == "bar" or words[0] == "got" and words[1] in by_itself:
            by_itself.discard(words[1])
            asks = sum(bool(card["options"]) for card in waiting)
            glasses.after(REPLY_S, lambda: glasses.send(encode_info_bar(info_bar(asks, len(waiting) - asks, utc=round(MORNING + glasses.now)))))
            if words[0] == "bar" and waiting:
                glasses.after(READ_S, lambda: glasses.press("single"))
        elif words[0] == "glance":
            card = waiting.pop(0)
            # Past a question with its last choice, "Next card". There is none, or nothing new, at the end
            past = "single" if not card["options"] else ", ".join(["single"] * len(card["options"]) + ["long"]) if waiting else "double"
            glasses.after(REPLY_S, lambda: show(card, past, asked_for=True))

    by_itself = set()  # cards nobody asked for: the bridge sends the info bar right after them
    glasses.on_say = reply
    free = 0
    for light in day:
        when = max(light["at"] * MINUTE + 1, free)
        free = when + TURN_S
        if light["why"] == "glance":
            glasses.at(when, lambda light=light: (waiting.extend(light["cards"]), glasses.press("single")))
        else:
            glasses.at(when, lambda light=light: show(light["cards"][0], light["wearer"]))
    for when in range(30, 960 * MINUTE, motion_every_s):
        glasses.at(when, glasses.tap)
    glasses.at(960 * MINUTE - 1, lambda: None)  # up to the end of the day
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
    assert sum(bool(lit.lines) for lit in glasses.lit) == sum(len(light["cards"]) for light in DAY["lights"])
    answers = [words for _, words in glasses.said if words[0] == "answer"]
    expected = [light for light in DAY["lights"] if "long" in light.get("wearer", "")]
    assert [words[2] for words in answers] == [1 if "single" in light["wearer"] else 0 for light in expected]


def test_the_info_bar_lights_up_every_half_hour(glasses):
    assert sum(lit.chimes for lit in glasses.lit) == 30  # from 07:30 to 22:30, but once it was lit already


def test_a_day_stays_within_its_battery_limits(glasses):
    used = totals(glasses)
    for name, limit in LIMITS.items():
        print(f"{name}: {used[name]:.1f} of {limit}")
    over = {name: round(used[name], 2) for name, limit in LIMITS.items() if used[name] > limit}
    assert not over, "this change uses more of the battery"


def test_motion_costs_wake_ups_but_no_time(glasses):
    still = live_through(DAY["lights"], motion_every_s=960 * MINUTE)
    assert glasses.wakes["imu"] > 900
    assert totals(still) == pytest.approx(totals(glasses), rel=0.01, abs=1)


def speak(pages):
    """Hold in the dark, speak and send. With pages, the to-do list comes. The last one goes dark by itself."""
    glasses = SimulatedGlasses()

    def show(number):
        glasses.send(encode(number, page("- Call the harbour", "  master", f"{number}/{pages}")))
        if number < pages:
            glasses.after(SCROLL_S, lambda: glasses.press("single"))

    numbers = itertools.count(1)

    def reply(words):
        if words[0] == "talk":
            glasses.after(SPEAK_S, lambda: glasses.press("single"))
        elif words[0] in ("said", "glance") and pages:
            glasses.after(REPLY_S, lambda: show(next(numbers)))

    glasses.on_say = reply
    glasses.at(10, lambda: glasses.press("long"))  # asleep by then
    return glasses.run()


@pytest.mark.parametrize("what, pages, limit", [("a voice command", 0, 13.5), ("a list of one page", 1, 13.5), ("a list of two pages", 2, 18)])
def test_what_speaking_costs(what, pages, limit):
    glasses = speak(pages)
    seconds = sum(lit.seconds for lit in glasses.lit)
    print(f"{what}: {seconds:.1f} s lit, {seconds * DISPLAY_MA / 3600:.3f} mAh")
    assert seconds <= limit
    assert sum(f"/{pages}" in " ".join(lit.lines) for lit in glasses.lit) == pages
