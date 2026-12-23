# SPDX-License-Identifier: AGPL-3.0-only
"""Python loads this file at start when its folder is on PYTHONPATH. It counts and paces the requests of a tool.

One JSON line per attempt goes to the file named by EVAL_NETLOG. The pace is the one that the registries
publish for anonymous users, so a tool that would ask faster waits here instead of being turned away.
Requests that would carry an email address are refused: the benchmark never identifies anybody.
"""

import json
import os
import re
import threading
import time
from urllib.parse import unquote, urlsplit

LOG = os.environ.get("EVAL_NETLOG")

# Seconds between the starts of two requests. The first pattern that matches the host and path counts.
PACE = [
    (r"^api\.crossref\.org/works/.", 0.2),
    (r"^api\.crossref\.org/", 1.0),
    (r"^api\.semanticscholar\.org/", 1.1),
    (r"^(export|oaipmh)\.arxiv\.org/", 3.1),
    (r"^(api\.|sparql\.)?dblp\.(org|uni-trier\.de)/", 1.0),
    (r"^api\.openalex\.org/", 0.1),
    (r"^api\.datacite\.org/", 0.6),
    (r"^(openlibrary|api2?\.openreview)\.", 3.0),
    (r"^", 0.2),
]
ADDRESS = re.compile(r"[\w.+-]+@(?!example\.(?:org|com|net)\b)[\w-]+\.[a-z]{2,}", re.IGNORECASE)

_lock = threading.Lock()
_next: dict[str, float] = {}


def interval(url: str) -> tuple[str, float]:
    parts = urlsplit(url)
    place = f"{(parts.hostname or '').lower()}{parts.path}"
    for pattern, seconds in PACE:
        if re.search(pattern, place):
            return f"{parts.hostname} {pattern}", seconds
    raise AssertionError("the last pattern matches everything")


def reserve(url: str) -> float:
    """Books the next free start for this service and returns how long to wait for it."""
    name, seconds = interval(url)
    with _lock:
        now = time.monotonic()
        start = max(now, _next.get(name, 0.0))
        _next[name] = start + seconds
        return start - now


def refuse_addresses(url: str, headers: str) -> None:
    if ADDRESS.search(unquote(url)) or ADDRESS.search(unquote(headers)):
        raise RuntimeError("benchmark: this request would carry an email address")


def note(url: str, started: float, status: int | None, error: str | None) -> None:
    line = {"at": round(started, 3), "url": url, "ms": round((time.time() - started) * 1000)}
    line |= {"status": status} if error is None else {"error": error}
    with _lock, open(LOG, "a", encoding="utf-8") as log:
        log.write(json.dumps(line) + "\n")


def around(url: str, headers: object, send):
    """Sends one request, waits before it if necessary, and writes down how it ended."""
    refuse_addresses(url, str(headers))
    time.sleep(reserve(url))
    started = time.time()
    try:
        response = send()
    except BaseException as error:
        note(url, started, None, type(error).__name__)
        raise
    note(url, started, getattr(response, "status_code", None) or getattr(response, "status", None), None)
    return response


async def around_async(url: str, headers: object, send):
    import asyncio

    refuse_addresses(url, str(headers))
    await asyncio.sleep(reserve(url))
    started = time.time()
    try:
        response = await send()
    except BaseException as error:
        note(url, started, None, type(error).__name__)
        raise
    note(url, started, getattr(response, "status_code", None) or getattr(response, "status", None), None)
    return response


def install() -> None:
    """Wraps the lowest place in each library that sees whole requests, so that retries count as requests."""
    try:
        from urllib3.connectionpool import HTTPConnectionPool
    except ImportError:
        pass
    else:
        make = HTTPConnectionPool._make_request

        def make_request(self, conn, method, url, *args, **kwargs):
            full = url if url.startswith(("http://", "https://")) else f"{self.scheme}://{self.host}{url}"
            return around(full, kwargs.get("headers"), lambda: make(self, conn, method, url, *args, **kwargs))

        HTTPConnectionPool._make_request = make_request
    try:
        import httpx
    except ImportError:
        pass
    else:
        handle, handle_async = httpx.HTTPTransport.handle_request, httpx.AsyncHTTPTransport.handle_async_request

        def handle_request(self, request):
            return around(str(request.url), request.headers.raw, lambda: handle(self, request))

        async def handle_async_request(self, request):
            return await around_async(str(request.url), request.headers.raw, lambda: handle_async(self, request))

        httpx.HTTPTransport.handle_request = handle_request
        httpx.AsyncHTTPTransport.handle_async_request = handle_async_request
    try:
        import aiohttp
    except ImportError:
        pass
    else:
        request_async = aiohttp.ClientSession._request

        async def _request(self, method, url, **kwargs):
            return await around_async(str(url), {**self.headers, **(kwargs.get("headers") or {})}, lambda: request_async(self, method, url, **kwargs))

        aiohttp.ClientSession._request = _request
    from urllib.request import AbstractHTTPHandler

    do_open = AbstractHTTPHandler.do_open

    def open_url(self, http_class, req, **http_conn_args):
        return around(req.full_url, {**req.headers, **req.unredirected_hdrs}, lambda: do_open(self, http_class, req, **http_conn_args))

    AbstractHTTPHandler.do_open = open_url


if LOG:
    install()
