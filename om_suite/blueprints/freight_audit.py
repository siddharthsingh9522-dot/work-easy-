"""Freight Audit AI: serves the single-file tool and proxies CN / activity / party lookups
(replaces the Netlify function; the suite login replaces its ACCESS_KEY)."""
import json
import os
import re
import uuid

import requests
from flask import Blueprint, Response, current_app, g, jsonify, render_template, request, send_from_directory

from core import bridge_queue as bq
from core.auth import module_required
from core.security import csrf_token

bp = Blueprint("freight_audit", __name__, url_prefix="/freight-audit")

WEB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "freightaudit")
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
    with open(os.path.join(WEB, "index.html"), encoding="utf-8") as fh:
        html = fh.read()
    return html.replace("</head>", f'<meta name="csrf-token" content="{csrf_token()}"></head>', 1)


@bp.route("/<any('regionmail.js', 'regionmail-ui.js'):name>")
def script(name):
    return send_from_directory(WEB, name)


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


# ---------------------------------------------------------------- Region Mail (was netlify/functions/mail.js)
# Mails go into the suite's own Thunderbird queue, so the logged-in user's OM Suite Mail Bridge sends them.
EMAIL_RE = re.compile(r"^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$")
STATUS = {"QUEUED": "pending", "CLAIMED": "sending", "DONE": "sent", "ERROR": "error", "CANCELLED": "error"}


def _model():
    return os.environ.get("GEMINI_MODEL") or "gemini-2.5-flash"


def _clip(v, n):
    return re.sub(r"\s+", " ", str("" if v is None else v)).strip()[:n]


def _emails(values):
    out = (str(v or "").strip().lower() for v in (values if isinstance(values, list) else []))
    return list(dict.fromkeys(e for e in out if EMAIL_RE.match(e)))


@bp.route("/api/mail/health")
def mail_health():
    return jsonify(status="success", gemini=bool(os.environ.get("GEMINI_API_KEY")), model=_model())


@bp.route("/api/mail/queue", methods=["POST"])
def mail_queue():
    jobs = (request.get_json(silent=True) or {}).get("jobs")
    if not isinstance(jobs, list) or not jobs:
        return jsonify(status="error", message="jobs khali hain"), 400
    batch, made = "freight-" + uuid.uuid4().hex[:10], []
    for j in jobs[:30]:
        branch = str(j.get("branch") or "")
        to = _emails(j.get("to"))
        cc = [e for e in _emails(j.get("cc")) if e not in to]
        if not to:
            made.append({"error": "To khali", "branch": branch})
            continue
        if not j.get("subject") or not (j.get("html") or j.get("plain_text")):
            made.append({"error": "subject/body missing", "branch": branch})
            continue
        job_id = bq.enqueue_send(g.user["email"], {
            "to_list": to, "cc_list": cc, "subject": str(j["subject"])[:300],
            "body": str(j.get("plain_text") or "")[:200000], "html_body": str(j.get("html") or "")[:900000],
            "branch_name": branch}, batch)
        made.append({"id": job_id, "branch": branch, "to": len(to), "cc": len(cc)})
    return jsonify(status="success", jobs=made)


@bp.route("/api/mail/jobs")
def mail_jobs():
    ids = [int(i) for i in request.args.get("ids", "").split(",") if i.isdigit()][:100]
    states = bq.job_states(g.user["email"], ids)
    return jsonify(status="success", jobs=[
        {"id": i, "status": STATUS.get(states[i][0], "pending"), "error": states[i][1]} if i in states
        else {"id": i, "status": "missing"} for i in ids])


@bp.route("/api/mail/draft", methods=["POST"])
def mail_draft():
    def fail(code, message):
        return jsonify(status="error", code=code, message=message)

    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        return fail("NO_KEY", "Server par GEMINI_API_KEY set nahi hai")
    b = request.get_json(silent=True) or {}

    def num(v):
        try:
            return float(v or 0)
        except (TypeError, ValueError):
            return 0

    facts = {
        "branch": _clip(b.get("branch"), 80), "region": _clip(b.get("region"), 40), "total_dockets": num(b.get("total")),
        "freight_gap_rs": num(b.get("gap")), "rate_card_shortfall_rs": num(b.get("shortfall")),
        "issue_types": [{"type": _clip(k.get("kind"), 60), "count": num(k.get("count")), "example": _clip(k.get("example"), 220)}
                        for k in (b.get("kinds") or [])[:12]],
        "sample_dockets": [{n: _clip(s.get(n), size) for n, size in
                            (("cn", 30), ("party", 60), ("route", 80), ("mode", 20), ("issue", 260))}
                           for s in (b.get("samples") or [])[:8]],
    }
    language = ("Hinglish (Hindi written in Roman script mixed with simple English), polite and professional"
                if b.get("language") == "hinglish" else "simple, polite, professional English")
    prompt = f"""You write short internal emails for a logistics company's freight audit team. The audit team found booking (CN/docket) entry errors in a branch. Write the email text for the branch staff who entered the bookings and their managers.

RULES
- Language: {language}.
- Use ONLY the facts given below. Never invent CN numbers, amounts, names, dates or deadlines. Do not write a docket table (it is added separately) and do not write a greeting or signature.
- "intro": 2-3 sentences: what was audited, how many dockets have problems, what is expected from the branch.
- "points": one short action point per issue type (max 6), each telling the branch exactly what to check/correct for that issue type, based on its example text.
- "closing": 1 sentence asking them to correct the dockets and confirm back.
- No markdown, no emojis, plain text only.

FACTS (JSON)
{json.dumps(facts)}"""
    string = {"type": "STRING"}
    payload = {"contents": [{"role": "user", "parts": [{"text": prompt}]}], "generationConfig": {
        "temperature": 0.4, "maxOutputTokens": 900, "responseMimeType": "application/json",
        "responseSchema": {"type": "OBJECT", "required": ["intro", "points", "closing"], "properties": {
            "intro": string, "points": {"type": "ARRAY", "items": string}, "closing": string}}}}
    try:
        r = requests.post(f"https://generativelanguage.googleapis.com/v1beta/models/{_model()}:generateContent",
                          json=payload, headers={"x-goog-api-key": key}, timeout=20)
    except requests.RequestException as e:
        return fail("NET", f"Gemini tak nahi pahunch paya: {e}")
    if r.status_code != 200:
        return fail(f"HTTP_{r.status_code}", f"Gemini HTTP {r.status_code}")
    try:
        d = json.loads("".join(p.get("text", "") for p in r.json()["candidates"][0]["content"]["parts"]))
        draft = {"intro": _clip(d["intro"], 900), "points": [_clip(p, 300) for p in d["points"][:6] if _clip(p, 300)],
                 "closing": _clip(d["closing"], 300), "source": "gemini"}
    except (ValueError, KeyError, IndexError, TypeError):
        return fail("BAD_OUTPUT", "Gemini ka output samajh nahi aaya")
    return jsonify(status="success", model=_model(), draft=draft)
