"""Presses as a finger makes them. The button reports a short press 0.4 s after its release, and a
hold only at its end, so the screen can change between the press and the report."""
import pytest
from conftest import ask, info, info_bar
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_info_bar

REPORTED = {"single": 0.5, "double": 0.45, "long": 1.2}  # seconds after the finger goes down
CARD, QUESTION = encode(1, info("Build is done")), encode(2, ask("Deploy now?", "Yes", "No"))


def halo(*plan):
    """(second, packet or how the finger presses from then on)"""
    glasses = SimulatedGlasses()
    glasses.on_say = lambda words: words[0] in ("bar", "got") and glasses.after(0.2, lambda: glasses.send(encode_info_bar(info_bar())))
    for when, what in plan:
        if isinstance(what, str):
            glasses.at(when + REPORTED[what], lambda kind=what: glasses.press(kind))
        else:
            glasses.at(when, lambda packet=what: glasses.send(packet))
    glasses.run()
    return glasses, [words for when, words in glasses.said if when > 5 and words[0] not in ("got", "bar")]


@pytest.mark.parametrize("after", [0.1, 2, 2.9, 3.5, 3.9])
def test_a_hold_on_a_card_is_a_reply_to_it_even_if_the_light_goes_out_meanwhile(after):
    assert halo((10, CARD), (10 + after, "long"))[1] == [("talk", 1), ("said", 1)]


@pytest.mark.parametrize("after", [0.1, 6.7, 7.5, 7.9])
def test_a_hold_on_a_question_answers_it_even_if_the_light_goes_out_meanwhile(after):
    glasses, said = halo((10, QUESTION), (10 + after, "long"))
    assert said == [("answer", 2, 0)]
    assert sum(lit.seconds for lit in glasses.lit if lit.start > 5 and lit.lines) <= 8.2, "and it does not light up again"


def test_a_hold_well_after_the_light_went_out_is_a_new_message():
    glasses, said = halo((10, QUESTION), (19, "long"))
    assert said == [("timeout", 2), ("talk", 0), ("said", 0)]


def test_a_short_press_right_after_the_light_went_out_lights_the_bar():
    glasses, said = halo((10, CARD), (14.1, "single"))
    assert said == []
    assert [(lit.lines, bool(lit.bar)) for lit in glasses.lit if lit.start > 5] == [(["Build is done"], True), ([], True)]


@pytest.mark.parametrize("before", [0.15, 0.2, 0.3, 0.4])
@pytest.mark.parametrize("kind", ["single", "double"])
def test_a_card_that_comes_during_a_press_is_not_skipped(kind, before):
    glasses, _ = halo((10, encode(3, info("Earlier"))), (11, kind), (11 + before, CARD))
    assert [round(lit.seconds) for lit in glasses.lit if lit.lines == ["Build is done"]] == [4]


def test_a_question_that_comes_during_a_press_starts_at_its_first_option():
    glasses, _ = halo((10, CARD), (11, "single"), (11.2, QUESTION))
    assert [lit.lines for lit in glasses.lit if lit.lines][-1] == ["Deploy now?", "> Yes", "  No "]


def test_a_press_as_soon_as_a_card_is_there_goes_past_it():
    glasses, _ = halo((10, CARD), (10.1, "single"))
    card, bar = glasses.lit
    assert card.seconds == pytest.approx(0.5, abs=0.21)
    assert not bar.lines and bar.seconds == pytest.approx(10, abs=0.21)


def test_the_bar_goes_out_ten_seconds_after_the_last_press_whatever_came_between():
    glasses, said = halo((10, CARD), (11, "long"), (14, "single"), (16, CARD[:3] + b"\x09" + CARD[4:]))
    assert said == [("talk", 1), ("said", 1)]
    assert glasses.lit[-1].end == pytest.approx(24.5, abs=0.21) and not glasses.lit[-1].lines


def test_a_double_press_ends_the_wait_after_talking():
    glasses, said = halo((10, CARD), (10.5, "long"), (13, "single"), (14, "double"), (15, "double"))
    assert said == [("talk", 1), ("said", 1)]
    assert glasses.lit[-1].end == pytest.approx(15.5, abs=0.21)


def test_a_double_press_ends_the_wait_for_the_next_one_and_shows_nothing():
    """Without it the last card would come back."""
    glasses = SimulatedGlasses()
    glasses.at(5, lambda: glasses.send(CARD))
    glasses.on_say = lambda words: words[0] == "bar" and glasses.after(0.2, lambda: glasses.send(encode_info_bar(info_bar(cards=1))))
    for when, kind in ((15, "single"), (17, "single"), (18, "double")):
        glasses.at(when, lambda kind=kind: glasses.press(kind))
    glasses.run()
    assert glasses.lit[-1].end == pytest.approx(18, abs=0.21)
    assert not glasses.lit[-1].lines
