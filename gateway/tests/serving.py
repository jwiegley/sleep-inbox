"""Gateways for a test: one in this process over a test's store, or several as child processes, each over a home
of its own, which is what a hub's test needs since one process holds one Sleep home."""
import asyncio
import contextlib
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import aiohttp
from aiohttp import web

import homes
from sleep_inbox.app import build_app
from sleep_inbox.config import Config

MARK = {"X-Sleep-Inbox": "1"}


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def config_of(store, port: int, **more) -> Config:
    base = dict(host="alpha", sleepkit=homes.SLEEPKIT, port=port, hosts=(f"127.0.0.1:{port}",),
                origins=(f"http://127.0.0.1:{port}", "https://alpha.example:8450"))
    base.update(more)
    return Config(**base)


@contextlib.asynccontextmanager
async def serving(store, **more):
    """The gateway over `store` on a free loopback port, and a client session whose base is its origin."""
    port = free_port()
    runner = web.AppRunner(build_app(config_of(store, port, **more), store), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", port).start()
    try:
        async with aiohttp.ClientSession(f"http://127.0.0.1:{port}", auto_decompress=True) as session:
            yield session
    finally:
        await runner.cleanup()


def run(coro):
    return asyncio.run(coro)


def write_config(path: Path, *, host: str, port: int, home: Path, peers: dict | None = None,
                 web_root: Path | None = None) -> Path:
    lines = [f'host = "{host}"', f"port = {port}", f'sleepkit = "{homes.SLEEPKIT}"', f'sleep_home = "{home}"',
             f'hosts = ["127.0.0.1:{port}"]', f'origins = ["https://{host}.example:8450"]']
    if web_root is not None:
        lines.append(f'web_root = "{web_root}"')
    lines.append("[peers]")
    lines += [f'{name} = "{origin}"' for name, origin in (peers or {}).items()]
    path.write_text("\n".join(lines) + "\n")
    return path


def call(port: int, method: str, path: str, body=None, headers: dict | None = None, timeout: float = 30):
    """One request to a child gateway: (status, parsed JSON or None)."""
    data = None if body is None else json.dumps(body).encode()
    send = dict(MARK if headers is None else headers)
    if data is not None:
        send.setdefault("Content-Type", "application/json")
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=send)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            status, raw = answer.status, answer.read()
    except urllib.error.HTTPError as error:
        with error:  # the answer's body is a file of its own, closed here and not by the collector
            status, raw = error.code, error.read()
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, None


@contextlib.contextmanager
def children(configs: dict[str, Path], ports: dict[str, int]):
    """`sleep-inbox serve` once per configuration, each ready before the body runs and stopped after it."""
    env = dict(os.environ, PYTHONPATH=str(homes.GATEWAY))
    procs = {name: subprocess.Popen([sys.executable, "-P", "-m", "sleep_inbox", "serve", "--config", str(path)],
                                    env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
             for name, path in configs.items()}
    try:
        deadline = time.monotonic() + 30
        for name in procs:
            while True:
                try:
                    if call(ports[name], "GET", "/healthz", timeout=1)[0] == 200:
                        break
                except OSError:
                    pass
                if procs[name].poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError(f"gateway {name} did not start")
                time.sleep(0.05)
        yield procs
    finally:
        for proc in procs.values():
            proc.terminate()
        for proc in procs.values():
            try:
                proc.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
