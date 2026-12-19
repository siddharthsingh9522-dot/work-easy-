"""Audit sheet (freight / rate-card issues) -> one mail per RECIPIENT branch (the "Audit Mail" workflow).

The sheet is the audit team's export: CN_BRANCH_CODE, CN_CN_NO, CN_CN_DATE ... CN_ENTER_BY ... CN_BILL_NO and, after those,
the audit's own columns (ERROR TYPE, ERROR, FLAG ...).  Underscores / dots / spaces in a header are treated alike, the header
row is found automatically and every column up to CN_BILL_NO is kept for the table of a multi-docket mail.

Who gets a mail
---------------
* The branch of a docket is CN_BRANCH_CODE.  A PDA branch (RP / BC / PDA - by the directory's PDA sheet or by its name) is
  mailed through its CONTROLLING branch (branch_find.xlsx):  5123 ETAWAH RP -> 1809.  A branch that has no contact in the
  directory at all is mailed through its controlling branch as well.  Every other branch gets its own mail.
* Dockets are grouped by the branch that is mailed, so a controlling branch gets ONE mail for its own dockets + its PDAs'.
* To = every BOOKING person of that branch + its BRANCH INCHARGE / MANAGER + the person in CN_ENTER_BY (employee code ->
  the directory's EMP.CODE column), each address once.

branches = {
    "1809": {"branch_code": "1809", "branch_name_sheet": "ETAWAH-UP", "columns": [...], "source_codes": ["5123"],
             "grs": [{"cn": ..., "branch_code": "5123", "enter_by": "5123", ..., "cells": [...]}],   # shared shape with FTL / TBB
             "email": "a@x, b@x", "contact_name": "NAME (BOOKING) [Booking]; ...", "designation": "<routing note>",
             "signature": "..."}
}
"""
import re

import pandas as pd

from . import directory_parser
from .directory_parser import INCHARGE_KEYWORDS, _person_emails, _safe_branch_code
from .ftl_parser import cell_text, norm

HEADER_SCAN_ROWS = 30

FIELD_HEADERS = {
    "branch_code": ["CN BRANCH CODE", "BRANCH CODE", "B CODE", "BCODE"],
    "cn": ["CN CN NO", "CN NO", "CN NUMBER", "CN", "DOCKET NO", "GR NO"],
    "cn_date": ["CN CN DATE", "CN DATE"],
    "from_name": ["FROM NAME"],
    "to_name": ["TO NAME"],
    "party_name": ["PARTY NAME"],
    "enter_by": ["CN ENTER BY", "ENTER BY", "ENTERED BY"],
    "actual_weight": ["ACTUAL WEIGHT"],
    "charged_weight": ["T WGT", "CHARGED WEIGHT", "TOTAL WEIGHT"],
    "packages": ["T PKG NO", "TOTAL PACKAGES", "PACKAGES", "PKG NO"],
    "rate": ["CN RATE PER KG", "RATE PER UNIT"],
    "unit": ["CN RATE UNIT", "RATE UNIT", "UNIT TYPE"],
    "freight": ["CN RATE PER KG A", "FREIGHT AMOUNT"],
    "freight_calc": ["RATE CALULATE", "RATE CALCULATE"],
}
REQUIRED = ("branch_code", "cn")
LAST_TABLE_COLUMN = "CN BILL NO"                        # the mail table ends here (as in the audit team's own mails)
INTERNAL_COLUMNS = {"ERROR TYPE", "ERROR", "FLAG", "FROM ZONE SOURCE", "TO ZONE SOURCE", "RATE CARD SHORTFALL"}
PDA_NAME = re.compile(r"\b(RP|BC|PDA)\s*$", re.I)       # 'ETAWAH RP', 'MADHOSINGH BAZAR BC', 'CHINHAT -1 PDA'


def _blank(v) -> bool:
    return v is None or (not isinstance(v, str) and pd.isna(v)) or (isinstance(v, str) and not v.strip())


def _txt(v) -> str:
    return "" if _blank(v) else str(v).replace("\xa0", " ").strip()


def _map_columns(row_values):
    headers = [norm(v) for v in row_values]
    found = {}
    for field, names in FIELD_HEADERS.items():
        for name in names:
            if name in headers:
                found[field] = headers.index(name)
                break
    return found


def _find_header(raw):
    for r in range(min(HEADER_SCAN_ROWS, len(raw))):
        found = _map_columns(list(raw.iloc[r]))
        if all(f in found for f in REQUIRED):
            return r, found
    return None, {}


def _num(text):
    try:
        return float(str(text).replace(",", "").replace("₹", "").strip())
    except ValueError:
        return None


# ------------------------------------------------------------------ the sheet -> dockets
def read_dockets(path, sheet_name=0):
    """-> (dockets, columns, stats).  A docket is one valid row: unique CN, with a branch code."""
    try:
        raw = pd.read_excel(path, sheet_name=sheet_name, header=None, dtype=object)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"Audit sheet read nahi ho paayi: {exc}") from exc
    hdr, idx = _find_header(raw)
    if hdr is None:
        raise ValueError("Audit sheet me 'CN_BRANCH_CODE' aur 'CN_CN_NO' wale columns nahi mile - "
                         "header row check karein (pehli 30 rows me hona chahiye).")
    all_ids = [i for i in range(raw.shape[1]) if cell_text(raw.iat[hdr, i])]
    heads = [cell_text(raw.iat[hdr, i]) for i in all_ids]
    normed = [norm(h) for h in heads]
    cut = normed.index(LAST_TABLE_COLUMN) + 1 if LAST_TABLE_COLUMN in normed else len(normed)
    keep = [k for k in range(cut) if normed[k] not in INTERNAL_COLUMNS]
    col_ids, columns = [all_ids[k] for k in keep], [heads[k] for k in keep]

    def val(row, field):
        return cell_text(row.iloc[idx[field]]) if field in idx else ""

    stats = dict(rows=0, kept=0, blank_cn=0, duplicates=0, no_branch=0)
    dockets, seen = [], set()
    for r in range(hdr + 1, len(raw)):
        row = raw.iloc[r]
        if all(_blank(v) for v in row):
            continue
        bc = "" if _blank(row.iloc[idx["branch_code"]]) else _safe_branch_code(row.iloc[idx["branch_code"]])
        if norm(bc) in FIELD_HEADERS["branch_code"]:
            continue                                             # header repeated on a new page of the export
        stats["rows"] += 1
        if not bc:
            stats["no_branch"] += 1
            continue
        cn = val(row, "cn")
        if not cn:
            stats["blank_cn"] += 1
            continue
        if cn in seen:
            stats["duplicates"] += 1
            continue
        seen.add(cn)
        unit = val(row, "unit")
        freight = val(row, "freight") or val(row, "freight_calc")
        if not freight and unit.upper().startswith("P"):          # no freight column: packages x rate
            pk, rt = _num(val(row, "packages")), _num(val(row, "rate"))
            freight = f"{pk * rt:.2f}" if pk is not None and rt is not None else ""
        dockets.append(dict(
            cn=cn, branch_code=bc, cn_date=val(row, "cn_date"), from_name=val(row, "from_name"), to_name=val(row, "to_name"),
            party_name=val(row, "party_name"), enter_by=val(row, "enter_by"), actual_weight=val(row, "actual_weight"),
            charged_weight=val(row, "charged_weight"), packages=val(row, "packages"), unit=unit, rate=val(row, "rate"),
            freight=freight, cells=[cell_text(row.iloc[i]) for i in col_ids]))
        stats["kept"] += 1
    return dockets, columns, stats


# ------------------------------------------------------------------ who is mailed
def has_contacts(directory, code) -> bool:
    return any(_person_emails(e) for e in directory.get(str(code), []))


def route_branch(code, directory, mapping, pda_codes, name_hint=""):
    """-> (branch that gets the mail, why-note or '').  Only PDA branches / branches with no directory contact move."""
    info = mapping.get(code) or {}
    ctrl = info.get("controlling") or ""
    if not ctrl or ctrl == code:
        return code, ""
    name = info.get("name") or name_hint
    if code in pda_codes or PDA_NAME.search(name or ""):
        return ctrl, f"PDA {code} {name}".strip()
    if not has_contacts(directory, code):
        return ctrl, f"{code} {name} (directory me contact nahi)".strip()
    return code, ""


def _entries(directory, code):
    return directory.get(str(code), [])


def _label(entry, role):
    name = _txt(entry.get("name")) or "-"
    desig = _txt(entry.get("designation"))
    return f"{name} ({desig}) [{role}]" if desig else f"{name} [{role}]"


def booking_entries(directory, code):
    return [e for e in _entries(directory, code) if _person_emails(e) and "BOOK" in _txt(e.get("designation")).upper()]


def incharge_entries(directory, code):
    return [e for e in _entries(directory, code)
            if _person_emails(e) and any(k in _txt(e.get("designation")).upper() for k in INCHARGE_KEYWORDS)]


def emp_index(directory):
    """{employee code: directory entry} (first one wins) - CN_ENTER_BY holds an employee code."""
    out = {}
    for entries in directory.values():
        for e in entries:
            code = _txt(e.get("emp_code"))
            if code and code not in out:
                out[code] = e
    return out


def attach_recipients(branches, directory):
    emp = emp_index(directory)
    for code, b in branches.items():
        seen, emails, labels = set(), [], []

        def add(entries, role):
            n = 0
            for e in entries:
                added = False
                for em in _person_emails(e):
                    if em.lower() not in seen:
                        seen.add(em.lower())
                        emails.append(em)
                        added = True
                if added:
                    labels.append(_label(e, role))
                    n += 1
            return n

        n_book, n_inch = add(booking_entries(directory, code), "Booking"), add(incharge_entries(directory, code), "Incharge")
        entered, missing = [], []
        for d in b["grs"]:
            c = d["enter_by"]
            if c and c not in entered + missing:
                (entered if c in emp and _person_emails(emp[c]) else missing).append(c)
        n_enter = sum(add([emp[c]], f"Entered by {c}") for c in entered)
        if not emails:                                            # nothing above: the usual single-contact fallback
            email, name, desig = directory_parser.pick_branch_email(directory, code)
            if email:
                emails, labels = [email], [f"{name} ({desig}) [fallback]"]
        notes = []
        if b["routed"]:
            notes.append(f"{', '.join(b['routed'])} → controlling branch {code}")
        notes.append(f"{n_book} booking · {n_inch} incharge · {n_enter} entered-by")
        if not n_book:
            notes.append("booking person directory me nahi")
        if missing:
            notes.append(f"CN_ENTER_BY directory me nahi: {', '.join(missing)}")
        b.update(email=", ".join(emails), contact_name="; ".join(labels), designation=" · ".join(notes))
    return branches


def parse_audit_report(path, directory, mapping, pda_codes, signature="", sheet_name=0):
    """-> (branches, stats).  See the module docstring."""
    dockets, columns, stats = read_dockets(path, sheet_name)
    branches, routed_dockets = {}, 0
    for d in dockets:
        src = d["branch_code"]
        target, why = route_branch(src, directory, mapping, pda_codes, d["from_name"])
        b = branches.get(target)
        if b is None:
            info = mapping.get(target) or {}
            hint = next((_txt(e.get("branch_name")) for e in _entries(directory, target) if _txt(e.get("branch_name"))), "")
            b = branches[target] = dict(branch_code=target, branch_name_sheet=info.get("name") or hint or d["from_name"],
                                        region="", columns=columns, source_codes=[], routed=[], grs=[], signature=signature)
        if src not in b["source_codes"]:
            b["source_codes"].append(src)
        if why and why not in b["routed"]:
            b["routed"].append(why)
        if target != src:
            routed_dockets += 1
        b["grs"].append(d)
    stats.update(branches=len(branches), routed=routed_dockets)
    return attach_recipients(branches, directory), stats
