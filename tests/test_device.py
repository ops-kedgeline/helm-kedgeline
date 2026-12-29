"""device/main.lua: what it shows, what it answers, and that it is dark and
asleep whenever there is nothing to show."""
import json
import time

import numpy as np
import pytest
from conftest import ROOT, ask, card, info, long_ask, main_lua, note, page, wait_for

from bridge.messages import encode_info_bar

# The pictograms in the bar, as in shared/contract.ts
FULL, MAIL, NO_PHONE, MIC = "\x01", "\x08", "\x0c", "\x7f"

QUESTIONS = json.loads((ROOT / "shared" / "fixtures" / "questions.json").read_text(encoding="utf-8"))
FIXTURES = json.loads((ROOT / "shared" / "fixtures" / "wrap.json").read_text(encoding="utf-8"))
W = "W" * 20
# A full page as the server makes it: 10 lines, filled up with spaces to the longest
FULL_PAGE = ["- Ask the harbour ", "  master about our", "  berth           ", "- Buy rope for the", "  anchor and a new",
             "  lantern         ", "- Mend the sail   ", "- Oil the wheel   ", "- Count the ropes ", "1/3"]


# Battery ---------------------------------------------------------------------


def test_dark_and_asleep_at_rest_and_through_head_movement(glasses):
    g = glasses()
    naps = g.naps
    for _ in range(5):
        g.emu.inject_imu_tap()
        time.sleep(0.1)
        assert g.dark and g.asleep
    time.sleep(0.5)
    assert g.naps == naps, "no polling while dark"
    assert g.said == []


def test_real_times(glasses):
    """With the numbers as they are in the file: 4 s for a card, 8 s for an ask."""
    g = glasses(CARD_S=4, ASK_S=8)
    assert main_lua() == main_lua(CARD_S=4, ASK_S=8, BAR_S=10, GLANCE_S=3, CHECK_S=0, HOLD_S=1, READ=20)
    for seq, shown, seconds in (1, info("Hi"), 4), (2, ask("Ship it?", "yes", "no"), 8):
        g.show(seq, shown)
        start = time.monotonic()
        assert g.rests(timeout=seconds + 3)
        assert seconds - 0.5 < time.monotonic() - start < seconds + 2


@pytest.mark.parametrize("shown", [card("x" * 20 + "\n" + "y" * 129), ask("x" * 140, "yes", "no")])
def test_a_full_screen_stays_lit_until_it_is_read(glasses, shown):
    g = glasses(READ=50)  # 150 characters or a few less, at 50 in a second
    g.show(1, shown)
    start = time.monotonic()
    assert g.rests(timeout=6)
    assert 2.3 < time.monotonic() - start < 4


@pytest.mark.parametrize(
    "name, shown",
    [
        ("card", info("Meeting moved to 3pm, room 4")),
        ("card_fullest", info(f"{W} " * 10)),
        ("card_four_lines", info("3 new\ndeploy ok\nPR 12 merged\nrain at 4pm")),
        ("page_full", page(*FULL_PAGE)),
        ("ask", ask("Build 42 passed. Ship it?", "yes", "no")),
        ("ask_fullest", ask(f"{W} " * 7, "W" * 11, "no", "later")),
    ],
)
def test_picture_of_a_card(glasses, name, shown):
    g = glasses(CARD_S=5, ASK_S=5)
    g.show(1, shown)
    g.save(name)


def test_picture_of_an_option_and_the_confirm_screen(glasses):
    g = glasses(CARD_S=5, ASK_S=5)
    g.show(1, ask("Delete the old backups?", "no", "delete them", confirm=True))
    g.press()
    assert g.draws("> delete them")
    time.sleep(0.05)
    g.save("ask_second_option")
    g.hold()
    assert g.draws("hold = yes")
    time.sleep(0.05)
    g.save("confirm")


# Text ------------------------------------------------------------------------


def test_lines_are_shown_as_they_come(glasses):
    g = glasses(CARD_S=0.1, ASK_S=0.1)
    seq = 0
    for case in FIXTURES:
        for want, shown in (
            (case["card"], card("\n".join(case["card"]))),
        ):
            if not case["card"]:
                continue  # the server refuses an empty text
            seq += 1
            g.drawn.clear()
            g.emu.clear_bluetooth_sent()
            g.send(seq, shown)  # wakes
            assert g.says("awake")
            g.send(seq, shown)
            assert g.says(f"got {seq} 85")
            assert g.rests()
            assert g.drawn == want, case["input"]


# Cards -----------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["single", "double"])
def test_a_press_goes_past_a_card_to_the_bar(glasses, kind):
    g = glasses(CARD_S=5)
    g.show(1, info("Hi"), cards=1)
    time.sleep(0.4)
    g.press("double")
    assert g.only_bar()
    g.press(kind)
    if kind == "single":
        assert g.says("glance"), "on to what waits"
    else:
        assert g.rests(timeout=1), "and out"
        assert g.said == ["awake", "got 1 85"], "looking never acts"


def test_a_card_that_nobody_touches_goes_dark_at_once(glasses):
    g = glasses(CARD_S=0.5, BAR_S=5)
    g.show(1, info("Hi"))
    assert g.rests(timeout=1.5)
    assert g.said == ["awake", "got 1 85"]


def test_the_bar_stays_until_a_while_after_the_last_press(glasses):
    g = glasses(CARD_S=1, BAR_S=2.5)
    g.show(1, page("- a", "1/2"), cards=1)
    g.press()
    start = time.monotonic()
    assert g.says("glance")
    g.send(2, info("Hi"))
    assert g.draws("Hi")
    assert g.only_bar(2), "the card's time was up"
    assert g.rests()
    assert 2.2 < time.monotonic() - start < 3.6, "counted from the press, not from the card"


def test_a_press_keeps_the_bar_lit(glasses):
    g = glasses(BAR_S=2.2, GLANCE_S=0.3)
    g.look()
    for _ in range(3):  # nothing waits, and there is no card to show again
        time.sleep(1.2)
        assert g.only_bar()
        g.press()
    time.sleep(1.2)
    assert not g.dark
    assert g.rests()


def test_a_new_round_counts_anew(glasses):
    g = glasses(CARD_S=5, BAR_S=5)
    g.look(cards=1)
    assert g.says("glance")
    g.send(1, info("One"))
    assert g.draws("One")
    g.press()
    assert g.only_bar()
    assert wait_for(lambda: g.said == ["bar 85", "glance", "got 1 85", "bar 85"]), "all were gone past, so it asks what waits now"
    g.send_info_bar(cards=1)
    assert g.bar_is("21:41", f"{FULL}85  {MAIL}1")
    g.press()
    assert wait_for(lambda: g.said.count("glance") == 2)
    g.send(2, info("Two"))
    assert g.draws("Two")


@pytest.mark.parametrize("reported_late", ["single", "double"])
def test_a_short_press_just_after_a_question_is_for_the_bar(glasses, reported_late):
    g = glasses(ASK_S=1, BAR_S=5, LATE_S=2)
    g.show(1, ask("Ship it?", "yes", "no"), questions=1, cards=1)
    g.press()
    assert g.draws("> no")
    assert g.only_bar(3), "its time was up"
    g.press(reported_late)
    assert g.says("timeout 1"), "not later, and no other answer is marked"
    if reported_late == "single":
        assert g.says("glance")
    else:
        assert g.rests(timeout=1)


def test_waking_packet_lost(glasses):
    g = glasses()
    g.send(1, info("Hi"))
    assert g.says("awake")
    assert g.dark
    g.send(1, info("Hi"))
    assert g.lit()
    assert g.said == ["awake", "got 1 85"]


def test_waking_packet_lost_and_the_phone_is_slow(glasses):
    g = glasses()
    g.send(1, info("Hi"))
    assert g.says("awake")
    assert g.rests(), "gives up waiting and sleeps"
    g.show(1, info("Hi"))


def test_waking_packet_delivered(glasses):
    g = glasses(press_after=0)
    g.send(1, info("Hi"))
    assert g.lit()
    assert g.said == ["got 1 85"]


def test_repeated_seq_is_shown_once(glasses):
    g = glasses()
    g.show(7, info("Hi"))
    g.send(7, info("Hi"))  # while lit
    assert wait_for(lambda: g.said.count("got 7 85") == 2)
    assert g.rests()
    g.emu.clear_bluetooth_sent()
    g.send(7, info("Hi"))  # while dark: the first one wakes
    assert g.says("awake")
    g.send(7, info("Hi"))
    assert g.says("got 7 85")
    time.sleep(0.3)
    assert g.rests()
    assert g.drawn == ["Hi"]
    g.show(8, info("Hi"))


def test_malformed_packets_are_ignored(glasses):
    g = glasses(press_after=0)  # so that each one reaches the script
    for packet in b"\x0a", b"\x0a\x00\x05\x01\x00Hi", b"\x0a\x00\x00", b"\x0a\x00\x01\x01", b"\x0a\x00\x02\x01\x00", b"\x0b\x00\x04\x01\x00Hi", b"\x99\x00\x01\x01":
        g.emu.inject_bluetooth_data(packet)
        assert g.rests()
    assert not any(words.startswith("got") for words in g.said)
    g.send(1, info("Hi"))
    assert g.says("got 1 85")


# Asks ------------------------------------------------------------------------


@pytest.mark.parametrize("options", [("yes", "no"), ("a", "b", "c")])
def test_single_goes_through_the_options_and_long_answers(glasses, options):
    g = glasses()
    for presses in range(len(options) + 1):  # one too many: round to the first
        g.show(presses + 1, ask("Which?", *options))
        for i in range(presses):
            g.press()
            assert g.draws(f"> {options[(i + 1) % len(options)]}")
        g.hold()
        assert g.says(f"answer {presses + 1} {presses % len(options)}")
        assert g.only_bar()
        assert g.rests()
        assert g.said[2:] == [f"answer {presses + 1} {presses % len(options)}", "bar 85"]


def test_all_options_are_there_and_the_mark_moves(glasses):
    g = glasses(ASK_S=5)
    g.show(1, ask("Ship it?", "Ship it", "Wait"))
    assert g.drawn == ["Ship it?", "> Ship it", "  Wait   "]
    g.press()
    assert g.draws("> Wait")
    assert g.drawn[3:] == ["  Ship it", "> Wait   "], "as wide as before, and the question is not drawn again"


def test_double_is_later(glasses):
    g = glasses()
    g.show(1, ask("Ship it?", "yes", "no"))
    g.press("double")
    assert g.says("later 1")
    assert g.only_bar()
    g.press("double")
    assert g.rests(timeout=1)


def test_the_last_choice_is_the_next_card_while_something_waits(glasses):
    g = glasses(ASK_S=5)
    g.show(1, ask("Ship it?", "yes", "no", confirm=True), questions=1, cards=1)
    assert wait_for(lambda: g.drawn == ["Ship it?", "> yes", "  no ", "Ship it?", "> yes      ", "  no       ", "  Next card"]), "once the count is there"
    g.save("question_next_card")
    g.press()
    assert g.draws("> no")
    g.press()
    assert g.draws("> Next card")
    g.press()
    assert g.draws("> yes"), "round and round"
    for _ in range(2):
        g.press()
        time.sleep(0.1)
    g.hold()
    assert g.says("later 1") and g.says("glance"), "nothing to confirm"
    assert g.said[2:] == ["later 1", "glance"]
    g.send(2, info("Rain at 4"))
    assert g.draws("Rain at 4")
    assert g.bar == ["21:41", f"{FULL}85  {MAIL}1"], "the question still waits"


def test_the_next_card_after_the_last_question_is_the_first_again(glasses):
    g = glasses(ASK_S=5)
    g.look(questions=2)
    for seq in 1, 2:
        assert wait_for(lambda: g.said.count("glance") == seq), "also when all were gone past"
        g.send(seq, ask(f"Question {seq}?", "yes"))
        assert g.draws("  Next card")
        g.press()
        assert g.draws("> Next card")
        g.hold()
        assert g.says(f"later {seq}")
    assert wait_for(lambda: g.said.count("glance") == 3)


def test_no_next_card_when_only_the_question_waits(glasses):
    g = glasses(ASK_S=5)
    g.show(1, ask("Ship it?", "yes", "no"), questions=1)
    time.sleep(0.3)
    assert g.drawn == ["Ship it?", "> yes", "  no "]


def test_next_card_is_named_as_in_the_contract():
    contract = (ROOT / "shared" / "contract.ts").read_text(encoding="utf-8")
    assert 'NEXT_CARD = "Next card"' in contract and "NEXT_CARD = 'Next card'" in main_lua()


def test_each_press_restarts_the_time_then_timeout(glasses):
    g = glasses()
    g.show(1, ask("Ship it?", "yes", "no", "wait"))
    for option in "no", "wait":  # 2 s in total, more than ASK_S
        time.sleep(1)
        g.press()
        assert g.draws(f"> {option}", timeout=1)
    assert not g.dark
    assert g.says("timeout 1")
    assert g.rests()
    assert g.said.count("timeout 1") == 1


def test_a_hold_from_before_the_ask_is_not_an_answer(glasses):
    g = glasses(HOLD_S=1)
    g.show(1, ask("Ship it?", "yes", "no"))
    g.press("long")
    assert g.says("timeout 1")


def test_confirm(glasses):
    g = glasses()
    g.show(1, ask("Delete it?", "no", "yes", confirm=True))
    g.press()
    assert g.draws("> yes")
    g.hold()
    assert g.draws("hold = yes")
    assert g.drawn[-3:] == ["Send?", "yes", "hold = yes"]
    assert len(g.said) == 2, "nothing is sent before the second hold"
    g.hold()
    assert g.says("answer 1 1")
    assert g.rests()


@pytest.mark.parametrize("back", ["single", "double"])
def test_back_from_the_confirm_screen_to_the_same_choice(glasses, back):
    g = glasses(ASK_S=5)
    g.show(1, ask("Delete it?", "yes", "no", confirm=True))
    g.press()
    assert g.draws("> no")
    g.hold()
    assert g.draws("hold = yes")
    g.press(back)
    assert g.draws("> no")
    assert g.drawn[-3:] == ["Delete it?", "  yes", "> no "]
    assert len(g.said) == 2, "nothing is decided yet"
    g.hold()
    assert g.draws("hold = yes")
    g.hold()
    assert g.says("answer 1 1")
    assert g.rests()
    assert g.said[2:] == ["answer 1 1", "bar 85"]


def test_no_press_on_the_confirm_screen_is_later(glasses):
    g = glasses()
    g.show(1, ask("Delete it?", "yes", "no", confirm=True))
    g.hold()
    assert g.draws("hold = yes")
    assert g.says("later 1")
    assert g.rests()
    assert g.said[2:] == ["later 1", "bar 85"]


def test_a_new_message_replaces_an_ask(glasses):
    g = glasses(ASK_S=8)
    g.show(1, ask("Ship it?", "yes", "no"))
    g.send(2, info("Hi"))
    assert g.says("timeout 1")
    assert g.draws("Hi")
    assert not g.dark


# The bar ---------------------------------------------------------------------

BARS = json.loads((ROOT / "shared" / "fixtures" / "info-bar.json").read_text(encoding="utf-8"))


def test_the_bar_says_what_the_contract_says(glasses):
    g = glasses(BAR_S=0.7)
    for case in BARS:
        g.emu.set_battery_level(case["infoBar"]["battery"])
        g.emu.clear_bluetooth_sent()
        g.press()
        assert g.says(f"bar {case['infoBar']['battery']}")
        g.emu.inject_bluetooth_data(encode_info_bar(case["infoBar"]))
        parts = [part for part in case["bar"] if part]
        assert wait_for(lambda: g.bar == parts, 1), (g.bar, parts)
        assert g.rests()


def test_the_time_is_there_at_once_and_the_rest_follows(glasses):
    g = glasses()
    g.press()
    assert g.bar_is("--:--", f"{FULL}85"), "the time is not known before the first message"
    g.send_info_bar(cards=3)
    assert g.bar_is("21:41", f"{FULL}85  {MAIL}3")
    assert g.rests()
    g.press()
    assert g.bar_is("21:41", f"{FULL}85"), "its own clock, but no old counts"
    g.send_info_bar(hours24=False, battery=False, offset_min=-330)
    assert g.bar_is("4:11"), "nothing waits"
    assert g.rests()
    assert g.drawn == [], "no words below the bar"
    assert g.said == ["bar 85", "bar 85"], "looking at the time asks for nothing else"


def test_the_bar_without_a_phone(glasses):
    g = glasses()
    g.emu.set_bluetooth_connected(False)
    g.press()
    assert g.bar_is("--:--", f"{FULL}85  {NO_PHONE}")
    time.sleep(1.6)
    g.press()
    assert g.only_bar(), "no last card, and nobody to ask"
    assert g.rests()
    assert g.said == []


def test_picture_of_the_bar(glasses):
    g = glasses(CARD_S=5)
    g.emu.set_battery_level(100)
    g.press()
    assert g.says("bar 100")
    g.send_info_bar(questions=100, cards=100, utc=1798189710)  # 09:08
    assert g.bar_is("09:08", f"{FULL}100  {MAIL}9+")
    g.send(1, info("Build 4218 failed: 37 of 904 checks went wrong, most of them in checkout"))
    assert g.says("got 1 100")
    time.sleep(0.2)
    g.save("bar_and_card_fullest")


def test_a_card_that_comes_while_the_bar_is_lit_goes_below_it(glasses):
    g = glasses()
    g.press()
    assert g.says("bar 85")
    g.send_info_bar(cards=1)
    assert g.bar_is("21:41", f"{FULL}85  {MAIL}1")
    g.send(1, info("Hi"))
    assert g.draws("Hi")
    assert g.bar == ["21:41", f"{FULL}85  {MAIL}1"], "the bar stays, and that card was not one of those that wait"
    assert g.rests()
    assert g.said == ["bar 85", "got 1 85"]


def test_a_card_by_itself_has_the_bar_too(glasses):
    g = glasses()
    g.show(1, info("Hi"))
    assert g.bar_is("21:41", f"{FULL}85") and g.drawn == ["Hi"]
    g.send_info_bar(cards=2)
    assert g.bar_is("21:41", f"{FULL}85  {MAIL}2")
    assert g.rests()
    g.show(2, info("Hi"))
    assert g.bar_is("21:41", f"{FULL}85")


def test_next_goes_on_from_a_card_that_came_by_itself(glasses):
    g = glasses(CARD_S=5, ASK_S=5)
    for seq, shown in (1, info("Hi")), (2, ask("Ship it?", "yes")):
        g.show(seq, shown)
        g.send_info_bar(questions=seq - 1, cards=1)
        time.sleep(0.4)
        if g.drawn[-1].endswith("Next card"):
            g.press()
            assert g.draws("> Next card")
            g.hold()
        else:
            g.press()
        assert g.says("glance"), "one more waits"
        g.send(seq + 10, info("Rain at 4"))
        assert g.draws("Rain at 4")
        time.sleep(0.4)
        g.press()
        assert g.only_bar(), "that was all, and the glasses know it"
        assert g.rests()
        assert g.said.count("glance") == 1


def test_junk_does_not_set_the_bar(glasses):
    g = glasses()
    g.press()
    assert g.says("bar 85")
    for payload in b"\x1f", b"\x1f1 2 3", b"\x1fa b c d", b"\x1f-5 0 0 0", b"\x1f1 0 0 0 0":
        g.emu.inject_bluetooth_data(b"\x0c" + len(payload).to_bytes(2, "big") + payload)
    assert g.rests()
    assert g.bar == ["--:--", f"{FULL}85"]


# Going through what waits ----------------------------------------------------


def test_each_press_brings_the_next_one_until_none_is_left(glasses):
    g = glasses(CARD_S=5, ASK_S=5)
    g.look(questions=1, cards=2)
    assert g.says("glance")
    assert not g.dark, "the bar stays lit, so the press was felt"
    g.send(1, ask("Ship it?", "yes", "no"))
    assert g.draws("  Next card")
    g.press()
    assert g.draws("> no")
    g.press()
    assert g.draws("> Next card")
    g.hold()
    assert g.says("later 1")
    for seq, text, left in (2, "One", 2), (3, "Two", 1):
        assert wait_for(lambda: g.said.count("glance") == seq)
        g.send(seq, info(text))
        assert g.draws(text)
        assert g.bar == ["21:41", f"{FULL}85  {MAIL}{left}"], "the question still waits"
        g.press()
    assert g.only_bar(), "all were shown"
    assert g.rests()
    assert g.said.count("glance") == 3


def test_answering_goes_back_to_the_bar(glasses):
    g = glasses(ASK_S=5)
    g.look(questions=1, cards=1)
    assert g.says("glance")
    g.send(1, ask("Ship it?", "yes", "no"))
    assert g.draws("  Next card")
    assert g.bar == ["21:41", f"{FULL}85  {MAIL}2"]
    g.hold()
    assert g.says("answer 1 0")
    assert g.only_bar()
    assert g.bar_is("21:41", f"{FULL}85  {MAIL}1"), "one less, without asking"
    assert g.rests()
    assert g.said == ["bar 85", "glance", "got 1 85", "answer 1 0"]


def test_no_reply_to_a_glance_shows_the_last_card(glasses):
    g = glasses()
    g.show(1, info("Hi"))
    g.show(2, ask("Ship it?", "yes", "no"))
    assert g.rests()
    g.emu.clear_bluetooth_sent()
    g.drawn.clear()
    g.look(questions=1)
    assert g.says("glance")
    assert g.draws("Hi")
    assert g.rests()
    assert g.said[:2] == ["bar 85", "glance"] and g.said.count("glance") == 1


def test_nothing_to_show_goes_dark(glasses):
    g = glasses()
    g.look(cards=1)
    assert g.says("glance")
    assert g.rests()
    assert g.drawn == []


def test_when_nothing_waits_a_press_shows_the_last_card_without_asking(glasses):
    g = glasses(GLANCE_S=5, BAR_S=4)
    g.show(1, info("Hi"))
    assert g.rests()
    g.emu.clear_bluetooth_sent()
    g.drawn.clear()
    g.look()
    for _ in range(2):  # and the bar in between, as one round
        assert wait_for(lambda: g.below == ["Hi"], 1)
        time.sleep(0.05)  # until the script listens
        g.press()
        assert g.only_bar()
        g.send_info_bar()
        time.sleep(0.2)
        g.press()
    assert g.said == ["bar 85"] * 3


def test_with_no_phone_a_second_press_shows_the_last_card_at_once(glasses):
    g = glasses(GLANCE_S=5)
    g.show(1, info("Hi"))
    assert g.rests()
    g.drawn.clear()
    g.emu.set_bluetooth_connected(False)
    g.press()
    assert g.bar_is("21:41", f"{FULL}85  {NO_PHONE}")
    time.sleep(1.6)
    g.press()
    assert g.draws("Hi", timeout=1)


def test_a_double_press_puts_the_bar_out(glasses):
    g = glasses(press_after=0)
    g.press()
    assert g.lit()
    g.send_info_bar(questions=1)
    time.sleep(0.5)
    g.press("double")
    assert g.rests(timeout=1)
    assert g.said == ["bar 85"]


# Pages and notes ------------------------------------------------------


def test_a_full_page_as_it_comes_and_inside_the_round_display(glasses):
    g = glasses(ASK_S=5)
    g.press()
    assert g.says("bar 85")
    g.send(1, page(*FULL_PAGE))
    assert g.draws("1/3")
    assert g.drawn == FULL_PAGE, "not wrapped, trimmed or cut"
    time.sleep(0.05)
    g.save("page_full_and_bar")
    ys, xs = np.nonzero(np.asarray(g.emu.get_framebuffer().convert("L")))
    assert np.hypot(xs - 127.5, ys - 127.5).max() < 128
    assert g.bar == ["--:--", f"{FULL}85"], "and the bar stays free"


def test_a_page_stays_as_long_as_a_question(glasses):
    g = glasses(CARD_S=1, ASK_S=3)
    g.show(1, page("- Buy rope"))
    time.sleep(2)
    assert not g.dark
    assert g.rests(timeout=2)
    assert g.said == ["awake", "got 1 85"]


def test_a_press_always_asks_for_the_next_page(glasses):
    """Also when nothing else waits, and when the page lit up by itself."""
    g = glasses(ASK_S=5, GLANCE_S=2)
    g.show(1, page("- Buy rope", "1/2"))
    g.press()
    assert g.says("glance")
    g.send(2, page("- Mend the sail", "2/2"))
    assert g.draws("2/2")
    g.send_info_bar()  # nothing waits
    assert g.bar_is("21:41", f"{FULL}85")
    g.press()
    assert wait_for(lambda: g.said.count("glance") == 2)
    assert not g.dark
    assert g.rests(), "no reply"
    assert g.drawn == ["- Buy rope", "1/2", "- Mend the sail", "2/2"]


def test_a_long_card_goes_on_with_its_pages_and_then_with_what_waits(glasses):
    g = glasses(CARD_S=5, ASK_S=5, GLANCE_S=2)
    long = card("a\nb\nc\nd\n1/2", "e\n2/2")
    g.look(cards=1)
    assert g.says("glance")
    g.send(1, long)
    assert g.draws("1/2")
    assert g.bar == ["21:41", f"{FULL}85"], "it was the one that waited"
    g.press()
    assert wait_for(lambda: g.said.count("glance") == 2), "there is more"
    g.send(2, long, page=1)
    assert g.draws("2/2")
    time.sleep(0.4)
    g.press()
    assert g.only_bar(), "that was all"
    assert g.rests()
    assert g.said.count("glance") == 2
    g.look()
    assert g.draws("1/2"), "the last card again, from its first page"
    time.sleep(0.4)
    g.press()
    assert g.only_bar(), "and only that"
    assert g.said.count("glance") == 2


def test_pages_are_not_counted_among_the_cards_that_wait(glasses):
    g = glasses(ASK_S=5, GLANCE_S=2)
    g.show(1, page("- Buy rope", "1/2"), cards=2)
    for seq in 2, 3:
        g.press()
        assert g.says("glance")
        g.emu.clear_bluetooth_sent()
        g.send(seq, page("- Mend the sail", f"{seq}/3"))
        assert g.draws(f"{seq}/3")
    assert g.bar == ["21:41", f"{FULL}85  {MAIL}2"]


@pytest.mark.parametrize("question", QUESTIONS, ids=lambda q: q["name"])
def test_options_go_where_the_server_puts_them(glasses, question):
    g = glasses(ASK_S=5)
    g.show(1, card(question["pages"][-1], options=question["options"], rows=question["rows"]))
    text = question["pages"][-1].split("\n")
    lines = g.drawn[len(text):]
    assert g.drawn[:len(text)] == text and len(lines) == len(question["rows"])
    assert len({len(line) for line in lines}) == 1 and len(lines[0]) <= 20, "all as wide as the widest, and on the display"
    assert lines[0].startswith("> " + question["options"][0]) and "".join(lines).count("> ") == 1
    ys, xs = np.nonzero(np.asarray(g.emu.get_framebuffer().convert("L")))
    assert np.hypot(xs - 127.5, ys - 127.5).max() < 128
    if len(question["options"]) > 1:
        g.press()
        assert wait_for(lambda: len(g.drawn) == len(text) + 2 * len(lines))
        time.sleep(0.05)
        again = "".join(g.drawn[-len(lines):])
        assert "> " + question["options"][1] in again and again.count("> ") == 1
        g.hold()
        assert g.says("answer 1 1")


@pytest.mark.parametrize("go_on", ["single", "long"])
def test_a_long_question_is_answered_on_its_last_page(glasses, go_on):
    g = glasses(ASK_S=5, GLANCE_S=2)
    long = long_ask("yes", "no")
    g.look(questions=1, cards=1)
    assert g.says("glance")
    g.send(1, long)
    assert g.draws("1/2")
    assert g.bar == ["21:41", f"{FULL}85  {MAIL}2"], "the question still waits"
    time.sleep(0.4)
    g.press(go_on)  # there is nothing to choose yet
    assert wait_for(lambda: g.said.count("glance") == 2)
    g.send(2, long, page=1)
    assert g.draws("> yes")
    time.sleep(0.4)
    g.hold()
    assert g.says("answer 2 0")
    assert g.rests()
    assert not any(words.startswith(("later", "timeout", "talk")) for words in g.said)


@pytest.mark.parametrize("end, words", [("double", "later 1"), (None, "timeout 1"), ("tap", "timeout 1")])
def test_a_question_left_on_its_first_page_waits(glasses, end, words):
    g = glasses(ASK_S=1.5)
    g.show(1, long_ask("yes", "no"))
    if end == "tap":
        g.send_info_bar(questions=1, controls={"tap": "speak"})
        g.tap()  # a knock must not take it further
    elif end:
        g.press(end)
    assert g.says(words)
    assert g.rests()
    assert "glance" not in g.said
    g.look()
    assert g.rests() and g.drawn.count("one") == 1, "it is not kept as the last card"


def test_the_rest_of_a_question_does_not_come(glasses):
    g = glasses(ASK_S=5)
    g.show(1, long_ask("yes", "no"))
    g.press()
    assert g.says("glance")
    assert g.says("timeout 1"), "so that the server knows it still waits"
    assert g.rests()


def test_a_double_press_leaves_a_list(glasses):
    g = glasses(ASK_S=5)
    g.show(1, page("- Buy rope"))
    g.press("double")
    assert g.only_bar()
    g.press("double")
    assert g.rests(timeout=1)
    assert g.said[:2] == ["awake", "got 1 85"] and "glance" not in g.said


def test_an_empty_look_after_a_note_shows_the_last_real_card(glasses):
    g = glasses()
    g.show(1, info("Hi"))
    g.show(2, note("Agents are off"))
    assert g.drawn == ["Hi", "Agents are off"]
    assert g.rests()
    g.emu.clear_bluetooth_sent()
    g.look()
    assert g.draws("Hi")


# Talking ---------------------------------------------------------------------


def test_hold_on_the_bar_starts_a_message_and_a_press_sends_it(glasses):
    g = glasses(TALK_S=5, BAR_S=5)
    g.press()
    assert g.says("bar 85")
    g.send_info_bar()
    time.sleep(1.6)
    g.hold()
    assert g.draws("press = send")
    assert g.drawn == [MIC, "press = send"]
    time.sleep(0.05)
    g.save("talk")
    g.send(1, info("Hi"))  # does not cut the wearer short
    time.sleep(0.3)
    assert g.drawn[-1] == "press = send"
    g.press()
    assert g.says("said 0")
    assert g.draws("Hi")
    assert g.rests(8)
    assert g.said[:4] == ["bar 85", "talk 0", "got 1 85", "said 0"]


def test_hold_in_the_dark_starts_a_message(glasses):
    """As on the glasses: the hold wakes them, and is reported when the button is released."""
    g = glasses(press_after=0.6, TALK_S=0.5)
    g.press("long")
    assert g.says("talk 0")
    assert g.says("said 0"), "also when the time is up"
    assert g.rests()


@pytest.mark.parametrize("end, words", [("single", "said 7"), ("double", "hush 7")])
def test_hold_on_a_card_replies_to_it(glasses, end, words):
    g = glasses(CARD_S=5, TALK_S=5)
    g.show(7, info("Build failed"))
    g.hold()
    assert g.says("talk 7")
    g.press(end)
    assert g.says(words)
    if end == "double":
        assert g.draws("Build failed"), "back to the card"
        for _ in range(2):  # to the bar, and out
            assert not g.dark
            g.press("double")
            time.sleep(0.2)
        assert g.rests(timeout=1)
    assert g.rests()
    assert g.drawn.count("Build failed") == (2 if end == "double" else 1)


def test_hold_on_a_page_and_back_to_it(glasses):
    g = glasses(ASK_S=5, TALK_S=5)
    g.show(3, page("- Buy rope", "1/2"))
    for _ in range(2):
        g.hold()
        assert g.draws("press = send")
        time.sleep(0.1)
        g.press("double")
        assert g.draws("1/2")
    g.press()
    assert g.says("glance"), "and on from there"
    assert g.said == ["awake", "got 3 85", "talk 3", "hush 3", "talk 3", "hush 3", "glance"]


def test_dropped_on_the_bar_is_the_bar_again(glasses):
    g = glasses(TALK_S=5, BAR_S=5, CARD_S=5)
    g.press()
    assert g.says("bar 85")
    time.sleep(1.6)
    g.hold()
    assert g.says("talk 0")
    g.press("double")
    assert g.only_bar()
    g.press("double")
    assert g.rests(timeout=1)
    assert g.said == ["bar 85", "talk 0", "hush 0"]


def test_after_sending_the_bar_waits_a_moment_for_a_quick_answer(glasses):
    g = glasses(CARD_S=5, ASK_S=5, TALK_S=5, GLANCE_S=2)
    g.show(7, info("Build failed"))
    g.hold()
    assert g.says("talk 7")
    g.press()
    assert g.says("said 7")
    assert g.bar_is("21:41", f"{FULL}85")
    g.send(8, note("Agents are off"))
    assert g.draws("Agents are off")
    g.hold()
    assert g.says("talk 8")
    start = time.monotonic()
    g.press()
    assert g.rests()
    assert 1.5 < time.monotonic() - start < 3.5, "dark when none comes"
    assert g.drawn[-2:] == [MIC, "press = send"], "and not the last card"


def test_hold_does_nothing_when_talking_is_switched_off(glasses):
    g = glasses(CARD_S=5, BAR_S=5)
    g.press()
    assert g.says("bar 85")
    g.send_info_bar(talk=False)
    time.sleep(1.6)
    g.hold()
    time.sleep(0.2)
    assert g.only_bar()
    g.press("double")
    assert g.rests(timeout=1)
    g.emu.clear_bluetooth_sent()
    g.show(1, info("Hi"), talk=False)
    g.hold()
    assert g.only_bar()
    assert not any(words.startswith("talk") for words in g.said)


# How long after waking the glasses report the press that woke them. None is
# the emulator, which loses it. A long press takes 1 to 2 seconds.
@pytest.mark.parametrize(
    "kind, press_after",
    [("single", None), ("single", 0), ("single", 0.6), ("double", 0.6), ("long", 1.8)],
)
def test_the_press_that_wakes_is_one_look_and_no_answer(glasses, kind, press_after):
    g = glasses(press_after=press_after, HOLD_S=1, ASK_S=3)
    g.press(kind)
    assert g.says("bar 85")
    time.sleep(0.1)
    g.send(1, ask("Ship it?", "yes", "no"))
    assert g.draws("> yes")
    time.sleep(2)
    assert g.drawn == ["Ship it?", "> yes", "  no "]
    assert g.said == ["bar 85", "got 1 85"]
    g.press()  # and the next press counts
    assert g.draws("> no")
    time.sleep(1)
    g.press("long")
    assert g.says("answer 1 1")
    assert g.rests()


def test_presses_while_waiting_for_the_reply_are_not_more_glances(glasses):
    g = glasses(press_after=0.1)
    g.press()
    assert g.says("bar 85")
    time.sleep(0.3)
    g.press()
    assert g.says("glance")
    time.sleep(0.3)
    g.press()
    assert g.rests()
    time.sleep(0.3)
    assert g.said.count("glance") == 1


def test_press_reported_while_awake_and_dark_lights_the_bar(glasses):
    """Pressing the button shakes the glasses, so motion may wake them first."""
    g = glasses(press_after=0)
    g.emu.inject_imu_tap()
    g.press()
    assert g.says("bar 85")


# iPhone notifications ----------------------------------------------------------


def test_iphone_notifications_when_on(glasses):
    g = glasses(CHECK_S=1)
    g.emu.set_ancs_available(True)
    g.emu.inject_ancs_notification("Deploy bot", "Caf\u00e9 42 passed")
    assert g.lit()
    assert g.draws("passed")
    time.sleep(0.05)
    assert g.drawn == ["Deploy bot Caf? 42", "passed"]
    g.save("notification")
    assert g.rests()


def test_iphone_notifications_are_off_by_default(glasses):
    g = glasses()
    g.emu.set_ancs_available(True)
    g.emu.inject_ancs_notification("Deploy bot", "Build 42 passed")
    g.emu.inject_imu_tap()
    time.sleep(0.5)
    assert g.dark and g.asleep and g.drawn == []
    assert g.emu._ancs._callbacks["notification"] is None, "not even subscribed"
