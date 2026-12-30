"""The gateway's configuration: one TOML file, named on the command line, with no secret in it (the design, 8).

A file that names an unknown key, a bind address that is not loopback, or a peer that is not an HTTPS origin stops the
start with `ConfigError`, whose text names the key and never a value.
"""
import ipaddress
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

DEFAULT_PORT = 7450
DEFAULT_KEEP_WEEKS = 8.0
# A host's name in the page and in a path: one DNS label, lower case.
HOST_NAME = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")
# A `Host` value: a name or an address, and a port.
_HOST_VALUE = re.compile(r"[A-Za-z0-9.\-\[\]:]{1,255}")
_KEYS = frozenset({"host", "bind", "port", "sleepkit", "web_root", "hosts", "origins", "sleep_home", "ca_file",
                   "keep_weeks", "peers"})


class ConfigError(Exception):
    """The configuration cannot be used. The text names what is wrong and holds no value of the file."""


@dataclass(frozen=True)
class Config:
    host: str
    sleepkit: Path
    bind: str = "127.0.0.1"
    port: int = DEFAULT_PORT
    web_root: Path | None = None
    hosts: tuple[str, ...] = ()
    origins: tuple[str, ...] = ()
    sleep_home: Path | None = None
    ca_file: Path | None = None
    keep_weeks: float = DEFAULT_KEEP_WEEKS
    peers: dict[str, str] = field(default_factory=dict)


def origin_of(value: str) -> str:
    """`value` as an origin, scheme and authority and nothing after them, or ConfigError.

    Plain HTTP is taken for a loopback address alone, which is what a test's peer and a page opened on the host
    itself have; anywhere else a record would cross the network in the clear."""
    parts = urlsplit(value)
    if parts.scheme not in ("https", "http") or not parts.hostname or parts.username or parts.password:
        raise ConfigError("an origin must be https://name[:port]")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ConfigError("an origin has no path, query or fragment")
    if parts.scheme == "http" and not _is_loopback(parts.hostname):
        raise ConfigError("a plain http origin must be a loopback address")
    return f"{parts.scheme}://{parts.netloc}"


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _path(raw: dict, key: str) -> Path | None:
    value = raw.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.startswith(("/", "~")):
        raise ConfigError(f"{key} must be an absolute path")
    return Path(value).expanduser()


def _strings(raw: dict, key: str) -> tuple[str, ...]:
    value = raw.get(key, [])
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ConfigError(f"{key} must be a list of strings")
    return tuple(value)


def parse_config(raw: dict) -> Config:
    unknown = sorted(set(raw) - _KEYS)
    if unknown:
        raise ConfigError("unknown key: " + ", ".join(unknown))
    host = raw.get("host")
    if not isinstance(host, str) or not HOST_NAME.fullmatch(host):
        raise ConfigError("host must be one lower-case DNS label")
    sleepkit = _path(raw, "sleepkit")
    if sleepkit is None:
        raise ConfigError("sleepkit is required: the directory that holds sleepkit/")
    bind = raw.get("bind", "127.0.0.1")
    if not isinstance(bind, str) or not _is_loopback(bind) or bind == "localhost":
        raise ConfigError("bind must be a loopback address")
    port = raw.get("port", DEFAULT_PORT)
    if not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535:
        raise ConfigError("port must be 1 to 65535")
    hosts = _strings(raw, "hosts") or (f"{bind}:{port}",)
    if not all(_HOST_VALUE.fullmatch(item) for item in hosts):
        raise ConfigError("hosts must be Host header values")
    # A page opened on the host itself, at the gateway's own address, is an origin too.
    origins = tuple(dict.fromkeys([*(origin_of(item) for item in _strings(raw, "origins")),
                                   *(f"http://{item}" for item in hosts)]))
    weeks = raw.get("keep_weeks", DEFAULT_KEEP_WEEKS)
    if isinstance(weeks, bool) or not isinstance(weeks, (int, float)) or not 1 <= weeks <= 520:
        raise ConfigError("keep_weeks must be 1 to 520")
    peers_raw = raw.get("peers", {})
    if not isinstance(peers_raw, dict):
        raise ConfigError("peers must be a table of name = origin")
    peers = {}
    for name, value in peers_raw.items():
        if not HOST_NAME.fullmatch(name) or name == host:
            raise ConfigError("a peer's name must be one lower-case DNS label, and not this host's")
        if not isinstance(value, str):
            raise ConfigError("a peer's value must be its origin")
        peers[name] = origin_of(value)
    return Config(host=host, sleepkit=sleepkit, bind=bind, port=port, web_root=_path(raw, "web_root"),
                  hosts=tuple(hosts), origins=origins, sleep_home=_path(raw, "sleep_home"),
                  ca_file=_path(raw, "ca_file"), keep_weeks=float(weeks), peers=peers)


def load_config(path: Path) -> Config:
    try:
        with open(path, "rb") as handle:
            raw = tomllib.load(handle)
    except FileNotFoundError:
        raise ConfigError("no configuration file at the given path") from None
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        raise ConfigError("the configuration file cannot be read as TOML: " + type(error).__name__) from None
    return parse_config(raw)
