// Runs inside ShipHero pages (main world, at document_start).
// It only OBSERVES the page so the extension can tell when it has really finished loading:
//   - counts in-flight fetch / XHR requests (network idle detection)
//   - records the last time elements were added/removed (DOM settled detection)
//   - while "armed" (right after the extension clicks Print), remembers any URL the page
//     tries to open, so the PDF can still be downloaded if a pop-up is blocked.
(() => {
  if (window.__BLA) return;
  const now = () => Date.now();
  const S = (window.__BLA = {
    pending: 0,
    lastNet: now(),
    lastMut: now(),
    armed: false,
    captured: [],
  });

  const capture = (url, via) => {
    if (!S.armed || !url) return;
    try {
      const abs = new URL(String(url), location.href).href;
      if (/^(javascript:|about:)/i.test(abs) || abs === location.href + '#') return;
      if (!S.captured.some((c) => c.url === abs)) S.captured.push({ url: abs, via, t: now() });
    } catch (_) {}
  };
  S.capture = capture;

  // ---- network tracking ----
  const done = () => {
    S.pending = Math.max(0, S.pending - 1);
    S.lastNet = now();
  };
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (...args) {
      S.pending++;
      S.lastNet = now();
      let p;
      try {
        p = origFetch.apply(this, args);
      } catch (e) {
        done();
        throw e;
      }
      p.then(done, done);
      return p;
    };
  }
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    S.pending++;
    S.lastNet = now();
    this.addEventListener('loadend', done, { once: true });
    try {
      return origSend.apply(this, args);
    } catch (e) {
      done();
      throw e;
    }
  };

  // ---- DOM settle tracking (only element add/remove counts, not ticking text) ----
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) if (n.nodeType === 1) return void (S.lastMut = now());
      for (const n of m.removedNodes) if (n.nodeType === 1) return void (S.lastMut = now());
    }
  });
  mo.observe(document.documentElement || document, { childList: true, subtree: true });

  // ---- capture URLs opened by the Print button ----
  const origOpen = window.open;
  window.open = function (url, ...rest) {
    capture(url, 'window.open');
    const w = origOpen.call(this, url, ...rest);
    if (w || !S.armed) return w;
    // Pop-up was blocked: hand back a stub that records where the page wanted to go.
    const loc = {
      assign: (u) => capture(u, 'location.assign'),
      replace: (u) => capture(u, 'location.replace'),
      set href(u) { capture(u, 'location.href'); },
      get href() { return 'about:blank'; },
    };
    const stub = {
      closed: false,
      close() { this.closed = true; },
      focus() {}, blur() {}, print() {},
      document: { write() {}, writeln() {}, open() {}, close() {}, body: {}, title: '' },
      get location() { return loc; },
      set location(u) { capture(u, 'location'); },
    };
    return stub;
  };

  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (...args) {
    if (!this.dataset.blaInternal) capture(this.href, 'anchor.click');
    return origAnchorClick.apply(this, args);
  };
  document.addEventListener(
    'click',
    (e) => {
      if (!S.armed) return;
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (a && !a.dataset.blaInternal) capture(a.href, 'link');
    },
    true
  );
})();
