"""The page's files (the design, 5 and 6): read once at the start, by an exact list, and served from memory.

What is served is decided by name first and then by the file: a regular file, no link, at the bundle's root or one
directory under it, whose name is NAME whole and ends in an extension of TYPES. Anything else in the directory is not
served and is no error. There is no catch-all: a path outside the list is 404.
"""
import os
import re
from dataclasses import dataclass
from pathlib import Path

INDEX = "index.html"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml",
         ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}
NO_CACHE = "no-cache"
IMMUTABLE = "public, max-age=31536000, immutable"
# The page loads nothing from anywhere else and runs no inline script.
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; "
       "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


class BundleError(Exception):
    """The web root is not a bundle the gateway can serve."""


@dataclass(frozen=True)
class File:
    body: bytes
    content_type: str
    cache: str


def _take(path: Path) -> File | None:
    suffix = path.suffix
    if not NAME.fullmatch(path.name) or suffix not in TYPES or path.is_symlink() or not path.is_file():
        return None
    return File(path.read_bytes(), TYPES[suffix], NO_CACHE)


def load_bundle(web_root: Path) -> dict[str, File]:
    """The bundle's files by request path. `assets/` holds files whose names carry their content's hash."""
    try:
        root = Path(os.path.realpath(web_root))
        entries = sorted(root.iterdir())
    except OSError:
        raise BundleError("the web root cannot be read") from None
    files: dict[str, File] = {}
    for entry in entries:
        if entry.is_dir() and not entry.is_symlink() and NAME.fullmatch(entry.name):
            for inner in sorted(entry.iterdir()):
                taken = _take(inner)
                if taken is not None:
                    cache = IMMUTABLE if entry.name == "assets" else NO_CACHE
                    files[f"/{entry.name}/{inner.name}"] = File(taken.body, taken.content_type, cache)
        else:
            taken = _take(entry)
            if taken is not None:
                files["/" + entry.name] = taken
    if "/" + INDEX not in files:
        raise BundleError("the web root holds no index.html")
    files["/"] = files.pop("/" + INDEX)
    return files
