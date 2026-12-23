"""E-Invoice Report Maker: a self-contained HTML tool (files are processed in the browser)."""
import os

from flask import Blueprint, g, render_template, send_file

from core.auth import module_required

bp = Blueprint("einvoice", __name__, url_prefix="/einvoice")
PAGE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "einvoicetool", "index.html")


@bp.before_request
@module_required("einvoice")
def _guard():
    g.active_module = "einvoice"


@bp.route("/")
def index():
    return render_template("tool_frame.html", title="E-Invoice Report Maker", src="/einvoice/app")


@bp.route("/app")
def tool_page():
    return send_file(PAGE, mimetype="text/html")
