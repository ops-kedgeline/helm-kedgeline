"""check.py itself: a check that hangs must end, and say where it hung."""
import sys
import time

from check import run


def test_a_check_passes_or_fails_with_its_output():
    assert run("good", ".", [sys.executable, "-c", "print('fine')"]) == (True, "fine\n")
    passed, text = run("bad", ".", [sys.executable, "-c", "import sys; sys.exit('broken')"])
    assert not passed and "broken" in text


def test_a_check_that_hangs_is_stopped_with_everything_it_started():
    child = "import time; time.sleep(60)"
    hangs = f"import subprocess, sys; print('begun', flush=True); subprocess.run([sys.executable, '-c', {child!r}])"
    start = time.monotonic()
    passed, text = run("stuck", ".", [sys.executable, "-c", hangs], limit=2)
    assert time.monotonic() - start < 20
    assert not passed and "begun" in text and "not done after 2 s" in text


def test_a_test_that_hangs_shows_where(tmp_path):
    (tmp_path / "test_stuck.py").write_text("import time\ndef test_waits_for_ever():\n    time.sleep(60)\n")
    options = ["-n", "1", "-o", "faulthandler_timeout=1", "-o", "faulthandler_exit_on_timeout=true"]
    passed, text = run("stuck test", ".", [sys.executable, "-m", "pytest", "-q", *options, "--rootdir", str(tmp_path), str(tmp_path)], limit=30)
    assert not passed and "test_waits_for_ever" in text and "not done" not in text
