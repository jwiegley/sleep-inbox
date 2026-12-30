"""The command line: `serve` runs the gateway; `counts` prints one host's counts and changes nothing."""
import argparse
import json
import logging
import sys
from pathlib import Path

from aiohttp import web

from sleep_inbox import __version__
from sleep_inbox.app import build_app
from sleep_inbox.config import ConfigError, load_config
from sleep_inbox.sleep import SleepError, SleepStore
from sleep_inbox.static import BundleError


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="sleep-inbox", description="A web inbox for Sleep's provisional memory.")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)
    for name, text in (("serve", "run the gateway on its loopback port"),
                       ("counts", "print this host's counts as JSON; reads only")):
        command = sub.add_parser(name, help=text)
        command.add_argument("--config", type=Path, required=True, help="the gateway's TOML file")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    log = logging.getLogger("sleep_inbox")
    try:
        cfg = load_config(args.config)
        if args.command == "counts":
            store = SleepStore(cfg.sleepkit, cfg.sleep_home)
            print(json.dumps(store.counts(), sort_keys=True))
            return 0
        app = build_app(cfg)
    except (ConfigError, SleepError, BundleError) as error:
        print("sleep-inbox: " + str(error), file=sys.stderr)
        return 2
    log.info("serving %s on %s:%d, %d peer(s)", cfg.host, cfg.bind, cfg.port, len(cfg.peers))
    # No access log: a request's path names a host, and its body ids.
    web.run_app(app, host=cfg.bind, port=cfg.port, access_log=None, print=None, handle_signals=True)
    log.info("stopped")
    return 0
