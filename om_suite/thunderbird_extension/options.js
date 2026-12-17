const D = {
  apiBase: 'http://127.0.0.1:5000', token: '', username: '', enabled: true, autoSend: false,
  searchDays: 365, matchLimit: 250, pollMinutes: 1, notifyOnJob: true, searchFolders: []
};

let currentSelectedFolders = [];

async function load() {
  const s = { ...D, ...await messenger.storage.local.get(D) };
  for (const k of Object.keys(D)) {
    if (k === 'searchFolders') continue;
    const e = document.getElementById(k);
    if (!e) continue;
    if (e.type === 'checkbox') e.checked = !!s[k]; else e.value = s[k] || '';
  }
  currentSelectedFolders = s.searchFolders || [];
  await refreshFolderList();
}

function flattenWithPath(folder, accountName, parentPath, out) {
  if (!folder) return out;
  const path = parentPath ? parentPath + ' / ' + folder.name : folder.name;
  out.push({ id: folder.id, name: path, accountName });
  for (const child of (folder.subFolders || [])) flattenWithPath(child, accountName, path, out);
  return out;
}

async function listAllFolders() {
  const accounts = await messenger.accounts.list(true);
  const out = [];
  for (const account of accounts) {
    flattenWithPath(account.rootFolder, account.name, '', out);
  }
  return out;
}

async function refreshFolderList() {
  const box = document.getElementById('folderBox');
  box.textContent = 'Loading folders...';
  try {
    const folders = await listAllFolders();
    if (!folders.length) { box.textContent = 'Koi folder nahi mila.'; return; }
    box.innerHTML = '';
    const selectedIds = new Set(currentSelectedFolders.map(f => f.id));
    for (const f of folders) {
      const div = document.createElement('div');
      div.className = 'folder-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.id = f.id;
      cb.dataset.name = f.name;
      cb.dataset.acc = f.accountName;
      cb.checked = selectedIds.has(f.id);
      const label = document.createElement('span');
      label.innerHTML = `${f.name} <span class="acc">(${f.accountName})</span>`;
      div.appendChild(cb);
      div.appendChild(label);
      box.appendChild(div);
    }
    updateSelectedCount();
    box.querySelectorAll('input[type=checkbox]').forEach(cb => cb.onchange = updateSelectedCount);
  } catch (e) {
    box.textContent = 'Folder list load nahi ho payi: ' + e;
  }
}

function updateSelectedCount() {
  const n = document.querySelectorAll('#folderBox input[type=checkbox]:checked').length;
  document.getElementById('selectedCount').textContent =
    n === 0 ? '0 folders selected — default "Sent folder auto-detect" chalega.' : `${n} folder(s) selected.`;
}

function collectSelectedFolders() {
  const out = [];
  document.querySelectorAll('#folderBox input[type=checkbox]:checked').forEach(cb => {
    out.push({ id: cb.dataset.id, name: cb.dataset.name, accountName: cb.dataset.acc });
  });
  return out;
}

async function save() {
  const data = {
    apiBase: document.getElementById('apiBase').value.trim().replace(/\/$/, ''),
    token: document.getElementById('token').value.trim(),
    username: document.getElementById('username').value.trim().toLowerCase(),
    enabled: document.getElementById('enabled').checked,
    autoSend: document.getElementById('autoSend').checked,
    searchDays: Number(document.getElementById('searchDays').value || 365),
    matchLimit: Number(document.getElementById('matchLimit').value || 250),
    pollMinutes: Number(document.getElementById('pollMinutes').value || 1),
    notifyOnJob: document.getElementById('notifyOnJob').checked,
    searchFolders: collectSelectedFolders()
  };
  await messenger.storage.local.set(data);
  await messenger.runtime.sendMessage({ type: 'reschedule' });
  currentSelectedFolders = data.searchFolders;
  status('Saved. (' + data.searchFolders.length + ' search folder(s) configured)');
}

function status(x) { document.getElementById('status').textContent = x; }

async function applyCode() {
  const box = document.getElementById('connStatus');
  const say = t => { box.style.display = 'block'; box.textContent = t; };
  try {
    let raw = document.getElementById('code').value.trim().replace(/-/g, '+').replace(/_/g, '/');
    if (!raw) throw new Error('Pehle connection code paste karo');
    while (raw.length % 4) raw += '=';
    const info = JSON.parse(atob(raw));
    if (!info.url || !info.user || !info.token) throw new Error('Code galat hai');
    const u = new URL(info.url);
    const allowed = await messenger.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] });
    if (!allowed) throw new Error('Permission nahi mili');
    await messenger.storage.local.set({ apiBase: info.url.replace(/\/+$/, ''), username: String(info.user).toLowerCase(),
                                        token: info.token, enabled: true, autoSend: true });
    await messenger.runtime.sendMessage({ type: 'reschedule' });
    await load();
    const r = await messenger.runtime.sendMessage({ type: 'testConnection' });
    say(r && r.ok ? `Connected as ${info.user}. Ab Mail Center se mail bhejo - Thunderbird khula rakho.` : 'Saved, lekin: ' + JSON.stringify(r));
  } catch (e) { say('Connect nahi hua: ' + (e.message || e)); }
}
document.getElementById('apply').onclick = applyCode;
document.getElementById('save').onclick = save;
document.getElementById('refreshFolders').onclick = refreshFolderList;
document.getElementById('test').onclick = async () => { await save(); const r = await messenger.runtime.sendMessage({ type: 'testConnection' }); status(JSON.stringify(r, null, 2)); };
document.getElementById('poll').onclick = async () => { await save(); await messenger.runtime.sendMessage({ type: 'pollNow' }); status('Poll triggered. Check web app status/history.'); };

load();

// ---- CN Query settings (v2.1) ----
const CN_D = { cnApiUrl: 'https://ratecorrect.netlify.app/api/cn/{cn}', cnAccessKey: '', cnLinkify: true, cnPattern: '\\b\\d{12,13}\\b' };
async function loadCn() {
  const s = { ...CN_D, ...await messenger.storage.local.get(CN_D) };
  document.getElementById('cnApiUrl').value = s.cnApiUrl;
  document.getElementById('cnAccessKey').value = s.cnAccessKey;
  document.getElementById('cnPattern').value = s.cnPattern;
  document.getElementById('cnLinkify').checked = !!s.cnLinkify;
}
document.getElementById('saveCn').onclick = async () => {
  const say = t => { document.getElementById('cnStatus').textContent = t; };
  const url = document.getElementById('cnApiUrl').value.trim() || CN_D.cnApiUrl;
  const pat = document.getElementById('cnPattern').value.trim() || CN_D.cnPattern;
  try { new RegExp(pat); } catch (e) { return say('CN pattern (regex) galat hai: ' + e.message); }
  let host;
  try { host = new URL(url.split('{cn}').join('x')).hostname; } catch (e) { return say('API URL galat hai'); }
  if (!/\.netlify\.app$|\.onrender\.com$|^(127\.0\.0\.1|localhost)$/.test(host)) {
    const ok = await messenger.permissions.request({ origins: [`https://${host}/*`, `http://${host}/*`] });
    if (!ok) return say('Is domain ki permission nahi mili');
  }
  await messenger.storage.local.set({
    cnApiUrl: url, cnAccessKey: document.getElementById('cnAccessKey').value.trim(),
    cnLinkify: document.getElementById('cnLinkify').checked, cnPattern: pat
  });
  say('Saved. Naye khole gaye mails me CN numbers clickable honge.');
};
document.getElementById('cnOpen').onclick = () => messenger.tabs.create({ url: messenger.runtime.getURL('cnquery.html') });
loadCn();

// ---- Party Code settings (v2.2) ----
const PT_D = { partyApiUrl: 'https://scmomsanchar.omlogistics.co.in/oracle/query/customer.php?u=39942', partyBl: '', partyLinkify: true, partyPattern: '' };
const ptEl = id => document.getElementById(id);
async function loadPt() {
  const s = { ...PT_D, ...await messenger.storage.local.get(PT_D) };
  ptEl('partyApiUrl').value = s.partyApiUrl;
  ptEl('partyBl').value = s.partyBl;
  ptEl('partyLinkify').checked = !!s.partyLinkify;
  ptEl('partyPattern').value = s.partyPattern;
}
ptEl('savePt').onclick = async () => {
  const say = t => { ptEl('ptStatus').textContent = t; };
  const url = ptEl('partyApiUrl').value.trim() || PT_D.partyApiUrl;
  const pat = ptEl('partyPattern').value.trim();
  if (pat) { try { new RegExp(pat); } catch (e) { return say('Party pattern (regex) galat hai: ' + e.message); } }
  let host;
  try { host = new URL(url).hostname; } catch (e) { return say('URL galat hai'); }
  if (!/\.netlify\.app$|\.onrender\.com$|^(127\.0\.0\.1|localhost)$|^scmomsanchar\.omlogistics\.co\.in$/.test(host)) {
    const ok = await messenger.permissions.request({ origins: [`https://${host}/*`, `http://${host}/*`] });
    if (!ok) return say('Is domain ki permission nahi mili');
  }
  await messenger.storage.local.set({ partyApiUrl: url, partyBl: ptEl('partyBl').value.trim(), partyLinkify: ptEl('partyLinkify').checked, partyPattern: pat });
  say('Saved. Naye khole gaye mails me party codes clickable honge.');
};
ptEl('ptOpen').onclick = () => messenger.tabs.create({ url: messenger.runtime.getURL('cnquery.html') + '?tab=party' });
loadPt();
