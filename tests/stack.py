"""The real server and the real bridge with the glasses in the emulator, for tests."""
import json
import os
import socket
import subprocess
import threading
import time
import urllib.request

from conftest import ROOT, wait_for, written

from bridge.api import Api
from bridge.link import EmulatorLink
from bridge.relay import Relay


def call(url, body=None, token="dev-api", method=None):
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(urllib.request.Request(url, data, headers, method=method), timeout=60) as reply:
        text = reply.read().decode()
    for line in text.splitlines():  # the agent tools answer as an event stream
        if line.startswith("data: ") and '"result"' in line:
            return json.loads(line[6:])
    return json.loads(text)


def switch_on(server, feature):
    assert call(f"{server}/v1/features", {"feature": feature, "on": True}, method="PUT")[feature]


def tool(server, name, **arguments):
    """An agent uses one of the tools at /mcp."""
    params = {"name": name, "arguments": arguments}
    reply = call(f"{server}/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params})
    assert not reply["result"].get("isError"), reply
    return reply["result"]["structuredContent"]


class Server:
    """server/ with its own empty database, which survives kill() and start()."""

    def __init__(self, folder):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self._folder = folder
        self._env = os.environ | {"HELM_DEV": "1", "PORT": str(self.port), "HELM_DATA_DIR": str(folder / "db")}
        self._env.pop("BACKUP_URL", None)
        self._env.pop("DEEPSEEK_API_KEY", None)  # a test never spends tokens
        self._env.pop("ICLOUD_ACCOUNT", None)  # or reads a real calendar
        self._env.pop("ICLOUD_PASSWORD", None)

    def start(self):
        with open(self._folder / "server.log", "a") as log:
            self._process = subprocess.Popen(["node", "src/index.ts"], cwd=ROOT / "server", env=self._env, stdout=log, stderr=log)
        assert wait_for(self._up, 30)

    def _up(self):
        assert self._process.poll() is None, (self._folder / "server.log").read_text()
        try:
            return call(f"{self.url}/healthz")["ok"]
        except OSError:
            return False

    def kill(self):
        """At once, without a chance to finish anything."""
        self._process.kill()
        self._process.wait(10)

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *_):
        self.kill()


class Bridge:
    """The bridge and the glasses, connected to the server at `url`."""

    def __init__(self, url, link=None):
        self._link = link or EmulatorLink()
        self._relay = Relay(Api(url, "dev-device"), self._link)
        self._thread = threading.Thread(target=self._relay.run, daemon=True)
        self.emulator = self._link.emulator
        self.hear = self._relay.hear

    def __enter__(self):
        self._thread.start()
        assert wait_for(self.emulator.is_running)
        time.sleep(0.5)
        return self

    def __exit__(self, *_):
        self._relay.stop()
        self._thread.join(5)
        error = self.emulator.get_error()
        self._link.close()
        assert error is None


class Wearer:
    """Answers every question with a long press and writes down what was lit:
    `lines` that are on the screen, and `saw` once they are gone. Must be there before the glasses start."""

    def __init__(self, emulator, answers=True):
        self.saw = []
        display = emulator._display
        bitmap, power_save, rect = display.bitmap, display.power_save, display.rect
        self.lines = []

        def note(x, y, width, form, offset, data):
            line, in_bar = written(data, width)
            if not in_bar:
                self.lines.append(line)
                if answers and line.startswith("> "):  # a hold on anything else would begin a message
                    threading.Timer(1.5, emulator.inject_button_long).start()  # held for a second after it lit
            return bitmap(x, y, width, form, offset, data)

        def gone():
            if self.lines:
                self.saw.append(" ".join(" ".join(self.lines).split()))
                self.lines = []

        def switch(*args):
            if args and args[0] is True:
                gone()
            return power_save(*args)

        def wipe(x, y, *rest):
            if y == 42:  # all below the bar
                gone()
            return rect(x, y, *rest)

        display.bitmap, display.power_save, display.rect = note, switch, wipe
