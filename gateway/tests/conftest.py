"""Fixtures the test modules share. No test reads or writes a Sleep home it did not make."""
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import homes  # noqa: E402


@pytest.fixture(autouse=True)
def no_real_home(tmp_path, monkeypatch):
    """Every test's HOME and SLEEP_HOME are its own directory, whatever it goes on to build."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("SLEEP_HOME", str(tmp_path / "unused-sleep-home"))
    monkeypatch.delenv("SLEEP_MEMORY_DIR", raising=False)
    (tmp_path / "home").mkdir()


@pytest.fixture
def sleepkit() -> Path:
    if not (homes.SLEEPKIT / "sleepkit" / "store.py").is_file():
        pytest.fail("SLEEP_INBOX_SLEEPKIT must name a Sleep tree: the directory that holds sleepkit/")
    return homes.SLEEPKIT


@pytest.fixture
def store(tmp_path, sleepkit):
    return homes.make_home(tmp_path / "sleep", 12, sleepkit=sleepkit)


@pytest.fixture
def env(tmp_path):
    """The environment of a child process that runs Sleep or the gateway over a test's home."""
    child = dict(os.environ)
    child["SLEEP_HOME"] = str(tmp_path / "sleep")
    child["PYTHONPATH"] = str(homes.GATEWAY)
    return child
