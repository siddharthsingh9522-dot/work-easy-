(function () {
  var sidebar = document.getElementById('sidebar'), scrim = document.getElementById('scrim'),
      menuBtn = document.getElementById('menuBtn');
  function toggle(open) {
    if (!sidebar) return;
    sidebar.classList.toggle('open', open);
    scrim.classList.toggle('show', open);
  }
  if (menuBtn) menuBtn.addEventListener('click', function () { toggle(!sidebar.classList.contains('open')); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });
  if (scrim) scrim.addEventListener('click', function () { toggle(false); });
  if (sidebar) sidebar.addEventListener('click', function (e) {
    if (e.target.closest('a')) toggle(false);
  });

  // user menu: close on outside click / Esc
  var um = document.getElementById('userMenu');
  document.addEventListener('click', function (e) { if (um && um.open && !um.contains(e.target)) um.open = false; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && um) um.open = false; });

  // confirm dialogs: <button data-confirm="...">
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-confirm]') : null;
    if (b && !window.confirm(b.getAttribute('data-confirm'))) e.preventDefault();
  });

  // forms with data-busy="message": disable buttons + show the message while the server works
  document.addEventListener('submit', function (e) {
    var f = e.target, msg = f.getAttribute && f.getAttribute('data-busy');
    if (!msg) return;
    setTimeout(function () {
      f.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      var note = document.createElement('span'); note.className = 'muted small'; note.style.marginLeft = '.7rem'; note.textContent = msg;
      var last = f.querySelector('button[type=submit]'); if (last && last.parentNode) last.parentNode.appendChild(note);
    }, 0);
  });

  // auto-hide plain success flashes
  setTimeout(function () {
    document.querySelectorAll('.flash.ok').forEach(function (f) { f.style.display = 'none'; });
  }, 6000);

  // same-origin fetch() POST/PUT/DELETE automatically carries the CSRF token
  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  if (csrfMeta && window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      init = init || {};
      var method = String(init.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        try {
          var u = new URL(typeof input === 'string' ? input : input.url, location.href);
          if (u.origin === location.origin) {
            var h = new Headers(init.headers || (typeof input !== 'string' ? input.headers : undefined) || {});
            h.set('X-CSRF-Token', csrfMeta.content);
            init.headers = h;
          }
        } catch (e) { /* ignore */ }
      }
      return origFetch.call(this, input, init);
    };
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
})();

(function () {
  function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  var themeBtn = document.getElementById('themeBtn');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var el = document.documentElement, dark = el.dataset.theme !== 'dark';
    if (dark) el.dataset.theme = 'dark'; else delete el.dataset.theme;
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch (e) {}
  });

  // Ctrl+K tool search; star wale tools upar
  var btn = document.getElementById('searchBtn');
  if (btn) {
    var box = document.createElement('div'); box.className = 'qs'; box.hidden = true;
    box.innerHTML = '<div class="qs-box" role="dialog" aria-label="Tool search"><input type="search" placeholder="Tool ka naam likhein..."><div></div></div>';
    document.body.appendChild(box);
    var input = box.querySelector('input'), list = box.querySelector('.qs-box > div');
    var links = Array.prototype.map.call(document.querySelectorAll('.nav a.nav-item'), function (a) {
      var s = a.querySelector('span'); return { name: (s ? s.textContent : a.textContent).trim(), href: a.getAttribute('href') };
    });
    var draw = function () {
      var fav = load('favs', []), q = input.value.toLowerCase();
      list.textContent = '';
      links.filter(function (l) { return l.name.toLowerCase().indexOf(q) > -1; })
        .sort(function (a, b) { return (fav.indexOf(b.href) > -1) - (fav.indexOf(a.href) > -1); })
        .forEach(function (l) {
          var row = document.createElement('div'); row.className = 'qs-row';
          var a = document.createElement('a'); a.href = l.href; a.textContent = l.name;
          var star = document.createElement('button'); star.type = 'button'; star.className = 'qs-star';
          star.textContent = fav.indexOf(l.href) > -1 ? '\u2605' : '\u2606'; star.setAttribute('aria-label', 'Favourite ' + l.name);
          star.addEventListener('click', function (e) {
            e.stopPropagation();
            var f = load('favs', []), i = f.indexOf(l.href);
            if (i > -1) f.splice(i, 1); else f.push(l.href);
            try { localStorage.setItem('favs', JSON.stringify(f)); } catch (err) {}
            draw();
          });
          row.appendChild(a); row.appendChild(star); list.appendChild(row);
        });
    };
    var open = function () { box.hidden = false; input.value = ''; draw(); input.focus(); };
    btn.addEventListener('click', open);
    input.addEventListener('input', draw);
    input.addEventListener('keydown', function (e) { var a = list.querySelector('a'); if (e.key === 'Enter' && a) location.href = a.href; });
    box.addEventListener('click', function (e) { if (e.target === box) box.hidden = true; });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
      if (e.key === 'Escape') box.hidden = true;
    });
  }

  // file upload forms: upar chalti hui bar
  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented || !e.target.querySelector('input[type=file]')) return;
    var bar = document.createElement('div'); bar.className = 'busybar'; document.body.appendChild(bar);
  });
})();
