/* Server jo portal request maange, use is browser se bhejo aur HTML wapas do. */
(function () {
  // Worker ka timer background tab me bhi dheema nahi padta
  var worker = new Worker(URL.createObjectURL(new Blob(['onmessage=function(e){setTimeout(function(){postMessage(0)},e.data)}'])));
  function sleep(ms) { return new Promise(function (ok) { worker.onmessage = ok; worker.postMessage(ms); }); }
  function token() { var m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; }

  async function handle(req) {
    var out = new FormData(); out.append('id', req.id);
    try {
      var r = await fetch(req.url, { method: 'POST', body: new URLSearchParams(req.data), signal: AbortSignal.timeout(90000) });
      out.append('status', r.status);
      out.append('html', await r.blob(), 'portal.html');
    } catch (e) { out.append('error', e.message); }
    await fetch('/browser-fetch/reply', { method: 'POST', headers: { 'X-CSRF-Token': token() }, body: out });
  }

  (async function loop() {
    for (;;) {
      var busy = false;
      try {
        var d = await (await fetch('/browser-fetch/next', { headers: { Accept: 'application/json' } })).json();
        if (d.req) { busy = true; await handle(d.req); }
      } catch (e) { /* server restart / logout: agli baar */ }
      await sleep(busy ? 100 : 1000);
    }
  })();
})();
