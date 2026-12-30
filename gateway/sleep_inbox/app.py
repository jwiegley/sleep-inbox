"""The gateway's HTTP application (the design, 5 to 7).

Four calls under /api/v1, a health line, and the page's files. Every answer is decided by the checks of `guard`
before any handler runs: the `Host` the request names, and for an API call the header no cross-site request can send,
the origin it says it comes from, and how the browser classed it.

Nothing of a request is logged: no path, id, query or body. A handler's failure is logged by its exception's class.
"""
import asyncio
import gzip
import json
import logging
import ssl
from concurrent.futures import ThreadPoolExecutor

import aiohttp
from aiohttp import web

from sleep_inbox import __version__
from sleep_inbox.config import HOST_NAME, Config
from sleep_inbox.sleep import ACTIONS, SleepStore
from sleep_inbox.static import CSP, load_bundle

log = logging.getLogger("sleep_inbox")

MARK = "X-Sleep-Inbox"          # every API request carries it
HOP = "X-Sleep-Inbox-Hop"       # a request a hub forwarded; never forwarded again
MAX_IDS = 20_000
MAX_NOTE = 500
MAX_BODY = 2 * 1024 * 1024
PEER_TIMEOUT = aiohttp.ClientTimeout(total=120, connect=5, sock_connect=5)

CONFIG = web.AppKey("config", Config)
STORE = web.AppKey("store", SleepStore)
WORKER = web.AppKey("worker", ThreadPoolExecutor)
PEERS = web.AppKey("peers", aiohttp.ClientSession)
FILES = web.AppKey("files", dict)

_COMMON = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
           "Cross-Origin-Resource-Policy": "same-origin"}


def _json(data, status: int = 200, headers: dict | None = None) -> web.Response:
    return web.Response(body=json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(), status=status,
                        content_type="application/json", headers=headers)


def _refuse(status: int, reason: str) -> web.Response:
    return _json({"error": reason}, status=status)


def _check_api(request: web.Request, cfg: Config) -> str | None:
    """Why this API request is refused, or None. A hub's forwarded request comes from no page: it carries the hop
    mark and neither `Origin` nor `Sec-Fetch-Site`, and is admitted by the proxy in front of this gateway."""
    if request.headers.get(MARK) != "1":
        return "mark_missing"
    origin = request.headers.get("Origin")
    if origin is not None and origin not in cfg.origins:
        return "origin_refused"
    site = request.headers.get("Sec-Fetch-Site")
    if site is not None and site != "same-origin":
        return "cross_site"
    if request.method == "POST" and request.content_type != "application/json":
        return "not_json"
    return None


@web.middleware
async def guard(request: web.Request, handler):
    cfg = request.app[CONFIG]
    api = request.path.startswith("/api/")
    if request.headers.get("Host") not in cfg.hosts:
        response = _refuse(403, "host_refused")
    elif api and (reason := _check_api(request, cfg)) is not None:
        response = _refuse(403, reason)
    else:
        try:
            response = await handler(request)
        except web.HTTPException as error:
            response = _refuse(error.status, "not_found" if error.status == 404 else "refused")
        except asyncio.CancelledError:
            raise
        except Exception as error:  # the class alone: a message may quote a path or a record
            log.error("handler failed: %s", type(error).__name__)
            response = _refuse(500, "internal")
    response.headers.update(_COMMON)
    if api or request.path == "/healthz":
        response.headers["Cache-Control"] = "no-store"
    return response


async def _in_worker(request: web.Request, fn, *args):
    return await asyncio.get_running_loop().run_in_executor(request.app[WORKER], fn, *args)


def _target(request: web.Request) -> str | None:
    """None where the path names this host; a peer's origin where it names a peer this request may be sent on to.
    404 for any other name, and for a forwarded request that names anyone but this host."""
    cfg = request.app[CONFIG]
    name = request.match_info["host"]
    if name == cfg.host:
        return None
    if HOP in request.headers or name not in cfg.peers:
        raise web.HTTPNotFound()
    return cfg.peers[name]


async def _forward(request: web.Request, origin: str, body: bytes | None = None) -> web.Response:
    """Send this call to a peer's gateway and pass its answer back. A peer that cannot be reached, or answers
    with what is not this interface's, is 502 `peer_unreachable`: the page shows that host as down."""
    headers = {MARK: "1", HOP: "1", "Accept": "application/json"}
    if "If-None-Match" in request.headers:
        headers["If-None-Match"] = request.headers["If-None-Match"]
    if body is not None:
        headers["Content-Type"] = "application/json"
    try:
        async with request.app[PEERS].request(request.method, origin + request.path, headers=headers, data=body,
                                              allow_redirects=False) as answer:
            if answer.status == 304:
                return web.Response(status=304, headers={"ETag": answer.headers.get("ETag", "")})
            payload = await answer.read()
            if answer.content_type != "application/json" or answer.status >= 500:
                return _refuse(502, "peer_unreachable")
            response = web.Response(body=payload, status=answer.status, content_type="application/json")
            if "ETag" in answer.headers:
                response.headers["ETag"] = answer.headers["ETag"]
            if len(payload) > 1024:
                response.enable_compression()
            return response
    except (aiohttp.ClientError, asyncio.TimeoutError, ssl.SSLError, OSError):
        return _refuse(502, "peer_unreachable")


async def hosts(request: web.Request) -> web.Response:
    cfg = request.app[CONFIG]
    return _json({"self": cfg.host, "hosts": [cfg.host, *sorted(cfg.peers)], "version": __version__})


async def snapshot(request: web.Request) -> web.Response:
    origin = _target(request)
    if origin is not None:
        return await _forward(request, origin)
    snap = await _in_worker(request, request.app[STORE].snapshot)
    etag = '"' + snap.etag + '"'
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers={"ETag": etag})
    headers = {"ETag": etag}
    if "gzip" in request.headers.get("Accept-Encoding", ""):
        packed = await _in_worker(request, _gzip, snap)
        headers["Content-Encoding"] = "gzip"
        headers["Vary"] = "Accept-Encoding"
        return web.Response(body=packed, content_type="application/json", headers=headers)
    return web.Response(body=snap.body, content_type="application/json", headers=headers)


_packed: dict[str, bytes] = {}


def _gzip(snap) -> bytes:
    """The snapshot's body compressed, kept for as long as the snapshot is the current one."""
    if snap.etag not in _packed:
        _packed.clear()
        _packed[snap.etag] = gzip.compress(snap.body, compresslevel=5)
    return _packed[snap.etag]


def _vote_of(raw) -> tuple[str, list, float | None, str] | None:
    """The parts of a vote's body, or None where it is not one."""
    if not isinstance(raw, dict) or set(raw) - {"action", "ids", "weeks", "note"}:
        return None
    action, ids, weeks, note = raw.get("action"), raw.get("ids"), raw.get("weeks"), raw.get("note", "")
    if action not in ACTIONS or not isinstance(ids, list) or not 1 <= len(ids) <= MAX_IDS:
        return None
    if not all(isinstance(item, str) for item in ids) or len(set(ids)) != len(ids):
        return None
    if weeks is not None and (isinstance(weeks, bool) or not isinstance(weeks, (int, float)) or not 1 <= weeks <= 520):
        return None
    if not isinstance(note, str) or len(note) > MAX_NOTE:
        return None
    return action, ids, None if weeks is None else float(weeks), note


async def votes(request: web.Request) -> web.Response:
    origin = _target(request)
    body = await request.read()
    if origin is not None:
        return await _forward(request, origin, body)
    try:
        vote = _vote_of(json.loads(body))
    except (ValueError, UnicodeDecodeError):
        vote = None
    if vote is None:
        return _refuse(400, "bad_vote")
    store = request.app[STORE]

    def run():
        results = store.vote(*vote)
        snap = store.snapshot()
        return results, snap

    results, snap = await _in_worker(request, run)
    return _json({"results": results, "counts": snap.counts, "etag": snap.etag})


async def healthz(request: web.Request) -> web.Response:
    return _json({"ok": True, "host": request.app[CONFIG].host, "version": __version__})


async def static(request: web.Request) -> web.Response:
    file = request.app[FILES].get(request.path)
    if file is None:
        raise web.HTTPNotFound()
    headers = {"Cache-Control": file.cache}
    if file.content_type.startswith("text/html"):
        headers["Content-Security-Policy"] = CSP
    response = web.Response(body=file.body, headers=headers)
    response.headers["Content-Type"] = file.content_type
    if len(file.body) > 1024 and not file.content_type.startswith(("image/png", "font/")):
        response.enable_compression()
    return response


def _tls(cfg: Config) -> ssl.SSLContext:
    return ssl.create_default_context(cafile=str(cfg.ca_file) if cfg.ca_file else None)


def build_app(cfg: Config, store: SleepStore | None = None) -> web.Application:
    """The application over `cfg`. `store` is a test's own; otherwise the one the configuration names."""
    if store is None:
        store = SleepStore(cfg.sleepkit, cfg.sleep_home)
    store.host = cfg.host
    store.keep_weeks = cfg.keep_weeks
    app = web.Application(middlewares=[guard], client_max_size=MAX_BODY)
    app[CONFIG] = cfg
    app[STORE] = store
    app[FILES] = load_bundle(cfg.web_root) if cfg.web_root is not None else {}
    name = "{host:" + HOST_NAME.pattern + "}"
    app.router.add_get("/api/v1/hosts", hosts)
    app.router.add_get("/api/v1/hosts/" + name + "/snapshot", snapshot)
    app.router.add_post("/api/v1/hosts/" + name + "/votes", votes)
    app.router.add_get("/healthz", healthz)
    for path in app[FILES]:
        app.router.add_get(path, static)

    async def lifetime(app: web.Application):
        # One thread: every read and every vote of this gateway, in the order they came.
        app[WORKER] = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sleep")
        connector = aiohttp.TCPConnector(ssl=_tls(cfg), limit_per_host=4)
        app[PEERS] = aiohttp.ClientSession(connector=connector, timeout=PEER_TIMEOUT, trust_env=False)
        yield
        await app[PEERS].close()
        app[WORKER].shutdown(wait=True)

    app.cleanup_ctx.append(lifetime)
    return app
