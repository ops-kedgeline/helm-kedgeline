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
WATCHES = json.loads((ROOT / "shared/fixtures/watch.json").read_text(encoding="utf-8"))
CASES = [
    {"name": "card-1-line", "text": "Hi"},
    {"name": "card-3-lines", "text": "Meeting moved to 3pm, room 4"},
    {"name": "card-cut", "text": "WWWWWWWWWWWWW " * 6},
    {"name": "card-newlines", "text": "3 new\ndeploy ok\nPR 12 merged\nrain at 4pm"},
    {"name": "card-long-word", "text": "Supercalifragilisticexpialidocious ok"},
    {"name": "card-ascii-1", "text": ASCII[:50]},
    {"name": "card-ascii-2", "text": ASCII[50:]},
    {"name": "ask-1-line", "text": "Ship it?", "options": ["Yes", "No"]},
    {"name": "ask-3-lines", "text": "Build 42 passed. Ship it?", "options": ["Ship it", "Wait"]},
    {"name": "ask-second-option", "text": "Delete the old backups?", "options": ["Delete", "Keep", "Ask later"], "press": "single"},
    {"name": "ask-confirm", "text": "Delete the old backups?", "options": ["Delete", "Keep"], "press": "long"},
    {"name": "watch-full", "watch": 0},
    {"name": "watch-time-only", "watch": 6},
    {"name": "watch-no-time", "watch": 8},
]


WATCH_FLAGS = {"time": 1, "date": 2, "battery": 4, "waiting": 8, "hours24": 16}


def wait_for(check, timeout=5.0):
    end = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < end, "the emulator did not get there in time"
        time.sleep(0.02)


def packet(case):
    if "watch" in case:
        watch = WATCHES[case["watch"]]["watch"]
        flags = sum(bit for name, bit in WATCH_FLAGS.items() if watch["show"][name])
        numbers = " ".join(str(watch[name]) for name in ("utc", "offset_min", "questions", "cards"))
        body = bytes([flags]) + numbers.encode()
        return b"\x0c" + len(body).to_bytes(2, "big") + body
    if "options" in case:
        flags = b"\x01" if case.get("press") == "long" else b"\x00"
        code, body = b"\x0b", b"\x01" + flags + "\x1f".join([case["text"], *case["options"]]).encode()
    else:
        code, body = b"\x0a", b"\x01" + case["text"].encode()
    return code + len(body).to_bytes(2, "big") + body


for case in CASES:
    with tempfile.TemporaryDirectory() as folder:
        (Path(folder) / "main.lua").write_text((ROOT / "device/main.lua").read_text(encoding="utf-8"), encoding="utf-8")
        printed = []
        emu = HaloEmulator(sandbox_dir=folder, print_handler=printed.append)
        emu.start("main.lua")
        try:
            wait_for(lambda: "ready" in printed)
            time.sleep(0.2)
            if "watch" in case:
                emu.set_battery_level(WATCHES[case["watch"]]["watch"]["battery"])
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
