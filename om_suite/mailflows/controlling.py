"""Branch -> controlling branch master (branch_find.xlsx) and the PDA code list of the directory.

branch_find.xlsx is the output of the Branch Detail Finder:  BRANCH_CODE | BRANCH_NAME | CONTROLLING_BRANCH.
It lives in the masters folder next to directory.xlsx (seeded from dbp/masters_seed, replaceable by the admin in
Directory & Masters) - the Audit Mail uses it to send a PDA branch's mail to its controlling branch.
"""
import os
import threading

import pandas as pd

from dbp import paths

from .directory_parser import _safe_branch_code
from .ftl_parser import norm

NAMES = ("branch_find.xlsx", "branch_find.xls")
_lock = threading.Lock()
_cache = {"map": (None, {}), "pda": (None, set())}

CODE_HEADERS = ("BRANCH CODE", "BCODE", "B CODE")
NAME_HEADERS = ("BRANCH NAME", "NAME")
CTRL_HEADERS = ("CONTROLLING BRANCH", "CONTROLLING BRANCH CODE", "CONTROLLING", "CTRL BRANCH")


def _pick(headers, wanted):
    for w in wanted:
        if w in headers:
            return headers.index(w)
    return None


def parse_mapping(path) -> dict:
    """{branch_code: {"name": ..., "controlling": ...}} from a branch_find style sheet (header row = first row that
    has a branch-code and a controlling-branch column).  Raises ValueError when the sheet is not of that shape."""
    try:
        raw = pd.read_excel(path, header=None, dtype=object)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"Controlling-branch file padh nahi paaye: {exc}") from exc
    for r in range(min(10, len(raw))):
        headers = [norm(v) for v in raw.iloc[r]]
        c_code, c_ctrl = _pick(headers, CODE_HEADERS), _pick(headers, CTRL_HEADERS)
        if c_code is None or c_ctrl is None:
            continue
        c_name = _pick(headers, NAME_HEADERS)
        out = {}
        for i in range(r + 1, len(raw)):
            code = raw.iat[i, c_code]
            if pd.isna(code):
                continue
            code = _safe_branch_code(code)
            ctrl = raw.iat[i, c_ctrl]
            name = raw.iat[i, c_name] if c_name is not None else ""
            out[code] = dict(name="" if pd.isna(name) else str(name).strip(),
                             controlling="" if pd.isna(ctrl) else _safe_branch_code(ctrl))
        return out
    raise ValueError("Controlling-branch file me 'BRANCH_CODE' aur 'CONTROLLING_BRANCH' columns nahi mile.")


def _master_path():
    d = paths.master_dir()
    return next((os.path.join(d, n) for n in NAMES if os.path.exists(os.path.join(d, n))), None)


def load_mapping() -> dict:
    """The saved master (cached by file mtime); {} when there is none / it cannot be read."""
    p = _master_path()
    if not p:
        return {}
    sig = (p, os.stat(p).st_mtime_ns)
    with _lock:
        if _cache["map"][0] != sig:
            try:
                val = parse_mapping(p)
            except ValueError:
                val = {}
            _cache["map"] = (sig, val)
        return _cache["map"][1]


def _directory_path():
    d = paths.master_dir()
    return next((os.path.join(d, n) for n in ("directory.xlsx", "directory.xls") if os.path.exists(os.path.join(d, n))), None)


def pda_codes() -> set:
    """PDA codes listed on the 'PDA' sheet of the directory (that sheet is not part of the branch contacts)."""
    p = _directory_path()
    if not p:
        return set()
    sig = (p, os.stat(p).st_mtime_ns)
    with _lock:
        if _cache["pda"][0] != sig:
            codes = set()
            try:
                df = pd.read_excel(p, sheet_name="PDA", dtype=object)
                col = next((c for c in df.columns if norm(c) == "PDA CODE"), None)
                if col is not None:
                    codes = {_safe_branch_code(v) for v in df[col].dropna()}
            except Exception:  # noqa: BLE001 - no PDA sheet / unreadable: the name-based PDA check still works
                pass
            _cache["pda"] = (sig, codes)
        return _cache["pda"][1]
