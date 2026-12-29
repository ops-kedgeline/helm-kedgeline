"""Makes the reference pictures for renderer.test.ts: device/main.lua running in
the emulator. Run it again after changing how the glasses place text:

    .venv/Scripts/python.exe web/test/reference/make.py
"""
import json
import tempfile
import time
from pathlib import Path

from halo_emulator import HaloEmulator

HERE = Path(__file__).parent
ROOT = HERE.parents[2]

ASCII = "".join(map(chr, range(33, 127)))
BARS = json.loads((ROOT / "shared/fixtures/info-bar.json").read_text(encoding="utf-8"))
WRAPPED = {case["input"]: case["card"] for case in json.loads((ROOT / "shared/fixtures/wrap.json").read_text(encoding="utf-8"))}
QUESTIONS = json.loads((ROOT / "shared/fixtures/questions.json").read_text(encoding="utf-8"))
CASES = [
    {"name": "card-1-line", "lines": ["Hi"]},
    {"name": "card-2-lines", "lines": WRAPPED["Meeting moved to 3pm, room 4"]},
    {"name": "card-full", "lines": next(lines for text, lines in WRAPPED.items() if text.startswith("Storm"))},
    {"name": "card-widest", "lines": WRAPPED["W" * 300]},
    {"name": "card-cut", "lines": WRAPPED["WWWWWWWWWWWWW " * 12]},
    {"name": "card-newlines", "lines": ["3 new", "deploy ok", "PR 12 merged", "rain at 4pm"]},
    {"name": "card-long-word", "lines": ["Supercalifragilistic", "expialidocious ok"]},
    {"name": "card-ascii-1", "lines": [ASCII[:20], ASCII[20:40], ASCII[40:50]]},
    {"name": "card-ascii-2", "lines": [ASCII[50:70], ASCII[70:90], ASCII[90:]]},
    {"name": "page-full", "lines": ["- Ask the harbour ", "  master about our", "  berth           ", "- Buy rope for the", "  anchor and a new", "  lantern         ", "- Mend the sail   ", "- Count the flags ", "- Oil the wheel   ", "1/3"]},
    {"name": "ask-1-line", "lines": ["Ship it?"], "options": ["Yes", "No"]},
    {"name": "ask-full", "lines": next(lines for text, lines in WRAPPED.items() if text.startswith("Build 42 passed all")), "options": ["Ship it", "Wait", "Ask later"]},
    {"name": "ask-second-option", "lines": ["Delete the old", "backups?"], "options": ["Delete", "Keep", "Ask later"], "press": "single"},
    {"name": "ask-confirm", "lines": ["Delete the old", "backups?"], "options": ["Delete", "Keep"], "press": "long"},
    *({"name": f"ask-{q['name']}", "lines": q["pages"][-1].split("\n"), "options": q["options"], "rows": q["rows"]} for q in QUESTIONS if q["name"] != "short"),
    {"name": "bar-full", "bar": 0},
    {"name": "bar", "bar": 6},
    {"name": "bar-12h", "bar": 5},
]


INFO_BAR_FLAGS = {"time": 1, "battery": 4, "waiting": 8, "hours24": 16}


def wait_for(check, timeout=5.0):
    end = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < end, "the emulator did not get there in time"
        time.sleep(0.02)


def packet(case):
    if "bar" in case:
        info_bar = BARS[case["bar"]]["infoBar"]
        flags = sum(bit for name, bit in INFO_BAR_FLAGS.items() if info_bar["show"][name])
        numbers = " ".join(str(info_bar[name]) for name in ("utc", "offset_min", "questions", "cards"))
        body = bytes([flags]) + f"{numbers} 123000".encode()
        return b"\x0c" + len(body).to_bytes(2, "big") + body
    flags = 1 if case.get("press") == "long" else 0
    options = case.get("options", [])
    signs = [sign for count in case.get("rows", [1] * len(options)) for sign in "\x1f" + "\x1e" * (count - 1)]
    body = bytes([1, flags]) + ("\n".join(case["lines"]) + "".join(map("".join, zip(signs, options)))).encode()
    return b"\x0a" + len(body).to_bytes(2, "big") + body


for case in CASES:
    with tempfile.TemporaryDirectory() as folder:
        (Path(folder) / "main.lua").write_text((ROOT / "device/main.lua").read_text(encoding="utf-8"), encoding="utf-8")
        printed = []
        emu = HaloEmulator(sandbox_dir=folder, print_handler=printed.append)
        emu.start("main.lua")
        try:
            wait_for(lambda: "ready" in printed)
            time.sleep(0.2)
            if "bar" in case:
                emu.set_battery_level(BARS[case["bar"]]["infoBar"]["battery"])
                emu.inject_button_single()
                wait_for(lambda: not emu._display.power_save())
            emu.inject_bluetooth_data(packet(case))
            time.sleep(0.3)
            if emu._display.power_save():  # the first packet only woke it
                emu.inject_bluetooth_data(packet(case))
            wait_for(lambda: not emu._display.power_save())
            time.sleep(0.3)
            if "press" in case:
                time.sleep(1.2)  # a long press must begin after the screen is lit
                getattr(emu, f"inject_button_{case['press']}")()
                time.sleep(0.4)
            emu.get_framebuffer().convert("RGB").save(HERE / f"{case['name']}.png")
            assert emu.get_error() is None, emu.get_error()
        finally:
            emu.stop()
        print(case["name"])
(HERE / "cases.json").write_text(json.dumps(CASES, indent=2) + "\n", encoding="utf-8", newline="\n")
