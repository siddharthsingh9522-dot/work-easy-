"""Tool page yahan se pending portal request leta hai aur jawab wapas bhejta hai."""
from flask import Blueprint, g, jsonify, request

from core import browser_fetch as bf
from core.auth import login_required

bp = Blueprint("browser_fetch", __name__, url_prefix="/browser-fetch")


@bp.route("/next")
@login_required
def next_request():
    return jsonify(req=bf.take(g.user["email"]))


@bp.route("/reply", methods=["POST"])
@login_required
def reply():
    html = request.files.get("html")          # file ke roop me: bada HTML form-field limit paar kar deta hai
    text = html.read().decode("utf-8", "replace") if html else ""
    ok = bf.reply(g.user["email"], request.form.get("id", ""), request.form.get("status", 0, type=int), text,
                  request.form.get("error", "")[:300])
    return jsonify(ok=ok)
