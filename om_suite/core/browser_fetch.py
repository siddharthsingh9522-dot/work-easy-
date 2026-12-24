"""Portal calls user ke browser se: server request batata hai, khula hua tool page use bhejta hai aur HTML wapas deta hai.

BrowserSession requests.Session jaisa dikhta hai, isliye parsing / retry wala purana code waisa hi chalta hai.
Queue memory me hai (app ek hi gunicorn worker par chalta hai, jaise core/jobs.py).
"""
import itertools
import os
import threading

import requests

PICKUP_WAIT, REPLY_WAIT = 20, 100          # seconds: page ne request uthayi nahi / portal ka jawab nahi aaya
_pending, _lock, _ids = {}, threading.Lock(), itertools.count(1)


class _Request:
    def __init__(self, owner, url, data):
        self.owner, self.url, self.data = owner, url, data
        self.taken, self.done = threading.Event(), threading.Event()
        self.status, self.text, self.error = 0, "", ""


class Response:
    def __init__(self, url, status, text):
        self.url, self.status_code, self.text = url, status, text
        self.content = text.encode("utf-8")

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")


def session_for(app, owner):
    """Browser se (default) ya server se (PORTAL_VIA_BROWSER=0, aur tests me)."""
    on = app.config.get("PORTAL_VIA_BROWSER", not app.config.get("TESTING") and os.environ.get("PORTAL_VIA_BROWSER", "1") != "0")
    return BrowserSession(owner) if on else requests.Session()


class BrowserSession:
    def __init__(self, owner):
        self.owner, self.headers, self.cookies = owner, {}, requests.cookies.RequestsCookieJar()

    def get(self, url, **_):
        return Response(url, 200, "")          # cookie refresh: browser khud sambhalta hai

    def post(self, url, data=None, **_):
        url = url.replace("http://", "https://", 1)     # https app se http call browser rok deta hai
        req, rid = _Request(self.owner, url, dict(data or {})), str(next(_ids))
        with _lock:
            _pending[rid] = req
        try:
            if not req.taken.wait(PICKUP_WAIT):
                raise requests.ConnectionError("Tool ka page khula nahi hai - page khula rakh kar dobara chalao")
            if not req.done.wait(REPLY_WAIT):
                raise requests.Timeout("Browser se portal ka jawab nahi aaya")
            if req.error:
                raise requests.ConnectionError(f"Browser portal tak nahi pahunch paya: {req.error}")
            return Response(url, req.status, req.text)
        finally:
            with _lock:
                _pending.pop(rid, None)


def take(owner):
    with _lock:
        for rid, req in _pending.items():
            if req.owner == owner and not req.taken.is_set():
                req.taken.set()
                return {"id": rid, "url": req.url, "data": req.data}
    return None


def reply(owner, rid, status, text, error):
    with _lock:
        req = _pending.get(rid)
    if not req or req.owner != owner:
        return False
    req.status, req.text, req.error = status, text, error
    req.done.set()
    return True
