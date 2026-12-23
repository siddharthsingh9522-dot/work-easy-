"""Freight Audit AI: serves the single-file tool and proxies CN / activity / party lookups
(replaces the Netlify function; the suite login replaces its ACCESS_KEY)."""
import os
import re

import requests
from flask import Blueprint, Response, current_app, g, jsonify, render_template, request, send_file

from core.auth import module_required

bp = Blueprint("freight_audit", __name__, url_prefix="/freight-audit")

PAGE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "freightaudit", "index.html")
CN_API = "https://load.omone.in/utility-service/api/cn-status/{}"
ACTIVITY_API = "https://prodcnticketing.omlogistics.co.in/api/tickets/cn/{}/activity-logs"
CN_RE = re.compile(r"^[A-Za-z0-9_-]{3,30}$")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"


@bp.before_request
@module_required("freight_audit")
def _guard():
    g.active_module = "freight_audit"


@bp.route("/")
def index():
    return render_template("tool_frame.html", title="Freight Audit AI", src="/freight-audit/app")


@bp.route("/app")
def tool_page():
    return send_file(PAGE, mimetype="text/html")


@bp.route("/api/<any(cn, activity, party):kind>/<code>")
def lookup(kind, code):
    if not CN_RE.match(code):
        return jsonify(status="error", message="Invalid code"), 400
    try:
        if kind == "party":
            url = current_app.config["CUSTOMER_URL"]
            bl = request.headers.get("X-BL-Code", "")
            if not re.fullmatch(r"\d{1,10}", bl):
                bl = os.environ.get("PARTY_BLCODE", "")
            r = requests.post(url, data={"cname": "", "ccode": code, "lcode": "", "blcode": bl, "mcode": "",
                                         "custgst": "", "submit": "Search"},
                              headers={"User-Agent": UA, "Referer": url}, timeout=25)
            return jsonify(status="success" if r.ok else "error", message=f"HTTP {r.status_code}", html=r.text), r.status_code
        url = (ACTIVITY_API if kind == "activity" else CN_API).format(code)
        r = requests.get(url, headers={"User-Agent": UA, "Accept": "application/json",
                                       "Origin": "https://ops.omone.in", "Referer": "https://ops.omone.in/"}, timeout=25)
        return Response(r.content, r.status_code, mimetype="application/json")
    except requests.RequestException as e:
        return jsonify(status="error", message=f"Server tak nahi pahunch paya: {e}"), 502
