"""The time lights up by itself at every full and half hour, on simulated time."""
import pytest
from conftest import info, watch
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_watch

JUST_BEFORE = 1798149585  # Thu 24 Dec 2026, 21:59:45


def halo(until=60, **clock):
    """Glasses whose clock is set at second 5, watched for a while."""
    glasses = SimulatedGlasses()
    glasses.at(5, lambda: glasses.send(encode_watch(watch(**{"utc": JUST_BEFORE + 5} | clock))))
    glasses.at(until, lambda: None)
    return glasses


def chimes(glasses):
    return [(round(lit.start, 1), round(lit.seconds, 1), lit.bar) for lit in glasses.lit if lit.chimes]


def test_ten_seconds_with_only_the_time():
    glasses = halo(questions=1, cards=2).run()
    assert chimes(glasses) == [(15, 10, ["22:00"])]
    assert len(glasses.lit) == 1
    assert [words for _, words in glasses.said] == [("watch", 85)], "the phone is asked for the time once, and not again"


def test_48_times_a_day():
    glasses = halo(until=24 * 3600).run()
    assert len(chimes(glasses)) == 48
    assert [bar for *_, bar in chimes(glasses)][:4] == [["22:00"], ["22:30"], ["23:00"], ["23:30"]]


@pytest.mark.parametrize("clock, shown", [
    ({"offset_min": 345}, []),  # a quarter to four there
    ({"offset_min": 345, "utc": JUST_BEFORE + 901}, [["4:00"]]),
    ({"offset_min": -330}, [["4:30"]]),
])
def test_by_the_wearers_own_clock(clock, shown):
    assert [bar for *_, bar in chimes(halo(hours24=False, **clock).run())] == shown


def test_the_time_shows_even_if_the_bar_leaves_it_out():
    assert chimes(halo(time=False).run()) == [(15, 10, ["22:00"])]


def test_not_when_it_is_off_or_the_clock_was_never_set():
    assert halo(chime=False, until=4000).run().lit == []
    never_set = SimulatedGlasses()
    never_set.at(4000, lambda: None)
    assert never_set.run().lit == []


def test_a_clock_that_is_set_past_the_hour_does_not_catch_up():
    glasses = halo()
    glasses.at(9, lambda: glasses.send(encode_watch(watch(utc=JUST_BEFORE + 600))))
    assert glasses.run().lit == []


def test_a_press_goes_on_to_the_whole_bar():
    glasses = halo()
    glasses.at(18, lambda: glasses.press("single"))
    glasses.run()
    first, second = glasses.lit
    assert (round(first.seconds, 1), round(second.seconds, 1)) == (3, 4)
    assert first.bar[-2:] == ["22:00", "\x0185"]
    assert [words[0] for _, words in glasses.said] == ["watch", "watch"]


def test_a_hold_starts_a_message_and_a_double_press_puts_it_out():
    glasses = halo()
    glasses.at(18, lambda: glasses.press("long"))
    glasses.at(20, lambda: glasses.press("single"))
    assert [words for _, words in glasses.run().said] == [("watch", 85), ("watch", 85), ("talk", 0), ("said", 0)]
    glasses = halo()
    glasses.at(18, lambda: glasses.press("double"))
    assert [seconds for _, seconds, _ in chimes(glasses.run())] == [3]


def test_a_card_takes_over_and_has_no_bar():
    glasses = halo()
    glasses.at(18, lambda: glasses.send(encode(1, info("Site is down"))))
    glasses.run()
    clock, card = glasses.lit
    assert clock.chimes and round(clock.seconds, 1) == 3
    assert card.lines == ["Site is down"] and card.bar == []


def test_it_is_skipped_while_something_else_is_lit():
    glasses = halo()
    glasses.at(13, lambda: glasses.send(encode(1, info("Site is down"))))
    glasses.run()
    assert len(glasses.lit) == 1 and not chimes(glasses)
