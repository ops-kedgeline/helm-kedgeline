"""Runs every check in the project at the same time: python check.py"""
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.stdout.reconfigure(errors="replace")  # a Windows console can't print every character of a report
ROOT = Path(__file__).parent
PYTEST = [sys.executable, "-m", "pytest", "-q"]
CHECKS = {
    # These mostly wait, so many can run at once without much load
    "network faults": (".", [*PYTEST, "-n", "6", "tests/test_faults.py"]),
    "glasses, bridge, battery, full loop, spec": (".", [*PYTEST, "-n", "6", "tests", "--ignore=tests/test_faults.py"]),
    "server tests": ("server", "npm test"),
    "server types": ("server", "npm run typecheck"),
    "agent tool tests": ("mcp", "npm test"),
    "agent tool types": ("mcp", "npm run typecheck"),
    "agent behaviour tests": ("agents", "npm test"),
    "agent behaviour types": ("agents", "npm run typecheck"),
    "web tests": ("web", "npm test"),
    "web types and build": ("web", "npm run build"),
}


def run(item):
    name, (folder, command) = item
    start = time.monotonic()
    done = subprocess.run(command, cwd=ROOT / folder, shell=isinstance(command, str), capture_output=True,
                          text=True, encoding="utf-8", errors="replace")
    print(f"{'ok  ' if done.returncode == 0 else 'FAIL'} {name} ({time.monotonic() - start:.0f} s)", flush=True)
    return name, done


with ThreadPoolExecutor() as pool:
    failed = [(name, done) for name, done in pool.map(run, CHECKS.items()) if done.returncode]
for name, done in failed:
    print(f"\n--- {name} ---\n{(done.stdout + done.stderr)[-4000:]}")
sys.exit(bool(failed))
