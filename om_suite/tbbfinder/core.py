"""TBB Customer Finder - core logic.

Pure functions only (no browser, no network): party-name cleaning, portal HTML
parsing, KOM parsing, and the TBB / RTL classification rules.
"""
from __future__ import annotations

import re

from bs4 import BeautifulSoup

LABELS = {
    'TBB': 'TBB CUSTOMER (BOOKED IN RTL)',
    'RTL': 'RTL (PAID / TOPAY PARTY)',
    'UNKNOWN': 'UNKNOWN (VERIFY MANUALLY)',
}

# ----------------------------------------------------------------- names ----
_SUFFIX_TOKENS = {'LTD', 'LIMITED', 'LLP', 'PVT', 'PRIVATE', '(P)'}


def _spaces(s):
    return re.sub(r'\s+', ' ', str('' if s is None else s).replace('\xa0', ' ')).strip()


def strip_legal_suffix(name):
    """'Corona Remedies Pvt. Ltd.' -> 'CORONA REMEDIES' (only trailing suffixes are removed)."""
    s = _spaces(name).upper()
    s = re.sub(r'\b(PVT|PRIVATE)\.?(LTD|LIMITED)\b\.?\s*$', r'\1 \2', s)   # PVT.LTD. -> PVT LTD
    s = re.sub(r'\(P\)\.?(?=LTD|LIMITED)', '(P) ', s)
    tokens = s.split(' ')
    while tokens and tokens[-1].strip('.,;:-') in _SUFFIX_TOKENS:
        tokens.pop()
    out = ' '.join(tokens).strip(' .,;:-')
    return out or s.strip(' .,;:-') or s


def norm_key(name):
    return re.sub(r'[^A-Z0-9]+', ' ', str(name or '').upper()).strip()


def search_name(name):
    """Text that is typed in the portal 'Customer Name' box."""
    return strip_legal_suffix(name)


def party_key(name):
    """Same party => same key, whatever the LTD / PVT LTD / PRIVATE LIMITED spelling."""
    return norm_key(strip_legal_suffix(name))


def name_relation(record_name, key):
    """exact: same party | similar: portal name starts with the key words | other: ignore."""
    rk = norm_key(strip_legal_suffix(record_name))
    if rk == key:
        return 'exact'
    if key and rk.startswith(key + ' '):
        return 'similar'
    return 'other'


def branch_code(v):
    """'1358-KARNL' / 1358 / '1358.0' / '01358' / 'BR-1358' -> '1358'.  'K2 PD' -> '' (not a branch code)."""
    s = str('' if v is None else v).strip()
    m = re.match(r'\d+', s) or re.search(r'(?<![A-Za-z0-9])\d{3,}(?![A-Za-z0-9])', s)
    return str(int(m.group())) if m else ''


# ------------------------------------------------------------------- KOM ----
_KOM_FULL = re.compile(r'^\s*(?P<emp>[A-Za-z0-9]+)\s*-\s*(?P<name>.*?)\s*-\s*(?P<mobile>\d{8,13})\s*-?\s*(?P<email>\S+@\S+)?\s*$')
_EMAIL = re.compile(r'[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+')
_MOBILE = re.compile(r'(?<!\d)\d{10}(?!\d)')


def parse_kom(raw):
    """'34504-SHUBHAM MISHRA-8392927551-shubham.mishra3@olsc.in' -> emp / name / mobile / email."""
    raw = _spaces(raw)
    out = {'raw': raw, 'emp': '', 'name': '', 'mobile': '', 'email': ''}
    if not raw:
        return out
    m = _KOM_FULL.match(raw)
    if m:
        out.update(emp=m.group('emp'), name=m.group('name'), mobile=m.group('mobile'), email=(m.group('email') or '').strip('-'))
        return out
    em = _EMAIL.search(raw)
    mo = _MOBILE.search(raw)
    head, _, rest = raw.partition('-')
    out['emp'] = head.strip() if head.strip().isalnum() else ''
    out['email'] = em.group(0) if em else ''
    out['mobile'] = mo.group(0) if mo else ''
    name = rest
    for part in (out['email'], out['mobile']):
        if part:
            name = name.replace(part, '')
    out['name'] = re.sub(r'\s*-\s*', ' ', name).strip(' -')
    return out


# ----------------------------------------------------------- portal HTML ----
HEADER_KEYS = {
    'CCODE': 'ccode', 'CNAME': 'cname', 'ADDRESS': 'address', 'BOOKINGLOCATION': 'booking_location',
    'ACCLOC': 'acc_loc', 'BILLLOC': 'bill_loc', 'VERIFY': 'verify', 'TYPE': 'type', 'GSTNO': 'gst_no',
    'STATUS': 'status', 'MASTERCODE': 'master_code', 'KOM': 'kom', 'DOCUMENT': 'document',
    'FIRSTBOOKINGDATE': 'first_booking_date', 'VENDORCODE': 'vendor_code',
    'CUSTOMERMOBILENO': 'customer_mobile_no', 'MERGECODE': 'merge_code', 'DELIVERYCODE': 'delivery_code',
    'RETAILTRANSFERDATE': 'retail_transfer_date', 'CONTRATE': 'cont_rate',
    'CUSTOMERENTERBY': 'customer_enter_by', 'CUSTOMERENTERDATE': 'customer_enter_date',
}
DEFAULT_ORDER = ['ccode', 'cname', 'address', 'booking_location', 'acc_loc', 'bill_loc', 'verify', 'type',
                 'gst_no', 'status', 'master_code', 'kom', 'document', 'first_booking_date', 'vendor_code',
                 'customer_mobile_no', 'merge_code', 'delivery_code', 'retail_transfer_date', 'cont_rate',
                 'customer_enter_by', 'customer_enter_date']
KEEP_FIELDS = ('ccode', 'cname', 'address', 'booking_location', 'acc_loc', 'bill_loc', 'verify', 'type',
               'gst_no', 'status', 'master_code', 'kom', 'customer_mobile_no')


def _header_key(text, i):
    hk = HEADER_KEYS.get(re.sub(r'[^A-Z0-9]', '', text.upper()))
    return hk or re.sub(r'[^a-z0-9]+', '_', text.lower()).strip('_') or f'col_{i + 1}'


def parse_portal_html(html):
    """Return {'has_form': bool, 'echo': str|None, 'records': [dict, ...]}.

    Columns are mapped by their <th> header text (falls back to the known 22-column order),
    so a re-ordered / extra column on the portal cannot silently shift the data.
    """
    soup = BeautifulSoup(html, 'html.parser')
    inp = soup.find('input', attrs={'name': 'cname'})
    records = []
    for table in soup.find_all('table'):
        header = None
        for tr in table.find_all('tr'):
            ths = tr.find_all('th', recursive=False)
            tds = tr.find_all('td', recursive=False)
            if ths and not tds:
                header = [_header_key(_spaces(t.get_text(' ', strip=True)), i) for i, t in enumerate(ths)]
                continue
            if len(tds) < 4:
                continue
            cols = header or DEFAULT_ORDER
            cells = [_spaces(td.get_text(' ', strip=True)) for td in tds]
            rec = {(cols[i] if i < len(cols) else f'col_{i + 1}'): v for i, v in enumerate(cells)}
            if rec.get('cname') or rec.get('ccode'):
                rec['row_class'] = ' '.join(tr.get('class', []))
                records.append(rec)
    return {'has_form': inp is not None, 'echo': inp.get('value') if inp is not None else None, 'records': records}


def slim_record(rec):
    return {k: _spaces(rec.get(k, '')) for k in KEEP_FIELDS}


# --------------------------------------------------------- classification ---
_FIELDS = (('Bill Loc', 'bill_loc'), ('Acc Loc', 'acc_loc'), ('Booking Loc', 'booking_location'))


def _is_inactive(rec):
    return _spaces(rec.get('status', '')) not in ('', '1')


def _uniq(items):
    seen, out = set(), []
    for x in items:
        if x and x not in seen:
            seen.add(x)
            out.append(x)
    return out


def classify(records, key, bill_branch, ignore_inactive=False):
    """Decide TBB / RTL / UNKNOWN for one party at one billing branch.

    TBB     : the party has a Type=TBB customer record whose Bill Loc, Acc Loc OR Booking Location
              is the billing branch (BILL_BRANCH_CODE)  -> TBB customer, but the bill/docket is RTL.
    RTL     : party found but no TBB record for that branch (no TBB at all, or only in other branches).
    UNKNOWN : nothing found / names do not match / branch code unreadable -> verify manually.
    """
    bb = branch_code(bill_branch)
    out = {'result': 'UNKNOWN', 'tbb_branches': '', 'matched_on': '', 'name_match': '', 'tbb_ccode': '',
           'kom': '', 'kom_emp': '', 'kom_name': '', 'kom_mobile': '', 'kom_email': '', 'note': ''}
    notes = []
    related = [(r, name_relation(r.get('cname', ''), key)) for r in records]
    ignored = sum(1 for _, rel in related if rel == 'other')
    related = [(r, rel) for r, rel in related if rel != 'other']

    if not bb:
        notes.append('BILL_BRANCH_CODE samajh nahi aaya')
    elif not records:
        notes.append('Portal par record nahi mila')
    elif not related:
        notes.append(f'{len(records)} record mile par party ka naam match nahi hua')
    else:
        tbb = [(r, rel) for r, rel in related if _spaces(r.get('type', '')).upper() == 'TBB']
        pool = [(r, rel) for r, rel in tbb if not (ignore_inactive and _is_inactive(r))]
        out['tbb_branches'] = '; '.join(_uniq(
            [r.get('booking_location', '') + (' (inactive)' if _is_inactive(r) else '') for r, _ in tbb]))
        matches = []
        for r, rel in pool:
            fields = [label for label, k in _FIELDS if branch_code(r.get(k)) == bb]
            if fields:
                matches.append((r, rel, fields))
        if matches:
            matches = [m for m in matches if not _is_inactive(m[0])] or matches      # active records win
            only_inactive = all(_is_inactive(m[0]) for m in matches)
            out['result'] = 'TBB'
            out['matched_on'] = ' + '.join(_uniq([f for _, _, fl in matches for f in fl]))
            out['name_match'] = 'exact' if any(rel == 'exact' for _, rel, _ in matches) else 'similar'
            out['tbb_ccode'] = '; '.join(_uniq([r.get('ccode', '') for r, _, _ in matches]))
            koms = []
            for r, _, _ in matches:
                k = parse_kom(r.get('kom', ''))
                if k['raw'] and all(k['raw'] != x['raw'] for x in koms):
                    koms.append(k)
            out['kom'] = ' | '.join(k['raw'] for k in koms)
            for field in ('emp', 'name', 'mobile', 'email'):
                out['kom_' + field] = '; '.join(_uniq([k[field] for k in koms]))
            if out['name_match'] == 'similar':
                notes.append('Naam exact nahi, similar: ' + ', '.join(_uniq([r.get('cname', '') for r, rel, _ in matches if rel == 'similar'])))
            if only_inactive:
                bad = _uniq([_spaces(r.get('status', '')) for r, _, _ in matches])
                notes.append('TBB record sirf Status=' + '/'.join(bad) + ' (inactive?) par mila - verify')
        else:
            out['result'] = 'RTL'
            if tbb and not pool:
                notes.append('TBB record sirf inactive tha - ignore kiya: ' + out['tbb_branches'])
            elif tbb:
                notes.append('TBB sirf dusri branch me: ' + out['tbb_branches'])
        if ignored:
            notes.append(f'{ignored} record ka naam alag tha - ignore kiya')
    out['note'] = ' | '.join(notes)
    return out


def party_sheet_rows(parties):
    """Rows for the Party Sheet: every TBB record of a party (with KOM); RTL-only parties get one RTL row."""
    rows = []
    for key in sorted(parties):
        p = parties[key]
        recs = [r for r in p.get('records', []) if name_relation(r.get('cname', ''), key) != 'other']
        tbb = [r for r in recs if _spaces(r.get('type', '')).upper() == 'TBB']
        base = {'party': p.get('search_name') or key, 'checked_on': (p.get('checked_at') or '')[:10]}
        if not tbb:
            rows.append({**base, 'result': 'RTL' if recs else 'UNKNOWN', 'portal_name': '', 'ccode': '', 'booking_location': '',
                         'acc_loc': '', 'bill_loc': '', 'type': '', 'status': '', 'gst_no': '', 'kom_emp': '',
                         'kom_name': '', 'kom_mobile': '', 'kom_email': '', 'kom': ''})
            continue
        for r in sorted(tbb, key=lambda x: (branch_code(x.get('booking_location')), x.get('ccode', ''))):
            k = parse_kom(r.get('kom', ''))
            rows.append({**base, 'result': 'TBB', 'portal_name': r.get('cname', ''), 'ccode': r.get('ccode', ''),
                         'booking_location': r.get('booking_location', ''), 'acc_loc': r.get('acc_loc', ''),
                         'bill_loc': r.get('bill_loc', ''), 'type': r.get('type', ''), 'status': r.get('status', ''),
                         'gst_no': r.get('gst_no', ''), 'kom_emp': k['emp'], 'kom_name': k['name'],
                         'kom_mobile': k['mobile'], 'kom_email': k['email'], 'kom': k['raw']})
    return rows
