# Battery rules

Using the least charge is the first design rule for this project. Halo has a 300 mAh battery. Checked on 2026-12-23 against firmware 0.8.36 source; **nothing here has been measured on real glasses.**

## The rules

1. **Dark by default.** The display is off unless a card is showing. Turning it off should save more than drawing less, because the panel and its driver stay powered even when the picture is black.
2. **Everything times out.** Cards after 4 seconds, questions after 8 seconds without a press. Pressing the button darkens a card at once.
3. **Few pixels, one colour.** Text on black, green only, regular weight, 4 lines at most. The display is an OLED, so black pixels emit nothing, and green lights one colour channel where white lights three.
4. **A light budget.** A card may use at most 2% of the light of an all-white screen. The tests check this with realistic and very full text. Extreme text, such as four lines of `@`, can reach about 2.5%, and the card studio warns about it.
5. **Sleep, don't poll.** The script rests in `frame.standby()`, not in a loop of short sleeps.
6. **Not sending is cheapest.** The server's gate decides what deserves a card, merges duplicates and drops the rest. The glasses never filter.
7. **Think elsewhere.** The glasses draw text and report button presses. Everything else runs on the server.
8. **Sensors only on request.** The camera and mic are on for one photo or one question, then off.

## Why green

Green looks brightest for the same signal. By the standard screen formula, green carries 72% of white's brightness, red 21% and blue 7%. So green can run the dimmest and still be read, and it lights one colour channel where white lights three. Blue is also the hardest colour to read small text in.

This is a default, not a measurement. Brilliant doesn't publish what each colour costs on Halo's display, and green text may be hard to read against grass and trees. Dim red is kinder to night vision.

## Where we are

| Card | Light used | Pixels lit |
|---|---|---|
| First version: white, bold blue title | 3.36% | 3.72% |
| Now: a similar notification | 0.80% | 2.41% |
| Now: the fullest possible card | 1.94% | 5.81% |

"Light" is the average of the red, green and blue values in the emulator's picture. It is a way to compare designs, not a power reading.

**A whole day**, simulated from 07:00 to 23:00: 161 cards and questions arrive and the button is pressed 21 times for news.

| Counted | Today | If every card lit the glasses |
|---|---|---|
| Screen on | 2 min 40 s | 11 min 29 s |
| Script awake | 2 min 55 s | 11 min 44 s |
| Wake-ups, without motion | 42 | 174 |

`tests/test_battery_day.py` fails when a total goes over its limit. The day is made up, and these are counts, not milliamps.

## What the firmware does

| Fact | What it means for us |
|---|---|
| `standby` and `light_sleep` both keep Bluetooth up and wait the same way in the source. `light_sleep` also restarts the script on waking. | Use `standby`. We see no sign that `light_sleep` saves more. |
| `frame.sleep()` with no number turns Bluetooth off, and only the button wakes it. | Only for "off for the night". |
| Bluetooth data, the button, motion and the mic wake Halo. **iPhone notifications do not.** | Reading them is off by default (`CHECK_S = 0`). Turned on, Halo wakes every `CHECK_S` seconds to look. |
| Any motion wakes it from standby. | The script goes straight back to standby. How often this happens when worn is unknown, and it may be a real cost. |
| Brightness defaults to 50% and is stored in flash. | We use 25% and write it only when it differs. |
| Bluetooth check-ins can be spaced out, but the phone decides. | We ask for 120 ms while idle. |

## What this means for the features

- **Good fit:** agent inbox, webhook cards, situation report on a button press, one-photo questions, hold that thought.
- **Short sessions only:** live captions, translation, teleprompter, step-by-step coach.
- **Poor fit:** always-on gauges, live workout stats, always listening.

## To measure when the glasses arrive

Log `frame.battery_voltage()` and `frame.battery_level()` for an hour in each state:

1. Standby, on a desk and then worn (this shows the cost of motion waking it).
2. Standby with `CHECK_S` at 15, 60 and 0 (never).
3. Display on: black, a green card, a white card, at 25% and 50% brightness.
4. One card every 5 minutes.
5. The same card in green, red and blue, each at the brightness where it looks equally bright. Compare the drain, and how well each reads indoors, in the sun and against greenery.

Then tune the numbers at the top of `device/main.lua`.

## Sources

[Sleep modes](halo-reference/firmware/PM_SLEEP.md), [hardware](halo-reference/official/hardware.md), and the firmware source files `pm_manager.c`, `lua_ancs.c`, `lua_imu.c` and `lua_display.c` at [commit 427ceaa](https://github.com/brilliantlabsAR/halo-firmware/tree/427ceaa/modules/halo/src).
