"""The connection to the glasses. The relay only knows the Link interface."""
import logging
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

from halo_emulator import HaloEmulator

MAIN_LUA = Path(__file__).parent.parent / "device" / "main.lua"
log = logging.getLogger("bridge")


class Link(Protocol):
    def start(self, on_message: Callable[[bytes], None]) -> None:
        """Connect. on_message gets every packet from the glasses, on any thread."""

    def send(self, packet: bytes) -> None:
        """Send one packet. It may get lost: the glasses answer the ones that arrive."""

    def close(self) -> None: ...


class EmulatorLink:
    """Brilliant's emulator running device/main.lua."""

    def __init__(self, script: Path = MAIN_LUA) -> None:
        self._script = script
        self._folder = tempfile.TemporaryDirectory(prefix="helm_bridge_")
        self.emulator = HaloEmulator(self._folder.name, print_handler=self._printed)

    def start(self, on_message: Callable[[bytes], None]) -> None:
        self.emulator._bluetooth.add_send_listener(on_message)
        self.emulator.load_file(self._script)
        self.emulator.start(self._script.name)

    def send(self, packet: bytes) -> None:
        self.emulator.inject_bluetooth_data(packet)

    def close(self) -> None:
        self.emulator.stop()
        self._folder.cleanup()

    def run_window(self, stop: threading.Event) -> None:
        """Show the display until the window is closed. Call it on the main thread."""
        # Private, but it is the emulator's own window with its own keys, and
        # requirements.txt pins the version.
        from halo_emulator.cli import _pygame_window

        _pygame_window(self.emulator, stop)

    @staticmethod
    def _printed(line: str) -> None:
        log.log(logging.ERROR if "error" in line else logging.DEBUG, "glasses: %s", line)


# ---------------------------------------------------------------------------
# REAL BLUETOOTH GOES HERE
#
# class BluetoothLink: the same three methods, on top of brilliant_ble. Not
# written yet, because it can't be tested without the glasses.
# ---------------------------------------------------------------------------
