"""TBB Party Mail, Bill Generated Mail and Previous Mail & Format: upload -> review -> select -> send."""
import os
import time
from datetime import datetime
from functools import partial, wraps

import pandas as pd
from flask import (Blueprint, abort, current_app, flash, g, jsonify, redirect, render_template, request, url_for)

from core import bridge_queue as bq
from core.auth import login_required, store
from core.modules import can_access
from dbp import mail_sender, mailcfg
from dbp.workspace import Workspace
from mailflows import (ai, audit_parser, bill_parser, builders, controlling, directories, directory_parser, emailfix, ftl_parser,
                       previous_mail)
from mailflows.engine import REVIEW_OK, Flow, fingerprint

bp = Blueprint("flows", __name__, url_prefix="/mail")

FLOWS = {
    "tbb": dict(label="TBB Party Mail", module_id="tbb_mail", ai_label="TBB Party GR Verification", item="GR"),
    "ftl": dict(label="FTL Pending Mail", module_id="ftl_mail", ai_label="FTL Pending Bill Mail", item="Docket"),
    "bill": dict(label="Bill Generated Mail", module_id="bill_mail", ai_label="Bill Generated Mail", item="Bill"),
    "audit": dict(label="Audit Mail", module_id="audit_mail", ai_label="Audit Freight Rate Query Mail", item="Docket"),
    "previous": dict(label="Previous Mail & Format", module_id="previous_mail", ai_label="Previous Mail & Format", item="Row"),
}
EXCEL_EXT = (".xls", ".xlsx", ".xlsm")
FTL_ROLES = ("incharge", "billing", "dbp")       # directory contacts of an FTL pending-bill mail
MAX_SMTP = mailcfg.MAX_SMTP_BATCH


# ------------------------------------------------------------------ plumbing
def flow_view(view):
    """Resolve <slug>, check login + the tool's module access, hand over (slug, Flow)."""
    @wraps(view)
    @login_required
    def wrapped(slug, *a, **kw):
        cfg = FLOWS.get(slug)
        if not cfg:
            abort(404)
        if not can_access(g.user, cfg["module_id"]):
            abort(403)
        g.active_module = cfg["module_id"]
        return view(slug, *a, **kw)
    return wrapped


def ws():
    return Workspace(current_app.config["DATA_DIR"], g.user["id"])


def flow_for(slug):
    return Flow(ws(), slug, g.user["email"])


def _from_name():
    return g.user["name"]


def _ext_ok(f, allowed):
    return bool(f and f.filename and os.path.splitext(f.filename)[1].lower() in allowed)


def _save_upload(f, name):
    d = ws().dir / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    path = d / (name + os.path.splitext(f.filename)[1].lower())
    f.save(path)
    return str(path)


def _summary(slug, b):
    if slug in ("tbb", "ftl", "audit"):
        grs = b.get("grs", [])
        return len(grs), [f"{g_['cn']} · {g_['party_name']}" for g_ in grs[:3]]
    if slug == "bill":
        bills = b.get("bills", [])
        return len(bills), [str(x.get("bill_no", "")) for x in bills[:3]]
    rows = b.get("rows", [])
    return len(rows), [b.get("subject", "")[:80]]


def _title(slug, code, b):
    return b.get("branch_name_sheet", "") if slug != "previous" else b.get("key", code)


def rows_for(slug, flow):
    ops = flow.refresh_from_bridge()
    branches = flow.branches()
    out = []
    for code, b in branches.items():
        op = ops.get(code, {})
        n, sample = _summary(slug, b)
        out.append(dict(
            code=code, name=_title(slug, code, b), region=b.get("region", ""), items=n, sample=sample,
            email=b.get("email") or "", cc=b.get("cc") or "", bcc=b.get("bcc") or "", contact=b.get("contact_name") or "",
            designation=b.get("designation") or "", review=b.get("ai_status") or "pending", reason=b.get("ai_reason") or "",
            status=op.get("status", "DRAFT"), selected=bool(op.get("selected", 1)), attempts=op.get("attempts", 0),
            error=op.get("error", "")))
    return out, flow.counts(branches, ops)


def _cc_default(slug):
    saved = ws().blob_get(f"cc_default_{slug}") or {}
    return {"cc": ", ".join(saved.get("cc", [])), "bcc": ", ".join(saved.get("bcc", []))}


def _json_or_400(slug, code):
    flow = flow_for(slug)
    branch = flow.branches().get(code)
    if not branch:
        abort(404)
    return flow, branch


def _mail(slug, code, branch, to, cc, bcc, test_to=None):
    """The mail dict for sending (dbp.mail_sender / bridge format). Test mode swaps every recipient for the test address."""
    mail = builders.build_mail(slug, code, branch, _from_name())
    mail.update(branch_code=code, branch_name=_title(slug, code, branch) or code, ref={"module": slug, "code": code})
    if slug == "bill":                    # what the Thunderbird extension needs to find this branch's old bill mails
        bills = branch.get("bills", [])
        mail["match"] = dict(branch_code=str(code), branch_name=str(mail["branch_name"]),
                             party_names=list(dict.fromkeys(str(b.get("party_name", "")).strip() for b in bills if b.get("party_name")))[:20],
                             bill_nos=list(dict.fromkeys(str(b.get("bill_no", "")).strip() for b in bills if b.get("bill_no")))[:50])
    if test_to:
        mail.update(to_list=test_to[:1], cc_list=[], bcc_list=[], subject="[TEST] " + mail["subject"])
    else:
        to_l = builders.parse_recipients(to)
        cc_l = [a for a in builders.parse_recipients(cc) if a not in to_l]
        bcc_l = [a for a in builders.parse_recipients(bcc) if a not in to_l and a not in cc_l]
        mail.update(to_list=to_l, cc_list=cc_l, bcc_list=bcc_l)
        if not mail["to_list"]:
            raise ValueError("At least one valid recipient email is required.")
    return mail


# ------------------------------------------------------------------ pages
def _index(slug):
    return flow_view(lambda s: _index_view(s))(slug)


def _audit_signature():
    """The signature box of the Audit Mail upload: what this user saved last time, else a plain 'Regards, <name>'."""
    saved = (ws().blob_get("audit_signature") or {}).get("text")
    return saved or f"Thanks & Regards\n{g.user['name']}"


def _bill_signature():
    """Bill mail Regards box: what this user saved last time (even an empty box = no signature); first time a plain 'Thanks & Regards'."""
    saved = ws().blob_get("bill_signature")
    return saved.get("text", "") if saved is not None else f"Thanks & Regards\n{g.user['name']}"


def _index_view(slug):
    flow = flow_for(slug)
    return render_template("flows/index.html", slug=slug, cfg=FLOWS[slug], has=bool(flow.branches()),
                           source=flow.source(), dir_ok=bool(directories.load()), ai_on=ai.enabled(),
                           draft=ws().blob_get("previous_draft") if slug == "previous" else None,
                           signature=_audit_signature() if slug == "audit" else (_bill_signature() if slug == "bill" else ""),
                           ctrl_ok=bool(controlling.load_mapping()) if slug == "audit" else True)


for _slug in FLOWS:
    bp.add_url_rule(f"/{_slug}/", endpoint=f"{_slug}_index", view_func=partial(_index, _slug))


@bp.route("/<slug>/preview")
@flow_view
def preview(slug):
    flow = flow_for(slug)
    rows, counts = rows_for(slug, flow)
    if not rows:
        return redirect(url_for(f"flows.{slug}_index"))
    smtp_ok = mailcfg.saved(current_app.config, g.user) is not None
    return render_template("flows/preview.html", slug=slug, cfg=FLOWS[slug], rows=rows, counts=counts, ai_on=ai.enabled(),
                           smtp_ok=smtp_ok, source=flow.source(), default_test_to=g.user["email"],
                           cc_default=_cc_default(slug))


# ------------------------------------------------------------------ upload (TBB / Bill)
@bp.route("/<slug>/upload", methods=["POST"])
@flow_view
def upload(slug):
    if slug not in ("tbb", "bill", "ftl", "audit"):
        abort(404)
    f = request.files.get("report_file")
    if not f or not f.filename:
        flash("Report file upload karna zaroori hai.", "error")
        return redirect(url_for(f"flows.{slug}_index"))
    if not _ext_ok(f, EXCEL_EXT):
        flash("Sirf .xls ya .xlsx files allowed hain.", "error")
        return redirect(url_for(f"flows.{slug}_index"))
    directory = directories.load()
    if not directory:
        flash("Directory load nahi hai - admin se Directory & Masters me upload karwayein.", "error")
        return redirect(url_for(f"flows.{slug}_index"))
    path = _save_upload(f, f"{slug}_report")
    stats = None
    try:
        if slug == "tbb":
            branches = directory_parser.build_branches_with_email(directory_parser.parse_report(path), directory)
        elif slug == "audit":
            signature = (request.form.get("signature") or "").strip()[:1500]
            ws().blob_put("audit_signature", {"text": signature})
            mapping = controlling.load_mapping()
            override = request.files.get("controlling_file")
            if override and override.filename:               # optional: a fresher branch_find file for THIS upload only
                if not _ext_ok(override, EXCEL_EXT):
                    raise ValueError("Controlling-branch file .xls ya .xlsx honi chahiye.")
                mapping = controlling.parse_mapping(_save_upload(override, "audit_controlling"))
            branches, stats = audit_parser.parse_audit_report(path, directory, mapping, controlling.pda_codes(), signature)
            if not mapping:
                flash("Controlling-branch (branch_find) file nahi mili - PDA mails controlling branch ko nahi jayengi. "
                      "Admin se Directory & Masters me upload karwayein ya yahin file chunein.", "error")
        elif slug == "ftl":
            load_filter = request.form.get("load_type", "all")
            branches, stats = ftl_parser.parse_ftl_report(path, load_filter=load_filter)
            branches = ftl_parser.attach_recipients(branches, directory, FTL_ROLES)
        else:
            branches = bill_parser.parse_bill_report(path)
            signature = (request.form.get("signature") or "").strip()[:1500]
            ws().blob_put("bill_signature", {"text": signature})                # saved once, used for every mail from now on
            for bc, b in branches.items():
                b["signature"] = signature
                email, name, desig = directory_parser.pick_branch_email(directory, bc)
                b.update(email=email, contact_name=name, designation=desig)
    except ValueError as e:
        flash(str(e), "error")
        return redirect(url_for(f"flows.{slug}_index"))
    except Exception as e:  # noqa: BLE001
        current_app.logger.exception("%s report parse failed", slug)
        flash(f"Report padhne me dikkat: {e}", "error")
        return redirect(url_for(f"flows.{slug}_index"))
    if slug == "audit":
        if not branches:
            flash(f"Is sheet me koi docket nahi mila ({stats['no_branch']} row(s) bina branch code ke, {stats['blank_cn']} bina CN ke).", "error")
            return redirect(url_for("flows.audit_index"))
        notes = [f"{n} {what}" for n, what in ((stats["routed"], "docket(s) PDA / contact-less branch se controlling branch ko gaye"),
                                               (stats["duplicates"], "duplicate CN hataye"),
                                               (stats["blank_cn"], "row(s) bina CN ke ignore")) if n]
        flash(f"{stats['kept']} docket(s) → {len(branches)} mail(s)." + (" " + " · ".join(notes) + "." if notes else ""), "ok")
        stats = None                                          # the FTL-style summary below is not for this tool
    if not branches:
        label = ftl_parser.LOAD_LABELS.get(request.form.get("load_type", "all"), "FTL")
        extra = (f" ({stats['other_load']} row(s) {label} ki nahi thi, {stats['blank_cn']} me CN blank tha)"
                 if stats and (stats["other_load"] or stats["blank_cn"]) else "")
        flash((f"Is report me koi {label} docket nahi mila" if slug == "ftl" else "Is report me koi branch ka data nahi mila") + extra + ".",
              "error")
        return redirect(url_for(f"flows.{slug}_index"))
    if stats:
        label = ftl_parser.LOAD_LABELS.get(request.form.get("load_type", "all"), "FTL")
        notes = [f"{n} {what}" for n, what in ((stats["other_load"], f"row(s) {label} ki nahi thi - ignore"),
                                               (stats["duplicates"], "duplicate docket(s) hata diye"),
                                               (stats["blank_cn"], "row(s) bina CN ke ignore")) if n]
        flash(f"{stats['kept']} {label} docket(s), {len(branches)} branch(es) mile." + (" " + " · ".join(notes) + "." if notes else ""), "ok")
    default = _cc_default(slug)                   # the CC / BCC the user saved for this tool (empty if none)
    for b in branches.values():
        b.update(ai_status="pending", ai_reason="", cc=default["cc"], bcc=default["bcc"])
    fps = {c: fingerprint(slug, c, b.get("email") or "", builders.fingerprint_text(slug, b, _from_name()))
           for c, b in branches.items()}
    flow_for(slug).load(branches, os.path.basename(f.filename), fps)
    store().add_audit(g.user["email"], f"flow:{slug}:upload", f"{len(branches)} branches")
    return redirect(url_for("flows.preview", slug=slug))


# ------------------------------------------------------------------ Previous Mail & Format: analyze -> review -> confirm
@bp.route("/previous/analyze", methods=["POST"])
@login_required
def previous_analyze():
    if not can_access(g.user, FLOWS["previous"]["module_id"]):
        abort(403)
    g.active_module = "previous_mail"
    back = redirect(url_for("flows.previous_index"))
    data_file, eml_file = request.files.get("data_file"), request.files.get("eml_file")
    if not _ext_ok(data_file, EXCEL_EXT + (".csv",)):
        flash("Naya data sheet (.xls / .xlsx / .csv) upload karna zaroori hai.", "error")
        return back
    path = _save_upload(data_file, "previous_data")
    try:
        if eml_file and eml_file.filename:
            old = previous_mail.parse_eml_bytes(eml_file.read())
        else:
            old = previous_mail.parse_manual_fields(*(request.form.get(k, "") for k in
                                                      ("old_to", "old_cc", "old_bcc", "old_subject", "old_body")))
            if not old["subject"] and not old["body"]:
                flash("Purani mail ka .eml upload karein YA subject/body manually likhein.", "error")
                return back
        df = previous_mail.parse_new_data(path)
    except Exception as e:  # noqa: BLE001
        flash(f"File padhne me dikkat: {e}", "error")
        return back
    columns = list(df.columns)
    if not columns or df.empty:
        flash("Data sheet me koi column/row nahi mila.", "error")
        return back
    sample = {c: ("" if pd.isna(df.iloc[0][c]) else df.iloc[0][c]) for c in columns}
    res = ai.extract_template(old["subject"], old["body"], sample, columns)
    ws().blob_put("previous_draft", dict(
        old_mail=old, data_path=path, columns=columns, sample_row=sample, subject_template=res["subject_template"],
        body_template=res["body_template"], ai_confidence=res["confidence"], ai_notes=res["notes"],
        key_col=next((c for c in columns if "branch" in c.lower()), columns[0])))
    return redirect(url_for("flows.previous_review"))


@bp.route("/previous/review")
@login_required
def previous_review():
    if not can_access(g.user, FLOWS["previous"]["module_id"]):
        abort(403)
    g.active_module = "previous_mail"
    draft = ws().blob_get("previous_draft")
    if not draft:
        return redirect(url_for("flows.previous_index"))
    return render_template("flows/review.html", draft=draft, cfg=FLOWS["previous"], slug="previous")


@bp.route("/previous/confirm", methods=["POST"])
@login_required
def previous_confirm():
    if not can_access(g.user, FLOWS["previous"]["module_id"]):
        abort(403)
    g.active_module = "previous_mail"
    draft = ws().blob_get("previous_draft")
    if not draft:
        return redirect(url_for("flows.previous_index"))
    subj_t = request.form.get("subject_template", draft["subject_template"])
    body_t = request.form.get("body_template", draft["body_template"])
    key_col = request.form.get("key_col", draft["key_col"])
    to, cc, bcc = (request.form.get(k, draft["old_mail"].get(k, "")) for k in ("to", "cc", "bcc"))
    try:
        df = previous_mail.parse_new_data(draft["data_path"])
    except Exception as e:  # noqa: BLE001
        flash(f"Data sheet dobara nahi padh paye: {e}", "error")
        return redirect(url_for("flows.previous_index"))
    if key_col not in df.columns:
        flash(f"Column '{key_col}' data sheet me nahi mila.", "error")
        return redirect(url_for("flows.previous_review"))
    branches = {}
    for key, rows in previous_mail.group_by_key(df, key_col).items():
        subject = previous_mail.render_template(subj_t, rows[0])
        body = previous_mail.render_template(body_t, rows[0])
        if len(rows) > 1:
            body += "\n\n---\nIs group ke saare rows:\n" + previous_mail.render_rows_table_text(rows, draft["columns"])
        branches[key] = dict(branch_code=key, key=key, columns=draft["columns"], rows=rows, subject=subject, body=body,
                             email=to, cc=cc, bcc=bcc, contact_name="", ai_status="pending", ai_reason="")
    fps = {k: fingerprint("previous", k, b["email"], b["subject"] + b["body"]) for k, b in branches.items()}
    flow_for("previous").load(branches, os.path.basename(draft["data_path"]), fps)
    return redirect(url_for("flows.preview", slug="previous"))


# ------------------------------------------------------------------ JSON API (all answers are JSON)
@bp.route("/<slug>/api/status")
@flow_view
def api_status(slug):
    rows, counts = rows_for(slug, flow_for(slug))
    return jsonify(ok=True, counts=counts, rows={r["code"]: {k: r[k] for k in ("status", "error", "attempts", "review", "reason")}
                                                 for r in rows})


@bp.route("/<slug>/api/confirm", methods=["POST"])
@flow_view
def api_confirm(slug):
    selected = (request.get_json(silent=True) or {}).get("selected", [])
    flow = flow_for(slug)
    flow.confirm([str(c) for c in selected])
    return jsonify(ok=True, counts=flow.counts())


@bp.route("/<slug>/api/mail/<code>")
@flow_view
def api_mail(slug, code):
    _, branch = _json_or_400(slug, code)
    m = builders.build_mail(slug, code, branch, _from_name())
    return jsonify(ok=True, subject=m["subject"], html=m.get("html_body") or "", text=m["body"],
                   attachment=m.get("attachment_name") if m.get("attachment_bytes") else "")


@bp.route("/<slug>/api/ai_check/<code>", methods=["POST"])
@flow_view
def api_ai_check(slug, code):
    flow, branch = _json_or_400(slug, code)
    email = ((request.get_json(silent=True) or {}).get("email") or branch.get("email") or "").strip()
    if not email:
        res = {"status": "missing", "reason": "Is branch ke liye email nahi mila — manually dalein."}
    else:
        n, sample = _summary(slug, branch)
        res = ai.run_check(ai.check_prompt(FLOWS[slug]["ai_label"], code, _title(slug, code, branch), branch.get("region"),
                                           email, branch.get("contact_name"), branch.get("designation"), n,
                                           (branch.get("grs") or branch.get("bills") or branch.get("rows") or [])[:5]))
    flow.set_fields(code, ai_status=res["status"], ai_reason=res["reason"])
    return jsonify(ok=True, **res)


@bp.route("/<slug>/api/ai_fix/<code>", methods=["POST"])
@flow_view
def api_ai_fix(slug, code):
    """Best-effort auto-fix of the recipient: missing -> directory lookup, typo'd domain -> closest known domain."""
    if slug == "previous":
        abort(404)
    flow, branch = _json_or_400(slug, code)
    directory = directories.load()
    current = ((request.get_json(silent=True) or {}).get("email") or branch.get("email") or "").strip()
    new, notes = current, []
    if not current:
        emails, names = directory_parser.pick_branch_role_contacts(directory, code)
        if emails:
            new = ", ".join(emails)
            branch["contact_name"] = "; ".join(names)
            notes.append("Email missing thi — directory se role contacts (Incharge/Billing/Delivery/DBP) dobara fetch kiye.")
        else:
            single, name, desig = directory_parser.pick_branch_email(directory, code)
            if single:
                new = single
                branch.update(contact_name=name, designation=desig)
                notes.append("Email missing thi — directory se fallback contact fetch kiya.")
    else:
        fixed, fnotes = emailfix.autofix(current, directory)
        if fixed:
            new, notes = fixed, fnotes + ["Email formatting/typo clean-up ki gayi."]
    if new == current and not notes:
        return jsonify(ok=True, status="unresolved", email=current,
                       reason="Auto-fix ke liye kuch nahi mila (directory me match ya close domain nahi mila) — email manually check karein.")
    flow.set_fields(code, email=new, contact_name=branch.get("contact_name", ""), designation=branch.get("designation", ""))
    n, _ = _summary(slug, branch)
    res = ai.run_check(ai.check_prompt(FLOWS[slug]["ai_label"], code, _title(slug, code, branch), branch.get("region"), new,
                                       branch.get("contact_name"), branch.get("designation"), n,
                                       (branch.get("grs") or branch.get("bills") or [])[:5]))
    flow.set_fields(code, ai_status=res["status"], ai_reason=res["reason"])
    return jsonify(ok=True, status=res["status"], reason=res["reason"], email=new, notes=notes)


@bp.route("/<slug>/api/review/<code>", methods=["POST"])
@flow_view
def api_review(slug, code):
    """Human 'Reviewed' gate - the manual alternative to the AI check (send-all only takes reviewed rows)."""
    flow, branch = _json_or_400(slug, code)
    if not (request.get_json(silent=True) or {}).get("email", branch.get("email")):
        return jsonify(ok=False, error="Pehle recipient email daalein."), 400
    flow.set_fields(code, ai_status="manual_ok", ai_reason=f"Reviewed by {g.user['email']}")
    return jsonify(ok=True, status="manual_ok")


@bp.route("/<slug>/api/review_all", methods=["POST"])
@flow_view
def api_review_all(slug):
    flow = flow_for(slug)
    items = (request.get_json(silent=True) or {}).get("items", {})
    n = 0
    for code, b in flow.branches().items():
        email = (items.get(code) or {}).get("email", b.get("email"))
        if email and b.get("ai_status") not in REVIEW_OK:
            flow.set_fields(code, ai_status="manual_ok", ai_reason=f"Reviewed by {g.user['email']}")
            n += 1
    return jsonify(ok=True, marked=n)


@bp.route("/<slug>/api/bulk_cc", methods=["POST"])
@flow_view
def api_bulk_cc(slug):
    """One CC / BCC for every row at once (added to what a row has, or replacing it); optionally remembered as the
    default CC / BCC of the next uploads of this tool. SENT / SENDING rows are never touched."""
    if slug == "previous":
        abort(404)
    d = request.get_json(silent=True) or {}
    try:
        cc, bcc = builders.parse_recipients(d.get("cc", "")), builders.parse_recipients(d.get("bcc", ""))
    except ValueError as e:
        return jsonify(ok=False, error=str(e)), 400
    replace, save = bool(d.get("replace")), bool(d.get("save_default"))
    if not (cc or bcc or replace or save):
        return jsonify(ok=False, error="CC ya BCC me kam se kam ek email daalein."), 400
    changed = flow_for(slug).bulk_set_cc(cc, bcc, replace)
    if save:
        ws().blob_put(f"cc_default_{slug}", {"cc": cc, "bcc": bcc})
    store().add_audit(g.user["email"], f"flow:{slug}:bulk_cc", f"{len(changed)} rows{' + saved as default' if save else ''}")
    return jsonify(ok=True, updated=len(changed), rows=changed, saved_default=save)


def _apply_recipients(flow, items):
    """Persist the To/CC/BCC the user typed into the table (they are part of what is sent)."""
    for code, v in (items or {}).items():
        if code in flow.branches() and isinstance(v, dict):
            flow.set_fields(code, email=str(v.get("email", ""))[:3000], cc=str(v.get("cc", ""))[:3000], bcc=str(v.get("bcc", ""))[:3000])


def _wants_old_recipients(slug, d, via, test):
    """Bill mail only, real Thunderbird sends only: the extension may take To / CC from the old mails in the user's Bill Mail folder."""
    return slug == "bill" and via == "tb" and not test and bool(d.get("match_old"))


def _dispatch(slug, flow, code, mail, via, test, match_old=False):
    """Send ONE mail. Real sends move the row through SENDING -> SENT/FAILED; test sends never touch row state."""
    if via == "smtp":
        cfg = mailcfg.saved(current_app.config, g.user)
        if cfg is None or not cfg.is_complete():
            raise RuntimeError("SMTP settings save nahi hain - Settings me bharein, ya Thunderbird se bhejein.")
        res = mail_sender.send_batch(cfg, [mail])[0]
        if res["status"] == "PARTIAL":            # some recipients got it: retrying would send it to them again
            warning = res.get("error") or "Kuch recipients server ne reject kiye."
            if not test:
                flow.mark_sent(code, note=warning)
            return {"status": "sent", "warning": warning}
        if res["status"] != "SENT":
            raise RuntimeError(res.get("error") or res["status"])
        if not test:
            flow.mark_sent(code)
        return {"status": "sent"}
    batch = f"{slug}-{'test-' if test else ''}{datetime.now().strftime('%Y%m%d%H%M%S')}"
    mail["match_old"] = bool(match_old and not test)
    job = bq.enqueue_send(g.user["email"], mail, batch, "")
    if not test:
        flow.mark_sending(code, job)
    return {"status": "queued_thunderbird", "job_id": job}


@bp.route("/<slug>/api/send/<code>", methods=["POST"])
@flow_view
def api_send(slug, code):
    flow, branch = _json_or_400(slug, code)
    d = request.get_json(silent=True) or {}
    via, test = d.get("via", "tb"), bool(d.get("test"))
    test_to = builders.parse_recipients(d.get("test_to", "")) if test else None
    if test and not test_to:
        return jsonify(ok=False, error="Test mode me test email address zaroori hai."), 400
    op = flow.ops().get(code, {})
    if op.get("status") == "SENT" and not test:
        return jsonify(ok=True, status="already_sent", detail="Ye mail pehle hi bheji ja chuki hai — dobara nahi bheji jayegi.")
    flow.set_fields(code, email=d.get("email", branch.get("email", "")), cc=d.get("cc", ""), bcc=d.get("bcc", ""))
    try:
        mail = _mail(slug, code, branch, d.get("email", branch.get("email", "")), d.get("cc", ""), d.get("bcc", ""), test_to)
    except ValueError as e:
        return jsonify(ok=False, error=str(e)), 400
    if not test:
        flow.refresh_from_bridge()                # a finished Thunderbird job frees / completes the row first
        if not flow.claim_for_send(code):
            if flow.ops().get(code, {}).get("status") == "SENT":
                return jsonify(ok=True, status="already_sent", detail="Ye mail pehle hi bheji ja chuki hai — dobara nahi bheji jayegi.")
            return jsonify(ok=False, error="Ye mail abhi bheji ja rahi hai (SENDING) — pehle uska result aane dein, dobara na bhejein."), 409
    try:
        out = _dispatch(slug, flow, code, mail, via, test, _wants_old_recipients(slug, d, via, test))
    except Exception as e:  # noqa: BLE001
        if not test:
            flow.mark_failed(code, e)
        return jsonify(ok=False, error=str(e)), 400 if isinstance(e, ValueError) else 500
    store().add_audit(g.user["email"], f"flow:{slug}:send", f"{code} via {via}{' TEST' if test else ''}")
    return jsonify(ok=True, **out)


@bp.route("/<slug>/api/send_all", methods=["POST"])
@flow_view
def api_send_all(slug):
    """Sends every QUEUED + reviewed row that has a recipient. Test mode sends to the test address and changes nothing."""
    flow = flow_for(slug)
    d = request.get_json(silent=True) or {}
    via, test = d.get("via", "tb"), bool(d.get("test"))
    test_to = builders.parse_recipients(d.get("test_to", "")) if test else None
    if test and not test_to:
        return jsonify(ok=False, error="Test mode me test email address zaroori hai."), 400
    _apply_recipients(flow, d.get("items"))
    branches, ops = flow.branches(), flow.refresh_from_bridge()
    todo = [c for c, b in branches.items() if ops.get(c, {}).get("status") == "QUEUED" and b.get("ai_status") in REVIEW_OK
            and (b.get("email") or "").strip()]
    skipped = [c for c, b in branches.items() if ops.get(c, {}).get("status") == "QUEUED" and c not in todo]
    if not todo:
        return jsonify(ok=False, error="Bhejne ke liye koi QUEUED + reviewed row nahi (recipient email aur 'Reviewed' zaroori hai).",
                       skipped=skipped), 400
    if via == "smtp" and len(todo) > MAX_SMTP:
        return jsonify(ok=False, error=f"SMTP se ek baar me max {MAX_SMTP} mails. Thunderbird se bhejein."), 400
    results = {"sent": 0, "queued": 0, "failed": 0, "errors": {}, "warnings": {}}
    for code in todo:
        b = branches[code]
        try:
            mail = _mail(slug, code, b, b.get("email", ""), b.get("cc", ""), b.get("bcc", ""), test_to)
            if not test and not flow.claim_for_send(code):      # another click / tab is already sending this row
                skipped.append(code)
                continue
            out = _dispatch(slug, flow, code, mail, via, test, _wants_old_recipients(slug, d, via, test))
            results["queued" if out["status"] == "queued_thunderbird" else "sent"] += 1
            if out.get("warning"):
                results["warnings"][code] = out["warning"]
        except Exception as e:  # noqa: BLE001
            results["failed"] += 1
            results["errors"][code] = str(e)
            if not test:
                flow.mark_failed(code, e)
    store().add_audit(g.user["email"], f"flow:{slug}:send_all",
                      f"{len(todo)} rows via {via}{' TEST' if test else ''}: {results['sent'] + results['queued']} ok, {results['failed']} failed")
    return jsonify(ok=True, skipped=skipped, **results)


@bp.route("/<slug>/api/retry_failed", methods=["POST"])
@flow_view
def api_retry_failed(slug):
    return jsonify(ok=True, retried=flow_for(slug).retry_failed())


# ---- Previous Mail: look up the old recipients in the user's own Thunderbird Sent folder
@bp.route("/previous/api/find/<code>", methods=["POST"])
@login_required
def api_find(code):
    if not can_access(g.user, FLOWS["previous"]["module_id"]):
        abort(403)
    branch = flow_for("previous").branches().get(code)
    if not branch:
        abort(404)
    names = list(dict.fromkeys(str(v) for r in branch["rows"] for k, v in r.items() if "party" in k.lower() and v))
    bills = list(dict.fromkeys(str(v) for r in branch["rows"] for k, v in r.items() if "bill" in k.lower() and v))
    job = bq.enqueue_job(g.user["email"], "match", dict(branch_code=branch["key"], branch_name=branch["key"], party_names=names,
                                                       bill_nos=bills, subject=branch.get("subject", "")),
                         batch="previous-match", label=code)
    return jsonify(ok=True, job_id=job)


@bp.route("/previous/api/find_result/<int:job_id>")
@login_required
def api_find_result(job_id):
    job = bq.get_job(g.user["email"], job_id)
    if not job or job["job_type"] != "match":
        abort(404)
    prof = ((job["result"] or {}).get("profile") or {}) if job["status"] == "DONE" else {}
    return jsonify(ok=True, status=job["status"], error=job["error"], profile=prof)


# ---- sent / queued history (this user's Thunderbird bridge jobs)
@bp.route("/history")
@login_required
def history():
    g.active_module = None
    return render_template("flows/history.html", jobs=bq.recent(g.user["email"], 60))
