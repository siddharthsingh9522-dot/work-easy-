"""Subject / text / HTML of the Audit Mail (freight-rate query sent to a branch on behalf of the audit team).

One docket for the branch -> the single-docket mail (details listed in the mail).
More than one          -> the multi-docket mail (the sheet's own columns as a table).
"""
import html as _html

UNIT_LABELS = {"PKT": "Packet", "PKTS": "Packet", "PACKET": "Packet", "KG": "Kg", "KGS": "Kg", "QTL": "Quintal",
               "TON": "Ton", "MT": "Ton", "CFT": "CFT", "FIX": "Fixed"}

SINGLE_DETAILS = ("CN No.", "Total Weight", "Total Packages", "Unit Type", "Rate Per Unit", "Freight Amount")

MULTI_PARAS = (
    "As per my observation, some dockets have been booked with a lower number of packets but comparatively higher "
    "actual/charged weight.",
    "In these dockets, freight has been calculated on a per-packet basis. Kindly check the applicable Rate Card and verify "
    "whether the freight charged is correct considering the package quantity and actual/charged weight.",
    "If the applied freight is correct as per the Rate Card, kindly confirm the same.",
    "If the freight is incorrect, please confirm the correct applicable rate and arrange to get the freight corrected through "
    "the concerned team as per the Rate Card.",
    "Kindly check the attached docket details and provide your confirmation at the earliest so that the Audit queries can be "
    "resolved.",
)


def _num(text):
    try:
        return float(str(text).replace(",", "").replace("₹", "").strip())
    except ValueError:
        return None


def money(text) -> str:
    n = _num(text)
    return f"₹{n:.2f}" if n is not None else (str(text).strip() or "-")


def weight(text) -> str:
    n = _num(text)
    return f"{n:.2f} KG" if n is not None else (str(text).strip() or "-")


def count(text) -> str:
    n = _num(text)
    if n is None:
        return str(text).strip() or "-"
    return str(int(n)) if n.is_integer() else f"{n:g}"


def unit_label(text) -> str:
    raw = str(text or "").strip()
    return UNIT_LABELS.get(raw.upper(), raw.title()) if raw else "Unit"


def _docs(branch):
    return branch.get("grs", [])


def is_single(branch) -> bool:
    return len(_docs(branch)) == 1


def subject(branch) -> str:
    cns = [d["cn"] for d in _docs(branch)]
    if len(cns) == 1:
        return f"Audit Query - Freight Rate Confirmation - CN {cns[0]}"
    return f"Audit Query - Freight Rate Confirmation - CN {cns[0]}/{cns[-1]} ({len(cns)} dockets)"


def signature_lines(branch, from_name="") -> list:
    sig = (branch.get("signature") or "").strip()
    if sig:
        return [ln.rstrip() for ln in sig.splitlines()]
    return ["Regards,", from_name or ""]


def single_details(branch):
    """[(label, value)] of the one docket.  A docket booked at a PDA also says so (its mail goes to the controlling branch)."""
    d = _docs(branch)[0]
    rows = [("CN No.", d["cn"]), ("Total Weight", weight(d["charged_weight"])), ("Total Packages", count(d["packages"])),
            ("Unit Type", unit_label(d["unit"])), ("Rate Per Unit", money(d["rate"])), ("Freight Amount", money(d["freight"]))]
    if d["branch_code"] != branch.get("branch_code"):
        rows.insert(1, ("Booking Branch", f"{d['branch_code']} - {d['from_name']}".strip(" -")))
    return rows


def _single_paras(branch):
    d = _docs(branch)[0]
    per = f"{money(d['rate'])} per {unit_label(d['unit'])}"
    return (f"As per the Audit Team's observation, the below-mentioned docket has been booked with a Rate Per Unit of {per}.",
            f"Kindly check and confirm whether the freight rate of {per} has been applied correctly as per the applicable Rate Card.",
            "If the applied rate is correct, please confirm the same. If it is incorrect, kindly advise the correct applicable rate "
            "as per the Rate Card so that the necessary correction can be made.",
            "Your confirmation is required to resolve the Audit Team's query.")


def text(branch, from_name="") -> str:
    sig = "\n".join(signature_lines(branch, from_name))
    if is_single(branch):
        intro, ask, confirm, closing = _single_paras(branch)
        details = "\n".join(f"    {k}: {v}" for k, v in single_details(branch))
        return "\n\n".join(["Dear Sir,", intro, "Docket Details:\n\n" + details, ask, confirm, closing, sig])
    table = "\t".join(branch.get("columns", [])) + "\n" + "\n".join("\t".join(d.get("cells", [])) for d in _docs(branch))
    return "\n\n".join(["Dear Sir,", *MULTI_PARAS, table, sig])


def _esc(v):
    return _html.escape(str(v or ""))


def html(branch, from_name="") -> str:
    sig = "<br>".join(_esc(ln) for ln in signature_lines(branch, from_name))
    body = "<p>Dear Sir,</p>"
    if is_single(branch):
        intro, ask, confirm, closing = _single_paras(branch)
        items = "".join(f"<li><b>{_esc(k)}:</b> {_esc(v)}</li>" for k, v in single_details(branch))
        body += f"<p>{_esc(intro)}</p><p><b>Docket Details:</b></p><ul>{items}</ul><p>{_esc(ask)}</p><p>{_esc(confirm)}</p><p>{_esc(closing)}</p>"
    else:
        th = "background:#1F4E78;color:#fff;padding:4px 8px;font-size:12px;border:1px solid #999;text-align:center;white-space:nowrap;"
        td = "padding:4px 8px;font-size:12px;border:1px solid #999;text-align:center;white-space:nowrap;"
        head = "".join(f'<th style="{th}">{_esc(c)}</th>' for c in branch.get("columns", []))
        rows = "".join("<tr>" + "".join(f'<td style="{td}">{_esc(v)}</td>' for v in d.get("cells", [])) + "</tr>" for d in _docs(branch))
        table = (f'<div style="overflow-x:auto;margin:8px 0 12px;"><table style="border-collapse:collapse;border:1px solid #999;">'
                 f"<thead><tr>{head}</tr></thead><tbody>{rows}</tbody></table></div>")
        body += "".join(f"<p>{_esc(p)}</p>" for p in MULTI_PARAS) + table
    return f"<html><body style='font-family:Arial,sans-serif;font-size:13px;'>{body}<p>{sig}</p></body></html>"
