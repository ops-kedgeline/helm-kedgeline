"""device/main.lua: what it shows, what it answers, and that it is dark and
asleep whenever there is nothing to show."""
import json
import time

import pytest
from conftest import ROOT, ask, info, main_lua, wait_for

FIXTURES = json.loads((ROOT / "shared" / "fixtures" / "wrap.json").read_text(encoding="utf-8"))
W = "W" * 13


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
    assert main_lua() == main_lua(CARD_S=4, ASK_S=8, GLANCE_S=3, CHECK_S=0, HOLD_S=1)
    for seq, card, seconds in (1, info("Hi"), 4), (2, ask("Ship it?", "yes", "no"), 8):
        g.show(seq, card)
        start = time.monotonic()
        assert g.rests(timeout=seconds + 3)
        assert seconds - 0.5 < time.monotonic() - start < seconds + 2


@pytest.mark.parametrize(
    "name, card",
    [
        ("card", info("Meeting moved to 3pm, room 4")),
        ("card_fullest", info(f"{W} " * 6)),
        ("digest", info("3 new\ndeploy ok\nPR 12 merged\nrain at 4pm")),
        ("ask", ask("Build 42 passed. Ship it?", "yes", "no")),
        ("ask_fullest", ask(f"{W} {W} {W}", "W" * 11, "no")),
    ],
)
def test_light_budget(glasses, name, card):
    g = glasses()
    g.show(1, card)
    g.save(name)


def test_light_budget_of_an_option_and_the_confirm_screen(glasses):
    g = glasses()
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


def test_text_wraps_like_the_contract(glasses):
    g = glasses(CARD_S=0.1, ASK_S=0.1)
    seq = 0
    for case in FIXTURES:
        for want, card in (
            (case["card"], info(case["ascii"])),
            (case["ask"] + ["> ok"], ask(case["ascii"] or " ", "ok")),
        ):
            seq += 1
            g.drawn.clear()
            g.emu.clear_bluetooth_sent()
            g.send(seq, card)  # wakes
            assert g.says("awake")
            g.send(seq, card)
            assert g.says(f"got {seq} 85")
            assert g.rests()
            assert g.drawn == want, case["input"]


# Cards -----------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["single", "double", "long"])
def test_any_press_darkens_a_card(glasses, kind):
    g = glasses(CARD_S=5)
    g.show(1, info("Hi"))
    time.sleep(0.4)
    g.press(kind)
    assert g.rests(timeout=2)
    assert g.said == ["awake", "got 1 85"], "looking never acts"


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
    for packet in b"\x0a", b"\x0a\x00\x05\x01Hi", b"\x0a\x00\x00", b"\x0b\x00\x01\x01", b"\x0b\x00\x04\x01\x00Hi", b"\x99\x00\x01\x01":
        g.emu.inject_bluetooth_data(packet)
        assert g.rests()
    assert not any(words.startswith("got") for words in g.said)
    g.send(1, info("Hi"))
    assert g.says("got 1 85")


# Asks ------------------------------------------------------------------------


@pytest.mark.parametrize("options", [("yes", "no"), ("a", "b", "c")])
def test_single_switches_and_long_answers(glasses, options):
    g = glasses()
    for chosen in range(len(options) + 1):  # one too many: back to the first
        g.show(chosen + 1, ask("Which?", *options))
        for i in range(chosen):
            g.press()
            assert g.draws(f"> {options[(i + 1) % len(options)]}")
        g.hold()
        assert g.says(f"answer {chosen + 1} {chosen % len(options)}")
        assert g.rests()
        assert len(g.said) == 3  # awake, got, answer


def test_double_is_later(glasses):
    g = glasses()
    g.show(1, ask("Ship it?", "yes", "no"))
    g.press("double")
    assert g.says("later 1")
    assert g.rests()


def test_each_press_restarts_the_time_then_timeout(glasses):
    g = glasses()
    g.show(1, ask("Ship it?", "yes", "no"))
    for option in "no", "yes", "no":  # 3 s in total, twice ASK_S
        time.sleep(1)
        g.press()
        assert g.draws(f"> {option}", timeout=1)
    assert not g.dark
    assert g.says("timeout 1")
    assert g.rests()
    assert len(g.said) == 3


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


@pytest.mark.parametrize("cancel", ["single", "double", None])
def test_confirm_cancelled(glasses, cancel):
    g = glasses()
    g.show(1, ask("Delete it?", "yes", "no", confirm=True))
    g.hold()
    assert g.draws("hold = yes")
    if cancel:
        g.press(cancel)
    assert g.says("later 1")
    assert g.rests()
    assert len(g.said) == 3


def test_a_new_message_replaces_an_ask(glasses):
    g = glasses(ASK_S=8)
    g.show(1, ask("Ship it?", "yes", "no"))
    g.send(2, info("Hi"))
    assert g.says("timeout 1")
    assert g.draws("Hi")
    assert not g.dark


# Glance ----------------------------------------------------------------------


def test_glance_without_a_reply_shows_the_last_info_card(glasses):
    g = glasses()
    g.press()
    assert g.says("glance")
    assert g.rests()
    assert g.drawn == [], "nothing to show yet"
    g.show(1, info("Hi"))
    g.show(2, ask("Ship it?", "yes", "no"))
    assert g.rests()
    g.emu.clear_bluetooth_sent()
    g.drawn.clear()
    g.press()
    assert g.says("glance")
    assert g.dark
    assert g.lit()
    assert g.draws("Hi")
    assert g.rests()
    assert g.said == ["glance"]


def test_glance_with_no_phone_shows_the_last_card_at_once(glasses):
    g = glasses(GLANCE_S=5)
    g.show(1, info("Hi"))
    assert g.rests()
    g.emu.set_bluetooth_connected(False)
    g.press()
    assert g.lit(timeout=1)


# How long after waking the glasses report the press that woke them. None is
# the emulator, which loses it. A long press takes 1 to 2 seconds.
@pytest.mark.parametrize(
    "kind, press_after",
    [("single", None), ("single", 0), ("single", 0.6), ("double", 0.6), ("long", 1.8)],
)
def test_the_press_that_wakes_is_one_glance_and_no_answer(glasses, kind, press_after):
    g = glasses(press_after=press_after, HOLD_S=1, ASK_S=3)
    g.press(kind)
    assert g.says("glance")
    time.sleep(0.1)
    g.send(1, ask("Ship it?", "yes", "no"))
    assert g.lit()
    time.sleep(2)
    assert g.drawn == ["Ship it?", "> yes"]
    assert g.said == ["glance", "got 1 85"]
    g.press()  # and the next press counts
    assert g.draws("> no")
    time.sleep(1)
    g.press("long")
    assert g.says("answer 1 1")
    assert g.rests()


def test_presses_while_waiting_for_the_reply_are_not_more_glances(glasses):
    g = glasses(press_after=0.1)
    g.press()
    assert g.says("glance")
    time.sleep(0.3)
    g.press()
    assert g.rests()
    time.sleep(0.3)
    assert g.said == ["glance"]


def test_press_reported_while_awake_and_dark_is_a_glance(glasses):
    """Pressing the button shakes the glasses, so motion may wake them first."""
    g = glasses(press_after=0)
    g.emu.inject_imu_tap()
    g.press()
    assert g.says("glance")


# iPhone notifications ----------------------------------------------------------


def test_iphone_notifications_when_on(glasses):
    g = glasses(CHECK_S=1)
    g.emu.set_ancs_available(True)
    g.emu.inject_ancs_notification("Deploy bot", "Caf\u00e9 42 passed")
    assert g.lit()
    assert g.draws("passed")
    time.sleep(0.05)
    assert g.drawn == ["Deploy bot", "Caf? 42", "passed"]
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
