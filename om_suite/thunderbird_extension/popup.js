function timeAgo(ts) {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

async function render() {
  const s = await messenger.storage.local.get({
    apiBase: 'http://127.0.0.1:5000', username: '', enabled: false, autoSend: false
  });
  const state = await messenger.runtime.sendMessage({ type: 'getState' }) || {};

  document.getElementById('state').textContent =
    `Web app: ${s.apiBase}\nUser: ${s.username || '(not set)'}\nBridge: ${s.enabled ? 'ON' : 'OFF'}\nAuto-send: ${s.autoSend ? 'ON' : 'OFF'}`;

  const dot = document.getElementById('dot');
  const errBox = document.getElementById('err');
  if (!s.enabled) {
    dot.className = 'dot off';
  } else if (state.connected === true) {
    dot.className = 'dot ok';
  } else if (state.connected === false) {
    dot.className = 'dot bad';
  } else {
    dot.className = 'dot off';
  }

  if (state.lastError) {
    errBox.style.display = 'block';
    errBox.textContent = state.lastError;
  } else {
    errBox.style.display = 'none';
  }

  const bits = [];
  bits.push(`Last check: ${timeAgo(state.lastPollAt)}`);
  if (state.lastOkAt) bits.push(`last success: ${timeAgo(state.lastOkAt)}`);
  if (state.lastCycleSummary) bits.push(state.lastCycleSummary);
  document.getElementById('meta').textContent = bits.join(' · ');
}

document.getElementById('poll').onclick = async () => {
  document.getElementById('state').textContent = 'Syncing...';
  await messenger.runtime.sendMessage({ type: 'pollNow' });
  await render();
};
document.getElementById('options').onclick = () => messenger.runtime.openOptionsPage();

(async () => {
  try {
    const st = await messenger.runtime.sendMessage({ type: 'aud-status' });
    document.getElementById('audLine').textContent = st && !st.error ? ('Bill Audit: ' + (st.enabled ? 'ON (' + st.mode + ')' : 'OFF') + (st.hasKey ? '' : ' - Gemini key nahi') + (st.log && st.log[0] ? ' | last: ' + (st.log[0].status || '') : '')) : '';
  } catch (e) { /* ignore */ }
})();
document.getElementById('audRun').onclick = async () => { const r = await messenger.runtime.sendMessage({ type: 'aud-poll' }); document.getElementById('audLine').textContent = r && r.skipped ? 'Bill Audit: ' + r.skipped : 'Bill Audit: ' + ((r && r.queued) || 0) + ' mail queue me'; };
const cnVal = () => document.getElementById('cnIn').value.trim();
async function openCn() { await messenger.runtime.sendMessage({ type: 'cn-open', cn: cnVal() }); window.close(); }
async function openAuto() { await messenger.runtime.sendMessage({ type: 'cn-auto', q: cnVal() }); window.close(); }
async function openParty() { await messenger.runtime.sendMessage({ type: 'party-open', code: cnVal() }); window.close(); }
document.getElementById('cnGo').onclick = openCn;
document.getElementById('pGo').onclick = openParty;
document.getElementById('cnIn').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const v = cnVal();
  if (!v || /^\d{12,13}$/.test(v)) openCn(); else openAuto();
});

render();
