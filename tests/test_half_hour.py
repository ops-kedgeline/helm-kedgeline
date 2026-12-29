"""The info bar lights up by itself at every full and half hour, on simulated time."""
import pytest
from conftest import info, info_bar
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_info_bar

JUST_BEFORE = 1798149585  # Thu 24 Dec 2026, 21:59:45


def halo(until=60, **clock):
    """Glasses whose clock is set at second 5, watched for a while."""
    glasses = SimulatedGlasses()
    glasses.at(5, lambda: glasses.send(encode_info_bar(info_bar(**{"utc": JUST_BEFORE + 5} | clock))))
    glasses.at(until, lambda: None)
    return glasses


def chimes(glasses):
    return [(round(lit.start, 1), round(lit.seconds, 1), lit.bar) for lit in glasses.lit if lit.chimes]


def test_five_seconds_with_the_whole_bar_brought_up_to_date():
    glasses = halo(cards=2)
    glasses.on_say = lambda words: glasses.now > 10 and glasses.after(0.6, lambda: glasses.send(encode_info_bar(info_bar(utc=JUST_BEFORE + 16, cards=3))))
    assert chimes(glasses.run()) == [(15, 5, ["22:00", "\x0185", "22:00", "\x0185  \x083"])], "never the old count"
    assert len(glasses.lit) == 1
    assert [words for _, words in glasses.said] == [("bar", 85), ("bar", 85)], "once for the clock, once for what waits"


def test_48_times_a_day_and_nothing_is_asked_in_between():
    glasses = halo(until=24 * 3600).run()
    assert len(chimes(glasses)) == 48
    assert [bar[0] for *_, bar in chimes(glasses)][:4] == ["22:00", "22:30", "23:00", "23:30"]
    asked = [round(when, 1) for when, _ in glasses.said][1:]
    assert asked == [start for start, *_ in chimes(glasses)]


@pytest.mark.parametrize("clock, shown", [
    ({"offset_min": 345}, []),  # a quarter to four there
    ({"offset_min": 345, "utc": JUST_BEFORE + 901}, ["4:00"]),
    ({"offset_min": -330}, ["4:30"]),
])
def test_by_the_wearers_own_clock(clock, shown):
    assert [bar[0] for *_, bar in chimes(halo(hours24=False, **clock).run())] == shown


def test_it_shows_what_the_wearer_chose():
    assert chimes(halo(time=False).run()) == [(15, 5, ["\x0185"])]


def test_not_when_it_is_off_or_the_clock_was_never_set():
    assert halo(chime=False, until=4000).run().lit == []
    never_set = SimulatedGlasses()
    never_set.at(4000, lambda: None)
    assert never_set.run().lit == []


def test_a_clock_that_is_set_past_the_hour_does_not_catch_up():
    glasses = halo()
    glasses.at(9, lambda: glasses.send(encode_info_bar(info_bar(utc=JUST_BEFORE + 600))))
    assert glasses.run().lit == []


def test_a_press_goes_on_to_what_waits():
    glasses = halo()
    glasses.at(18, lambda: glasses.press("single"))
    assert [words[0] for _, words in glasses.run().said] == ["bar", "bar", "glance", "bar"], "nothing came, so it counts anew"
    assert all(before.end == after.start for before, after in zip(glasses.lit, glasses.lit[1:])), "it stays lit"
    assert glasses.lit[-1].end == pytest.approx(28, abs=0.21), "for as long as after any press"


def test_a_hold_starts_a_message_and_a_double_press_puts_it_out():
    glasses = halo()
    glasses.at(18, lambda: glasses.press("long"))
    glasses.at(20, lambda: glasses.press("single"))
    assert [words for _, words in glasses.run().said] == [("bar", 85), ("bar", 85), ("talk", 0), ("said", 0)]
    glasses = halo()
    glasses.at(18, lambda: glasses.press("double"))
    assert [seconds for _, seconds, _ in chimes(glasses.run())] == [3]


def test_a_card_that_comes_meanwhile_goes_below_it():
    glasses = halo()
    glasses.at(18, lambda: glasses.send(encode(1, info("Site is down"))))
    glasses.run()
    alone, card = glasses.lit
    assert alone.chimes and round(alone.seconds, 1) == 3
    assert card.lines == ["Site is down"] and round(card.seconds, 1) == 4


def test_it_is_skipped_while_something_else_is_lit():
    glasses = halo()
    glasses.at(13, lambda: glasses.send(encode(1, info("Site is down"))))
    glasses.run()
    assert len(glasses.lit) == 1 and not chimes(glasses)
    assert glasses.lit[0].bar[0] == "21:59", "a card that comes by itself has the info bar as well"
