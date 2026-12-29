"""Runs every check in the project at the same time: python check.py"""
import os
import signal
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).parent
LIMIT_S = 300  # the slowest check takes about a minute on GitHub
PYTEST = [sys.executable, "-m", "pytest", "-q"]
CHECKS = {
    # These mostly wait, so many can run at once without much load
    "network faults": (".", [*PYTEST, "-n", "6", "tests/test_faults.py"]),
    "glasses": (".", [*PYTEST, "-n", "6", "tests/test_device.py"]),
    "bridge, battery, full loop, spec": (".", [*PYTEST, "-n", "6", "tests", "--ignore=tests/test_faults.py", "--ignore=tests/test_device.py"]),
    "server tests": ("server", "npm test"),
    "server types": ("server", "npm run typecheck"),
    "agent tool tests": ("mcp", "npm test"),
    "agent tool types": ("mcp", "npm run typecheck"),
    "agent behaviour tests": ("agents", "npm test"),
    "agent behaviour types": ("agents", "npm run typecheck"),
    "web tests": ("web", "npm test"),
    "web types and build": ("web", "npm run build"),
}


def stop(process):
    """End a check and everything it started."""
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True)
    else:
        os.killpg(process.pid, signal.SIGTERM)  # not SIGABRT: macOS shows a crash popup for every process it ends
        time.sleep(2)
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass  # all gone already
    process.wait()


def run(name, folder, command, limit=LIMIT_S):
    """Returns whether the check passed, and what it printed."""
    start = time.monotonic()
    # A file, because a pipe stays open for as long as anything the check started is alive
    with tempfile.TemporaryFile() as output:
        process = subprocess.Popen(command, cwd=ROOT / folder, shell=isinstance(command, str), stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            passed, note = process.wait(limit) == 0, ""
        except subprocess.TimeoutExpired:
            stop(process)
            passed, note = False, f"\nStopped: not done after {limit} s."
        output.seek(0)
        text = output.read().decode("utf-8", "replace") + note
    print(f"{'ok  ' if passed else 'FAIL'} {name} ({time.monotonic() - start:.0f} s)", flush=True)
    return passed, text


def main():
    sys.stdout.reconfigure(errors="replace")  # a Windows console can't print every character of a report
    with ThreadPoolExecutor() as pool:
        results = list(pool.map(lambda name: (name, *run(name, *CHECKS[name])), CHECKS))
    failed = [(name, text) for name, passed, text in results if not passed]
    for name, text in failed:
        print(f"\n--- {name} ---\n{text[-12000:]}")
    sys.exit(bool(failed))


if __name__ == "__main__":
    main()
