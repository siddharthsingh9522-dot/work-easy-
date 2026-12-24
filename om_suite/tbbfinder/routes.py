"""TBB Customer Finder - Phase 3 (no browser).

Searches the OM Sanchar customer portal with direct HTTP POST requests (no Playwright / Chromium),
classifies each billing row as TBB / RTL, notes the KOM, and keeps a party cache + Party Sheet
so the same party is never queried twice.
"""
from __future__ import annotations

import io
import json
import os
import random
import re
import sys
import threading
import time
import webbrowser
from datetime import datetime
from urllib.parse import urlparse

import requests
from flask import Blueprint, abort, current_app, g, jsonify, request, send_file, send_from_directory
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

try:  # use the Windows certificate store (fixes SSL errors behind company proxies); optional
    import truststore
    truststore.inject_into_ssl()
except Exception:
    pass

from core import browser_fetch
from core.auth import module_required
from core.config import Config
from core.security import csrf_token

from . import core

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get('TBB_DATA_DIR') or os.path.join(str(Config.DATA_DIR), 'tbb')
DEFAULT_URL = os.environ.get('TBB_PORTAL_URL') or 'https://scmomsanchar.omlogistics.co.in/oracle/query/customer.php?u=39942'
PORT = int(os.environ.get('TBB_PORT', '5055'))
DELAY = float(os.environ.get('TBB_DELAY', '1.5'))           # default gap between live searches (seconds)
BLOCK_WAITS = tuple(float(x) for x in os.environ.get('TBB_BLOCK_WAITS', '5,15,40').split(','))   # waits after HTTP 403/429
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
      'Chrome/124.0 Safari/537.36')
os.makedirs(DATA_DIR, exist_ok=True)

bp = Blueprint('tbb_finder', __name__, url_prefix='/tbb-finder')
WEB = os.path.join(ROOT, 'web')


@bp.before_request
@module_required('tbb_finder')
def _guard():
    """Suite login + tool access. Portal URL / cookie / cache clear are shared by everyone, so admin only."""
    g.active_module = 'tbb_finder'
    if request.method == 'POST' and not request.is_json:
        abort(415)
    if request.method == 'POST' and request.path.endswith(('/api/settings', '/api/cache/clear')) and g.user.get('role') != 'admin':
        return jsonify(ok=False, error='Ye setting sirf admin badal sakta hai'), 403


# ---------------------------------------------------------------- settings --
SETTINGS_PATH = os.path.join(DATA_DIR, 'settings.json')
SETTINGS = {'portal_url': DEFAULT_URL}
COOKIE = {'value': ''}          # kept in memory only - never written to disk
try:
    with open(SETTINGS_PATH, encoding='utf-8') as f:
        SETTINGS.update({k: v for k, v in json.load(f).items() if k == 'portal_url' and v})
except Exception:
    pass


def save_settings():
    with open(SETTINGS_PATH, 'w', encoding='utf-8') as f:
        json.dump({'portal_url': SETTINGS['portal_url']}, f, indent=2)


# ------------------------------------------------------------- party cache --
class PartyCache:
    def __init__(self, path):
        self.path, self.lock = path, threading.RLock()
        self.data = {'version': 1, 'parties': {}}
        try:
            with open(path, encoding='utf-8') as f:
                loaded = json.load(f)
            if isinstance(loaded.get('parties'), dict):
                self.data = loaded
        except FileNotFoundError:
            pass
        except Exception:
            try:
                os.replace(path, path + '.bad')       # keep a corrupt file for inspection, start fresh
            except OSError:
                pass

    def get(self, key):
        with self.lock:
            return self.data['parties'].get(key)

    def put(self, key, search_name, records):
        with self.lock:
            self.data['parties'][key] = {'search_name': search_name, 'checked_at': datetime.now().isoformat(timespec='seconds'),
                                         'records': records}

    def parties(self):
        with self.lock:
            return dict(self.data['parties'])

    def count(self):
        with self.lock:
            return len(self.data['parties'])

    def clear(self):
        with self.lock:
            self.data['parties'] = {}
        self.save()

    def save(self):
        with self.lock:
            tmp = self.path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(self.data, f, ensure_ascii=False)
            os.replace(tmp, self.path)


CACHE = PartyCache(os.path.join(DATA_DIR, 'party_cache.json'))


# ----------------------------------------------------------- portal client --
class PortalError(Exception):
    """Network / HTTP problem."""


class PortalAuthError(PortalError):
    """Portal returned a login page (or HTTP 401) instead of the search form."""


class PortalBlocked(PortalError):
    """HTTP 403 / 429: the portal (or its firewall) refuses / throttles requests.
    This is NOT a login problem and usually clears after a short wait, so the job retries with back-off."""


class _Stopped(Exception):
    """User pressed Stop."""


def _page_text(r):
    return re.sub(r'\s+', ' ', re.sub(r'(?is)<(script|style).*?</\1>|<[^>]+>', ' ', r.text or '')).strip()[:160]


def _describe_page(r):
    return f'HTTP {r.status_code}, {r.url}, page: "{_page_text(r)}"'


class PortalClient:
    def __init__(self, url, cookie='', session=None):
        self.url = url
        parts = urlparse(url)
        self.s = session or requests.Session()
        self.s.headers.update({
            'User-Agent': UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9', 'Cache-Control': 'max-age=0', 'Upgrade-Insecure-Requests': '1',
            'Origin': f'{parts.scheme}://{parts.netloc}', 'Referer': url,
            'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-User': '?1'})
        for piece in (cookie or '').replace('\n', ';').split(';'):
            if '=' in piece:
                name, value = piece.split('=', 1)
                self.s.cookies.set(name.strip(), value.strip(), domain=parts.hostname)

    def refresh(self):
        """Open the search page once like a browser does before submitting the form (refreshes cookies)."""
        try:
            self.s.get(self.url, timeout=(10, 60), headers={'Origin': None, 'Referer': None, 'Sec-Fetch-Site': 'none'})
        except requests.RequestException:
            pass

    def search(self, name):
        form = {'cname': name, 'ccode': '', 'lcode': '', 'blcode': '', 'mcode': '', 'custgst': '', 'submit': 'Search'}
        last = None
        for attempt in range(3):
            try:
                r = self.s.post(self.url, data=form, timeout=(10, 90))
            except (requests.ConnectionError, requests.Timeout) as e:
                last = e
            else:
                if r.status_code < 500:
                    break
                last = PortalError(f'HTTP {r.status_code}')
            time.sleep(1.5 * (attempt + 1))
        else:
            raise PortalError(f'Portal tak pahunch nahi paaye ({last})')
        if r.status_code == 401:
            raise PortalAuthError(_describe_page(r))
        if r.status_code in (403, 429):
            raise PortalBlocked(f'HTTP {r.status_code} (portal ne block / rate-limit kiya)')
        if r.status_code != 200:
            raise PortalError(f'HTTP {r.status_code}')
        parsed = core.parse_portal_html(r.content)
        if not parsed['has_form']:
            raise PortalAuthError(_describe_page(r))
        return parsed['records']


# --------------------------------------------------------------------- job --
class Job:
    def __init__(self):
        self.lock = threading.Lock()
        self.reset()

    def reset(self):
        self.status, self.total, self.done = 'idle', 0, 0
        self.live = self.cached = self.failed = 0
        self.current, self.notice, self.message, self.errors = '', '', '', []
        self.auth_needed, self.blocked, self.stop = False, False, False
        self.result = None

    def info(self):
        with self.lock:
            return {'status': self.status, 'total': self.total, 'done': self.done, 'live': self.live, 'cached': self.cached,
                    'failed': self.failed, 'current': self.current, 'notice': self.notice, 'message': self.message,
                    'errors': self.errors[-15:], 'auth_needed': self.auth_needed, 'blocked': self.blocked,
                    'has_result': self.result is not None}


JOB = Job()


def _nap(seconds):
    """Sleep that the Stop button can interrupt. Returns False if Stop was pressed."""
    end = time.time() + seconds
    while True:
        if JOB.stop:
            return False
        left = end - time.time()
        if left <= 0:
            return True
        time.sleep(min(0.25, left))


def _search_with_backoff(client, sname, pace):
    """One party search. HTTP 403 / 429 -> wait, refresh cookies, retry; and slow the whole run down."""
    for attempt in range(len(BLOCK_WAITS) + 1):
        try:
            return client.search(sname.upper())
        except PortalBlocked as e:
            if attempt == len(BLOCK_WAITS):
                raise
            wait = BLOCK_WAITS[attempt]
            pace['delay'] = min(pace['delay'] * 2, 8.0)
            with JOB.lock:
                JOB.notice = (f'{e}. {wait:g}s ruk kar dubara try ({attempt + 1}/{len(BLOCK_WAITS)}); '
                              f'ab har search ke beech {pace["delay"]:g}s ka gap rahega.')
            if not _nap(wait):
                raise _Stopped()
            client.refresh()


BLOCK_MESSAGE = ('Portal baar-baar HTTP 403 Forbidden de raha hai (block / rate-limit). 2-5 minute ruk kar "Start" dubara dabao: '
                 'jo parties ho chuki hain wo cache se aa jayengi, sirf bachi hui search hongi. Agar har search par 403 aa raha ho '
                 'to Cookie paste karke dekho ya portal admin se IP unblock karwao.')


def run_job(rows, options, url, cookie, session=None):
    use_cache = bool(options.get('use_cache', True))
    ignore_inactive = bool(options.get('ignore_inactive', False))
    try:
        delay = float(options['delay']) if options.get('delay') not in (None, '') else DELAY
    except (TypeError, ValueError):
        delay = DELAY
    pace = {'delay': max(0.0, min(delay, 60.0))}
    abort = abort_message = ''
    errors = {}
    try:
        parties = {}
        for r in rows:
            k = core.party_key(r['name'])
            if k and k not in parties:
                parties[k] = core.search_name(r['name'])
        with JOB.lock:
            JOB.total = len(parties)
        client, recs_by_key, source = None, {}, {}
        net_streak = block_streak = 0
        for i, (k, sname) in enumerate(parties.items(), 1):
            if JOB.stop:
                abort = 'user ne Stop kiya'
                break
            JOB.current = sname
            cached = CACHE.get(k) if use_cache else None
            if cached:
                recs_by_key[k], source[k] = cached['records'], 'Cache ' + (cached.get('checked_at') or '')[:10]
                with JOB.lock:
                    JOB.cached += 1
            else:
                if client is None:
                    client = PortalClient(url, cookie, session)
                    client.refresh()
                try:
                    recs = [core.slim_record(x) for x in _search_with_backoff(client, sname, pace)]
                    if recs:                                   # failed / empty searches are never cached
                        CACHE.put(k, sname, recs)
                    recs_by_key[k], source[k] = recs, 'Portal (live)'
                    net_streak = block_streak = 0
                    with JOB.lock:
                        JOB.live += 1
                        JOB.notice = ''
                except _Stopped:
                    abort = 'user ne Stop kiya'
                    break
                except PortalAuthError as e:
                    abort = 'portal login/cookie chahiye'
                    abort_message = 'Portal ne login/session page diya. Cookie paste karke "Save & Test" dabao, phir dubara chalao.'
                    errors[k] = 'Login/session page: ' + str(e)
                    with JOB.lock:
                        JOB.auth_needed = True
                        JOB.failed += 1
                        JOB.errors.append({'name': sname, 'error': errors[k]})
                    break
                except PortalBlocked as e:
                    block_streak += 1
                    errors[k] = f'{e}; {len(BLOCK_WAITS)} retry ke baad bhi nahi chala'
                    with JOB.lock:
                        JOB.failed += 1
                        JOB.errors.append({'name': sname, 'error': errors[k]})
                    if block_streak >= 3:                      # 3 parties in a row blocked: stop hammering the portal
                        abort, abort_message = 'portal block / rate-limit', BLOCK_MESSAGE
                        with JOB.lock:
                            JOB.blocked = True
                        break
                except PortalError as e:
                    net_streak += 1
                    errors[k] = str(e)
                    with JOB.lock:
                        JOB.failed += 1
                        JOB.errors.append({'name': sname, 'error': errors[k]})
                    if net_streak >= 5:
                        abort, abort_message = 'network / VPN problem', 'Lagatar 5 searches fail hue - network / VPN check karo.'
                        break
                if not _nap(pace['delay'] * random.uniform(1.0, 1.4)):      # gentle pacing between live searches
                    abort = 'user ne Stop kiya'
                    break
            with JOB.lock:
                JOB.done = i
            if i % 20 == 0:
                CACHE.save()
        CACHE.save()

        memo, out = {}, []
        for r in rows:
            k, bb = core.party_key(r['name']), core.branch_code(r['branch'])
            if k and k in recs_by_key:
                if (k, bb) not in memo:
                    memo[(k, bb)] = core.classify(recs_by_key[k], k, r['branch'], ignore_inactive)
                c = dict(memo[(k, bb)])
                c['source'] = source[k]
            else:
                c = {'result': 'UNKNOWN', 'tbb_branches': '', 'matched_on': '', 'name_match': '', 'tbb_ccode': '', 'kom': '',
                     'kom_emp': '', 'kom_name': '', 'kom_mobile': '', 'kom_email': '', 'source': '',
                     'note': errors.get(k) or ('Customer name samajh nahi aaya' if not k else f'Search nahi hua ({abort or "error"})')}
            c['label'] = core.LABELS[c['result']]
            out.append(c)
        counts = {x: sum(1 for c in out if c['result'] == x) for x in ('TBB', 'RTL', 'UNKNOWN')}
        write_party_sheet_file()
        with JOB.lock:
            JOB.result = {'rows': out, 'counts': counts, 'parties': len(parties)}
            if abort_message:
                JOB.status, JOB.message = 'error', abort_message
            else:
                JOB.status = 'stopped' if JOB.stop else 'done'
                JOB.message = ('Stopped. ' if JOB.stop else 'Completed. ') + (
                    f'{JOB.live} portal search, {JOB.cached} cache se, {JOB.failed} fail.')
    except Exception as e:                                      # never leave the UI waiting forever
        try:
            CACHE.save()
        except Exception:
            pass
        with JOB.lock:
            JOB.status, JOB.message = 'error', f'Internal error: {e}'
    finally:
        JOB.current = JOB.notice = ''


# ------------------------------------------------------------- party sheet --
SHEET_COLS = [('Party', 'party'), ('Result', 'result'), ('Portal Name', 'portal_name'), ('Customer Code', 'ccode'),
              ('Booking Location', 'booking_location'), ('Acc Loc', 'acc_loc'), ('Bill Loc', 'bill_loc'), ('Type', 'type'),
              ('Cust Status', 'status'), ('GST No', 'gst_no'), ('KOM Emp Code', 'kom_emp'), ('KOM Name', 'kom_name'),
              ('KOM Mobile', 'kom_mobile'), ('KOM Email', 'kom_email'), ('KOM (raw)', 'kom'), ('Last Checked', 'checked_on')]
_ILLEGAL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f]')


def _cell(v):
    v = _ILLEGAL.sub('', str(v if v is not None else ''))
    return "'" + v if v.startswith('=') else v


def build_party_sheet():
    rows = core.party_sheet_rows(CACHE.parties())
    wb = Workbook()
    ws = wb.active
    ws.title = 'Party Sheet'
    ws.append([h for h, _ in SHEET_COLS])
    for r in rows:
        ws.append([_cell(r.get(k, '')) for _, k in SHEET_COLS])
    for c in ws[1]:
        c.font, c.fill = Font(bold=True, color='FFFFFF'), PatternFill('solid', fgColor='14243B')
        c.alignment = Alignment(vertical='center')
    for i, (h, _) in enumerate(SHEET_COLS, 1):
        width = max([len(h)] + [len(str(ws.cell(row=n, column=i).value or '')) for n in range(2, min(ws.max_row, 300) + 1)])
        ws.column_dimensions[get_column_letter(i)].width = min(width + 2, 45)
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = ws.dimensions
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), len(rows)


def write_party_sheet_file():
    try:
        data, _ = build_party_sheet()
        tmp = os.path.join(DATA_DIR, 'party_sheet.xlsx.tmp')
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, os.path.join(DATA_DIR, 'party_sheet.xlsx'))
    except Exception:
        pass                                                    # e.g. file open in Excel - download button still works


# ------------------------------------------------------------------- routes --
@bp.route('/')
def index():
    from flask import render_template
    return render_template('tool_frame.html', title='TBB Customer Finder', src='/tbb-finder/app')


@bp.route('/app')
def tool_page():
    with open(os.path.join(WEB, 'index.html'), encoding='utf-8') as f:
        html = f.read().replace('="/static/', '="/tbb-finder/web/').replace('href="/api/', 'href="/tbb-finder/api/')
    return html.replace('</head>', f'<meta name="csrf-token" content="{csrf_token()}">'
                                  '<script src="/static/js/portal-bridge.js?v=1" defer></script></head>', 1)


@bp.route('/web/<path:name>')
def web_file(name):
    return send_from_directory(WEB, name)


@bp.route('/api/state')
def api_state():
    return jsonify(portal_url=SETTINGS['portal_url'], has_cookie=bool(COOKIE['value']), cache_parties=CACHE.count(), job=JOB.info())


@bp.route('/api/settings', methods=['POST'])
def api_settings():
    body = request.get_json(silent=True) or {}
    url = str(body.get('portal_url') or '').strip()
    if url:
        if not re.match(r'^https?://[^/\s]+', url):
            return jsonify(ok=False, error='Portal URL http:// ya https:// se shuru hona chahiye'), 400
        SETTINGS['portal_url'] = url
        save_settings()
    if body.get('clear_cookie'):
        COOKIE['value'] = ''
    elif str(body.get('cookie') or '').strip():
        c = str(body['cookie']).strip()
        COOKIE['value'] = re.sub(r'^cookie:\s*', '', c, flags=re.I)
    return jsonify(ok=True, has_cookie=bool(COOKIE['value']), portal_url=SETTINGS['portal_url'])


@bp.route('/api/test', methods=['POST'])
def api_test():
    try:
        PortalClient(SETTINGS['portal_url'], COOKIE['value'],
                     browser_fetch.session_for(current_app, g.user['email'])).search('ZZZZQQQ')
        return jsonify(ok=True, message='Portal connected - search form mila' + (' (cookie ke saath).' if COOKIE['value'] else ' (bina login/cookie ke).'))
    except PortalAuthError as e:
        return jsonify(ok=False, auth_needed=True, error='Portal ne login/session page diya. Browser me portal open karke Cookie copy-paste karo. [' + str(e) + ']')
    except PortalBlocked as e:
        return jsonify(ok=False, blocked=True, error=f'Portal ne {e}. Thodi der ruk kar dubara test karo. Agar baar-baar aaye to Cookie paste karo ya portal admin se IP unblock karwao.')
    except PortalError as e:
        return jsonify(ok=False, error=str(e))
    except Exception as e:
        return jsonify(ok=False, error=f'{type(e).__name__}: {e}')


@bp.route('/api/start', methods=['POST'])
def api_start():
    body = request.get_json(silent=True) or {}
    rows = [{'name': str(r.get('name') or '').strip(), 'branch': str(r.get('branch') if r.get('branch') is not None else '').strip()}
            for r in body.get('rows', []) if isinstance(r, dict)]
    if not rows:                                   # rows are never dropped: results stay index-aligned with the upload
        return jsonify(ok=False, error='Koi customer row nahi mili'), 400
    with JOB.lock:
        if JOB.status == 'running':
            return jsonify(ok=False, error='Search already running'), 409
        JOB.reset()
        JOB.status, JOB.message = 'running', ''
    threading.Thread(target=run_job, args=(rows, body.get('options') or {}, SETTINGS['portal_url'], COOKIE['value'],
                                           browser_fetch.session_for(current_app, g.user['email'])), daemon=True).start()
    return jsonify(ok=True)


@bp.route('/api/stop', methods=['POST'])
def api_stop():
    JOB.stop = True
    return jsonify(ok=True)


@bp.route('/api/progress')
def api_progress():
    return jsonify(JOB.info())


@bp.route('/api/result')
def api_result():
    if JOB.result is None:
        return jsonify(ok=False, error='Result abhi ready nahi'), 404
    return jsonify(ok=True, **JOB.result)


@bp.route('/api/party_sheet')
def api_party_sheet():
    rows = core.party_sheet_rows(CACHE.parties())
    return jsonify(ok=True, total=len(rows), rows=rows[:500], columns=[{'h': h, 'k': k} for h, k in SHEET_COLS])


@bp.route('/api/party_sheet.xlsx')
def api_party_sheet_xlsx():
    data, _ = build_party_sheet()
    return send_file(io.BytesIO(data), as_attachment=True, download_name='TBB_Party_Sheet.xlsx',
                     mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')


@bp.route('/api/cache/clear', methods=['POST'])
def api_cache_clear():
    CACHE.clear()
    write_party_sheet_file()
    return jsonify(ok=True)
