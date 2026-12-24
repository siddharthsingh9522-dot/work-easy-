"""Slow portal calls ko saare server threads lene se rokta hai."""
import threading

from flask import g, jsonify, request

# login/dashboard ke liye baaki threads hamesha khaali rehte hain (total 12)
_portal = threading.BoundedSemaphore(6)
PORTAL_ENDPOINTS = {"branch.lookup", "customer.manual_search", "freight_audit.lookup", "om.manual_fetch", "paid_topay.cn_lookup"}


def acquire():
    if request.endpoint not in PORTAL_ENDPOINTS or not getattr(g, "user", None):
        return None
    if not _portal.acquire(blocking=False):
        msg = "Portal abhi busy hai - kuch second baad dobara try karein."
        return jsonify(success=False, ok=False, error=msg, message=msg), 429
    g.portal_slot = True
    return None


def release(_exc=None):
    if g.pop("portal_slot", False):
        _portal.release()
