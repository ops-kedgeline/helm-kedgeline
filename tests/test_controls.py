"""What each press and tap does is the wearer's choice. Times are real, the clock is simulated: a tap is
reported about 1.2 s after it began, because the chip waits for a second and a third."""
import pytest
from conftest import CONTROLS, ask, info, page, info_bar
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from simulator import SimulatedGlasses

from bridge.messages import INPUTS, MOVES, encode, encode_info_bar

CARD, QUESTION = encode(1, info("Build is done")), encode(2, ask("Deploy now?", "Yes", "No"))
CONFIRM = encode(3, ask("Delete it?", "Yes", "No", confirm=True))
TAPS = {"tap": "single", "double_tap": "double", "triple_tap": "triple"}
BUTTON = {"press": "single", "hold": "long", "double_press": "double"}
ALL_TAPS = {"tap": "speak", "double_tap": "next", "triple_tap": "back"}


def halo(controls, *plan, loses_wake=False):
    """(second, packet or input as it is reported), after the phone told the glasses the controls at second 1."""
    glasses = SimulatedGlasses(loses_wake)
    glasses.on_say = lambda words: words[0] == "bar" and glasses.after(0.2, lambda: glasses.send(encode_info_bar(info_bar(controls=controls))))
    for when, what in plan:
        if isinstance(what, bytes):
            glasses.at(when, lambda packet=what: glasses.send(packet))
        elif what in TAPS:
            glasses.at(when, lambda kind=TAPS[what]: glasses.tap(kind))
        else:
            glasses.at(when, lambda kind=BUTTON[what]: glasses.press(kind))
    glasses.run()
    return glasses, [words for when, words in glasses.said if when > 5 and words[0] not in ("got", "bar")]


def lit_after(glasses, second):
    return [lit for lit in glasses.lit if lit.start >= second]


@pytest.mark.parametrize("name", TAPS)
def test_each_kind_of_tap_can_light_the_bar(name):
    glasses, _ = halo({name: "next"}, (10, name))
    [lit] = lit_after(glasses, 9)
    assert lit.bar[0] == "21:41" and lit.seconds == pytest.approx(10, abs=0.21)


@pytest.mark.parametrize("name", TAPS)
def test_each_kind_of_tap_can_speak_and_go_back(name):
    glasses, said = halo({name: "speak"}, (10, name), (15, "press"))
    assert said == [("talk", 0), ("said", 0)]
    glasses, _ = halo({name: "back"}, (10, CARD), (12, name), (15, name))
    card, bar = lit_after(glasses, 9)
    assert (card.end, bar.end) == (pytest.approx(12, abs=0.21), pytest.approx(15, abs=0.21)) and not bar.lines


@pytest.mark.parametrize("name", TAPS)
@pytest.mark.parametrize("move", ["none", "back"])
def test_a_tap_that_is_off_or_only_goes_back_leaves_the_dark_alone(name, move):
    glasses, said = halo({name: move}, (10, name))
    assert not lit_after(glasses, 9) and said == []


def test_without_taps_a_knock_costs_no_time():
    awake = halo({}, (10, "press"))[0].awake_s
    assert halo({}, (10, "press"), *((20 + i, "tap") for i in range(50)))[0].awake_s == awake
    knocks = halo({"triple_tap": "next"}, (10, "press"), *((20 + i, "tap") for i in range(50)))[0]
    assert knocks.awake_s - awake == pytest.approx(5, abs=0.2) and not lit_after(knocks, 19), "a tenth of a second each to learn which it was"


def test_taps_go_through_a_question_but_never_answer_it():
    for question in (QUESTION, CONFIRM):
        glasses, said = halo({"tap": "speak", "double_tap": "next"}, (10, question), (12, "tap"), (14, "double_tap"), (16, "tap"))
        assert lit_after(glasses, 9)[0].lines[-2:] == ["  Yes", "> No "]
        assert said == [("timeout", question[3])]
    glasses, said = halo({"tap": "speak"}, (10, CONFIRM), (12, "hold"), (14, "tap"))
    assert said == [("later", 3)], "nor confirm it"
    assert halo({"tap": "speak"}, (10, CONFIRM), (12, "hold"), (14, "hold"))[1] == [("answer", 3, 0)]


def test_a_tap_that_began_before_something_lit_up_does_not_skip_it():
    glasses, _ = halo(ALL_TAPS, (10, CARD), (11, "triple_tap"))
    assert lit_after(glasses, 9)[0].seconds == pytest.approx(4, abs=0.21)


def test_a_tap_reported_just_after_the_light_went_out_counts_for_what_was_lit():
    assert halo(ALL_TAPS, (10, CARD), (14.8, "tap"))[1] == [("talk", 1), ("said", 1)]
    glasses, said = halo(ALL_TAPS, (10, QUESTION), (18.8, "double_tap"), (21, "hold"))
    assert said == [("answer", 2, 1)], "the next option lights up again"
    assert halo(ALL_TAPS, (10, QUESTION), (18.8, "triple_tap"))[1] == [("later", 2)]


def test_the_button_can_be_swapped():
    swapped = {"press": "back", "hold": "next", "double_press": "speak"}
    glasses, said = halo(swapped, (10, QUESTION), (12, "hold"), (14, "double_press"))
    assert said == [("answer", 2, 1)]
    assert halo(swapped, (10, QUESTION), (12, "press"))[1] == [("later", 2)]
    glasses, said = halo(swapped, (10, CARD), (12, "double_press"), (15, "press"))
    assert said == [("talk", 1), ("hush", 1)]


@pytest.mark.parametrize("loses_wake", [False, True])
@pytest.mark.parametrize("name", BUTTON)
def test_any_press_of_the_button_lights_the_dark_glasses(name, loses_wake):
    controls = {"press": "speak", "hold": "next", "double_press": "none"}
    glasses, said = halo(controls, (10, name), loses_wake=loses_wake)
    assert lit_after(glasses, 9)[0].bar
    assert said == ([("talk", 0), ("said", 0)] if name == "press" and not loses_wake else [])


@pytest.mark.parametrize("controls, send, yes", [
    ({}, "press = send", "hold = yes"),
    ({"press": "back", "hold": "next", "double_press": "speak"}, "hold = send", "double press = yes"),
    ({"press": "none", "hold": "speak", "double_press": "next"}, "hold = send", "hold = yes"),
])
def test_the_screen_names_the_right_press(controls, send, yes):
    speak = next(name for name in BUTTON if (CONTROLS | controls)[name] == "speak")
    glasses, _ = halo(controls, (10, CARD), (12, speak), (60, CONFIRM), (62, speak))
    lines = [line for lit in glasses.lit for line in lit.lines]
    assert send in lines and yes in lines


def test_a_broken_motion_sensor_leaves_the_button_working(glasses, monkeypatch):
    from halo_emulator.stubs.imu import ImuStub

    def broken(self, func=None):
        raise RuntimeError("IMU not initialized")

    monkeypatch.setattr(ImuStub, "tap_callback", broken)
    g = glasses()
    g.press()
    assert g.lit()


controls = st.fixed_dictionaries({name: st.sampled_from(MOVES) for name in INPUTS}).filter(
    lambda c: {"next", "speak"} <= {c[name] for name in BUTTON})
steps = st.lists(st.tuples(st.sampled_from([0.1, 0.5, 1.3, 2, 4.5, 8.5]), st.sampled_from([*BUTTON, *TAPS, CARD, QUESTION, CONFIRM, encode(4, page("- a"))])), max_size=12)


@settings(max_examples=150, deadline=None, derandomize=True, suppress_health_check=[HealthCheck.too_slow])
@given(controls, steps, st.booleans())
def test_any_controls_in_any_order(chosen, steps, loses_wake):
    """run() checks that it ends dark and asleep, and that nothing failed."""
    when, plan = 5, []
    for number, (gap, what) in enumerate(steps, 10):
        when += gap
        plan.append((when, what[:3] + bytes([number]) + what[4:] if isinstance(what, bytes) else what))
    glasses, said = halo(chosen, *plan, loses_wake=loses_wake)
    ended = [words[1] for words in said if words[0] in ("answer", "later", "timeout")]
    assert len(set(ended)) == len(ended), "a question ends once"
    if not any(what in BUTTON for _, what in plan):
        assert not any(words[0] == "answer" for words in said), "taps never answer"
    spoken = [words for words in said if words[0] in ("talk", "said", "hush")]
    assert [words[0] == "talk" for words in spoken] == [True, False] * (len(spoken) // 2)
