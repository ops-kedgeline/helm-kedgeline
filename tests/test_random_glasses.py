"""Random presses, messages, motion and junk in any order, on simulated time.
Whatever happens, a few simple rules must hold. When one breaks, Hypothesis
looks for the shortest sequence that breaks it and prints that."""
from conftest import ask, card, fit, info, page, info_bar
from hypothesis import HealthCheck, example, given, settings
from hypothesis import strategies as st
from simulator import SimulatedGlasses

from bridge.messages import encode, encode_info_bar

CARD_S, ASK_S, BAR_S, GLANCE_S, HOLD_S, TALK_S, HALF_HOUR_S, CLICK_S, LATE_S, WAKE_S, READ = 4, 8, 10, 3, 1, 30, 5, 0.4, 1.5, 1, 20  # as in device/main.lua
SLACK = 0.21  # the script looks up every 0.1 s

words = st.text("abcdefghij @\n", min_size=1, max_size=60)
texts = st.text("abcdefghij @\n", min_size=1, max_size=250)  # up to more than a page
option_lists = st.lists(st.text("ABCDEFGHIJK", min_size=1, max_size=11), min_size=2, max_size=3, unique=True)
gaps = st.sampled_from([0, 0.05, 0.1, 0.35, 0.95, 1.05, 2, 3.95, 4.05, 7.95, 8.05, 30])
kinds = st.sampled_from(["single", "single", "long", "long", "long", "double"])
questions = st.tuples(st.just("ask"), words, option_lists, st.booleans())
actions = st.one_of(
    st.tuples(st.just("press"), kinds),
    questions,
    st.tuples(st.just("part"), words),  # the first page of a question
    st.tuples(st.just("card"), texts),
    st.tuples(st.just("page"), st.lists(st.text("klmnop -", min_size=1, max_size=20), min_size=1, max_size=10)),
    st.tuples(st.just("bar"), st.integers(0, 2), st.integers(0, 2)),
    st.tuples(st.just("again")),  # the bridge sends its last packet once more
    st.tuples(st.just("move")),
    st.tuples(st.just("junk"), st.binary(max_size=20)),
)
# Pure chance hardly ever answers a question, so some are followed by a wearer who tries
presses = st.lists(st.tuples(st.sampled_from([0.35, 1.05, 2]), st.tuples(st.just("press"), kinds)), min_size=1, max_size=5)
decisions = st.tuples(gaps, questions, presses).map(lambda d: [(d[0], d[1]), *d[2]])
scenes = st.one_of(st.tuples(gaps, actions).map(lambda step: [step]), decisions)
sequences = st.lists(scenes, max_size=12).map(lambda parts: [step for part in parts for step in part])
quiet = st.lists(st.tuples(gaps, st.one_of(st.tuples(st.just("move")), st.tuples(st.just("junk"), st.binary(max_size=20)))), max_size=15)
many = settings(max_examples=150, deadline=None, derandomize=True, suppress_health_check=[HealthCheck.too_slow])


def is_real(packet):
    """Random bytes can happen to be a valid message."""
    return len(packet) >= 4 and packet[0] in (0x0A, 0x0C) and int.from_bytes(packet[1:3], "big") == len(packet) - 3


def play(sequence, loses_wake):
    """Returns the glasses after the sequence, and the questions sent by number."""
    glasses, asks, when, last = SimulatedGlasses(loses_wake), {}, 0.5, None  # asks: None for a part
    for number, (gap, (what, *rest)) in enumerate(sequence, 1):
        when += gap
        if what == "press":
            glasses.at(when, lambda kind=rest[0]: glasses.press(kind))
        elif what == "move":
            glasses.at(when, glasses.tap)
        elif what == "junk":
            if not is_real(rest[0]):
                glasses.at(when, lambda packet=rest[0]: glasses.send(packet))
        else:
            if what == "ask":
                asks[number] = rest
                last = encode(number, ask(rest[0], *rest[1], confirm=rest[2]))
            elif what == "part":
                asks[number] = None
                last = encode(number, card(fit(rest[0], 9) + "\n1/2", "the end", options=["A", "B"]))
            elif what == "card":
                last = encode(number, info(rest[0]))
            elif what == "page":
                last = encode(number, page(*rest[0]))
            elif what == "bar":
                last = encode_info_bar(info_bar(*rest, utc=1798149585))  # 15 seconds before ten
            if last:
                glasses.at(when, lambda packet=last: glasses.send(packet))
    return glasses.run(), asks


def shows_ask(lit):
    return any(line.startswith("> ") for line in lit.lines)


def marked(lit):
    """The option at the mark, when the light went out."""
    return [line.rstrip() for line in lit.lines if line.startswith("> ")][-1]


def goes_on(lit):
    return marked(lit) == "> Next card"


def shows_part(lit):
    return lit.lines[-1:] == ["1/2"]


def shows_page(lit):
    return bool(lit.lines) and set(lit.lines[-1]) <= set("klmnop -")


@many
@given(sequences, st.booleans())
# A press that began before the question was lit, and one that wakes the glasses
@example([(0, ("ask", "a", ["A", "B"], False)), (0.35, ("press", "long"))], False)
@example([(0, ("press", "single")), (0.1, ("card", "a"))], False)
@example([(0, ("press", "long")), (0.1, ("ask", "a", ["A", "B"], False))], False)
@example([(0, ("ask", "a", ["A", "B"], True)), (1.05, ("press", "long")), (2, ("press", "long"))], False)
# Holds that outlast the light, on a question and on its confirm screen
@example([(0, ("ask", "a", ["A", "B"], True)), (8.05, ("press", "long")), (2, ("press", "long"))], False)
@example([(0, ("ask", "a", ["A", "B"], True)), (2, ("press", "long")), (8.05, ("press", "long"))], False)
@example([(0, ("page", ["- k"])), (8.05, ("press", "long")), (2, ("press", "double"))], False)
# Back from the confirm screen, and answered after all
@example([(0, ("ask", "a", ["A", "B"], True)), *[(2, ("press", kind)) for kind in ("long", "double", "long", "long")]], False)
# On from the first page of a question to nothing, to the rest, and out
@example([(0, ("part", "a")), (2, ("press", "single"))], False)
@example([(0, ("part", "a")), (2, ("press", "long")), (1.05, ("ask", "b", ["A", "B"], False)), (2, ("press", "long"))], False)
@example([(0, ("part", "a")), (2, ("press", "double"))], False)
# A packet that is lost as it wakes the glasses, at the same moment as the half hour
@example([(0, ("bar", 0, 0)), (0, ("ask", "@", ["A", "AA"], False)), *[(2, ("press", "single"))] * 3, (8.05, ("ask", "@", ["A", "AA"], False))], True)
# Something else comes just as the wearer goes on from the first page
@example([(0, ("part", "a")), (0.95, ("part", "b")), (0, ("press", "single"))], False)
# On to the next card from a question that came by itself, and one more press just after its time was up
@example([(0, ("ask", "a", ["A", "B"], True)), (0.35, ("bar", 1, 1)), *[(2, ("press", kind)) for kind in ("single", "single", "long")]], False)
@example([(0, ("ask", "a", ["A", "B"], False)), (2, ("press", "single")), (8.05, ("press", "single"))], False)
# Back to the list, on to a page that never comes, and a card that comes while the wearer speaks
@example([(0, ("page", ["- k"])), *[(2, ("press", kind)) for kind in ("long", "double", "single")]], False)
@example([(0, ("page", ["- k"])), (2, ("press", "long")), (2, ("card", "b")), (2, ("press", "single"))], False)
def test_any_order_of_events(sequence, loses_wake):
    glasses, asks = play(sequence, loses_wake)

    # Each question that was shown ends in exactly one way, and none ends unseen
    ends = [(when, words) for when, words in glasses.said if words[0] in ("answer", "later", "timeout")]
    outcomes = [(when, words) for when, words in ends if asks[words[1]]]
    ask_screens = [lit for lit in glasses.lit if shows_ask(lit)]
    assert len(outcomes) == len(ask_screens)
    assert len({words[1] for _, words in outcomes}) == len(outcomes)

    for (when, words), lit in zip(outcomes, ask_screens):
        _, options, confirm = asks[words[1]]
        assert -SLACK <= when - lit.end <= SLACK + (0 if words[0] == "later" and not confirm and not goes_on(lit) else LATE_S)  # a hold may outlast the light
        bar = next((other for other in glasses.lit if other.start == lit.end and not other.lines), None)  # it may stay after the question
        longs = [at for at, kind in lit.presses + (bar.presses if bar else []) + lit.after if kind == "long" and at - lit.start >= HOLD_S - 0.01 and at <= when]
        if words[0] == "answer":  # only by long presses, and only for what the wearer saw
            chosen = options[words[2]]
            assert len(longs) >= (2 if confirm else 1)
            assert lit.lines[-3:] == ["Send?", chosen, "hold = yes"] if confirm else marked(lit) == f"> {chosen}"
        elif words[0] == "later":
            assert any(kind != "long" for _, kind in lit.presses) or longs and (confirm or goes_on(lit))

    # The first page of a question can only be left, or gone on from. When nothing comes then, it was left
    parts = [(when, words) for when, words in ends if not asks[words[1]]]
    assert all(words[0] != "answer" for _, words in parts) and len({words[1] for _, words in parts}) == len(parts)
    for lit in filter(shows_part, glasses.lit):
        went_on = any(words[0] == "glance" and -SLACK <= when - lit.end <= LATE_S + SLACK for when, words in glasses.said)
        left = any(-SLACK <= when - lit.end <= LATE_S + GLANCE_S + 2 * SLACK for when, _ in parts)
        assert left or went_on and any(-SLACK <= at - lit.end <= LATE_S + GLANCE_S + 2 * SLACK for at in glasses.arrivals)

    # A press on a page always asks for the next one, and everything said is sent or dropped
    for lit in glasses.lit:
        if shows_page(lit) and lit.presses and lit.presses[-1][1] == "single" and lit.presses[-1][0] - max([lit.start, *(at for at, _ in lit.presses[:-1])]) > CLICK_S + SLACK:
            assert any(words[0] == "glance" and abs(when - lit.end) <= SLACK for when, words in glasses.said)
    spoken = [words for _, words in glasses.said if words[0] in ("talk", "said", "hush")]
    assert [words[0] == "talk" for words in spoken] == [True, False] * (len(spoken) // 2)
    assert all(began[1] == ended[1] for began, ended in zip(spoken[::2], spoken[1::2]))

    # Nothing stays lit for longer than its time after the last press. Nor for less,
    # unless a press or a new message ends it. The press that woke Halo ends nothing
    used = -BAR_S  # the last press so far
    for before, lit, after in zip([None, *glasses.lit], glasses.lit, [*glasses.lit[1:], None]):
        last_press = max([lit.start, *(at for at, _ in lit.presses)])
        by_press = lit.by.startswith("button") or any(-0.01 <= lit.start - at <= WAKE_S + SLACK for at in glasses.pressed)
        chimes = lit.chimes and not by_press
        if (not before or before.end < lit.start) and (by_press or not lit.lines and not chimes):
            used = max(used, lit.start)  # it was dark
        used = max([used, *(at for at, _ in lit.presses)])
        if not lit.lines and not chimes:  # only the bar: until a while after the last press, or while the phone is asked
            assert lit.end <= max(used + BAR_S, last_press + GLANCE_S) + SLACK
            if not lit.presses and not any(lit.start <= at <= lit.end for at in glasses.arrivals) and not (after and "press = send" in after.lines):
                assert lit.end >= min(used - WAKE_S + BAR_S, lit.start + GLANCE_S) - SLACK
            continue
        talks = "press = send" in lit.lines
        time_lit = TALK_S if talks else ASK_S if shows_ask(lit) or shows_page(lit) or shows_part(lit) else HALF_HOUR_S if chimes else CARD_S
        time_lit = max(time_lit, 0 if shows_ask(lit) else len("\n".join(lit.lines)) / READ)  # no question here is that long
        assert lit.end - last_press <= time_lit + SLACK
        held = not lit.lines and after and "press = send" in after.lines  # the press that woke Halo began a message
        if not talks and not held and not lit.presses and not any(lit.start <= at <= lit.end for at in glasses.arrivals):
            assert lit.seconds >= time_lit - SLACK
    # run() itself checks that it ends dark and asleep, and that no callback failed


@many
@given(quiet, st.booleans())
def test_motion_and_junk_cost_next_to_nothing(sequence, loses_wake):
    glasses, _ = play(sequence, loses_wake)
    assert glasses.lit == []
    assert [words[0] for _, words in glasses.said if words[0] != "awake"] == ["bar"]  # asks for the time once
    assert glasses.awake_s <= GLANCE_S + len(glasses.arrivals) * (1 + SLACK) + SLACK  # motion costs no time at all


@many
@given(sequences)
def test_awake_only_for_a_reason(sequence):
    """Time awake is paid for by screens, presses that ask for news, and packets."""
    glasses, _ = play(sequence, loses_wake=False)
    presses = sum(action[0] == "press" for _, action in sequence)
    packets = len(glasses.arrivals)
    allowed = GLANCE_S + sum(lit.seconds + LATE_S for lit in glasses.lit) + presses * (GLANCE_S + SLACK) + packets * (1 + SLACK)
    assert glasses.awake_s <= allowed + SLACK
