"""The configuration file (the design, 8)."""
import pytest

from sleep_inbox.cli import main
from sleep_inbox.config import ConfigError, load_config, parse_config

BASE = {"host": "alpha", "sleepkit": "/opt/sleep"}


def test_the_least_file_gets_loopback_and_the_default_port():
    cfg = parse_config(BASE)
    assert (cfg.bind, cfg.port, cfg.hosts, cfg.keep_weeks) == ("127.0.0.1", 7450, ("127.0.0.1:7450",), 8.0)
    assert cfg.origins == ("http://127.0.0.1:7450",) and cfg.peers == {} and cfg.web_root is None


def test_origins_and_peers_are_kept_as_origins():
    cfg = parse_config({**BASE, "origins": ["https://alpha.example:8450/"],
                        "peers": {"beta": "https://beta.example:8450", "local": "http://127.0.0.1:7461"}})
    assert cfg.origins == ("https://alpha.example:8450", "http://127.0.0.1:7450")
    assert cfg.peers == {"beta": "https://beta.example:8450", "local": "http://127.0.0.1:7461"}


@pytest.mark.parametrize("change", [
    {"bind": "0.0.0.0"}, {"bind": "192.0.2.7"}, {"bind": "localhost"}, {"bind": "::"},
    {"host": "Alpha"}, {"host": "a.b"}, {"host": ""}, {"sleepkit": "relative/path"}, {"sleepkit": None},
    {"port": 0}, {"port": "7450"}, {"port": True}, {"keep_weeks": 0}, {"keep_weeks": "8"},
    {"hosts": "127.0.0.1:7450"}, {"hosts": ["bad host"]},
    {"origins": ["http://alpha.example:8450"]}, {"origins": ["https://alpha.example/path"]},
    {"origins": ["https://user:pw@alpha.example"]}, {"origins": ["ftp://alpha.example"]},
    {"peers": {"beta": "http://beta.example:8450"}}, {"peers": {"alpha": "https://alpha.example"}},
    {"peers": {"Beta": "https://beta.example"}}, {"peers": {"beta": 7}}, {"peers": ["beta"]},
    {"token": "x"}, {"web_root": "dist"},
])
def test_a_file_that_would_be_unsafe_or_is_malformed_is_refused(change):
    raw = {**BASE, **change}
    if change.get("sleepkit", "") is None:
        del raw["sleepkit"]
    with pytest.raises(ConfigError):
        parse_config(raw)


def test_an_errors_text_holds_no_value_of_the_file():
    with pytest.raises(ConfigError) as error:
        parse_config({**BASE, "peers": {"beta": "http://private-name.example:8450"}})
    assert "private-name" not in str(error.value)


def test_a_missing_or_broken_file_stops_the_command(tmp_path, capsys):
    with pytest.raises(ConfigError):
        load_config(tmp_path / "none.toml")
    (tmp_path / "bad.toml").write_text("host = ")
    assert main(["serve", "--config", str(tmp_path / "bad.toml")]) == 2
    assert "cannot be read as TOML" in capsys.readouterr().err


def test_a_file_is_read_with_its_tilde_paths(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    path = tmp_path / "gateway.toml"
    path.write_text('host = "alpha"\nsleepkit = "/opt/sleep"\nweb_root = "~/web"\n[peers]\nbeta = "https://b.example"\n')
    cfg = load_config(path)
    assert cfg.web_root == tmp_path / "web" and cfg.peers == {"beta": "https://b.example"}
