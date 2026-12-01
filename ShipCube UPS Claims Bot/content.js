// ShipCube UPS Claims Bot - runs on ups.com (the Claims dashboard of the account that is logged in).
// One job: "search" = put a tracking number (and the dates) into the claims table search, click the arrow,
// wait until UPS shows the result and read the Claim Status of that tracking number.
// Everything is found by its visible LABEL / column heading (not by CSS class names), so a UPS layout change
// rarely breaks it.  "debug" (Copy debug info in the panel) lists what the script sees on the page.
(() => {
  if (window.__shipcubeUps) return;
  window.__shipcubeUps = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const up = (el) => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  // querySelectorAll that also looks inside (open) shadow roots
  function deep(sel, root) {
    root = root || document;
    const out = Array.from(root.querySelectorAll(sel));
    root.querySelectorAll("*").forEach((e) => { if (e.shadowRoot) out.push(...deep(sel, e.shadowRoot)); });
    return out;
  }
  function vis(el) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function fmtDate(iso) {                       // 2026-09-20 -> September 20, 2026 (the way the UPS date boxes show it)
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : String(iso);
  }
  function sameDay(a, b) {
    const x = Date.parse(a), y = Date.parse(b);
    return isFinite(x) && isFinite(y) && new Date(x).toDateString() === new Date(y).toDateString();
  }
  function pretty(s) {                          // "REVIEW IN PROGRESS" -> "Review in Progress"
    s = norm(s);
    if (!s || s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
    const small = /^(in|of|to|for|the|and|a|on|by|at)$/i;
    return s.toLowerCase().split(" ").map((w, i) => (i && small.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
  }
  const tnKey = (s) => String(s || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

  // ---------------- fields ----------------
  function inputs() {
    return deep("input,textarea").filter((i) => !/^(hidden|checkbox|radio|button|submit|file)$/.test(i.type) && vis(i));
  }
  function findInput(re) {
    const list = inputs();
    for (const i of list) {                                   // 1) its own attributes
      const a = [i.getAttribute("aria-label"), i.placeholder, i.name, i.id, i.getAttribute("data-label"), i.getAttribute("title")].join(" ");
      if (re.test(a)) return i;
    }
    for (const i of list) {                                   // 2) <label for=…> / aria-labelledby
      let t = "";
      if (i.labels) t = Array.from(i.labels).map((l) => l.textContent).join(" ");
      const lb = i.getAttribute("aria-labelledby");
      if (lb) t += " " + lb.split(/\s+/).map((id) => (document.getElementById(id) || {}).textContent || "").join(" ");
      if (re.test(t)) return i;
    }
    const inside = (p) => deep("input,textarea", p).concat(p.shadowRoot ? deep("input,textarea", p.shadowRoot) : [])
      .filter((x) => !/^(hidden|checkbox|radio|button|submit|file)$/.test(x.type)).length;
    for (const i of list) {                                   // 3) the little box around it ("Search Table", "Start Date …") - it must hold ONLY this input
      let p = up(i);
      for (let d = 0; p && d < 4; d++, p = up(p)) {
        if (inside(p) !== 1) break;
        const t = norm(p.textContent);
        if (t.length < 70 && re.test(t)) return i;
      }
    }
    return null;
  }
  function findSearch() {
    return findInput(/search\s*table/i) ||
      inputs().find((i) => !/date/i.test([i.getAttribute("aria-label"), i.placeholder, i.name, i.id].join(" ")) && /search/i.test([i.getAttribute("aria-label"), i.placeholder, i.name, i.id, i.type].join(" "))) || null;
  }
  function setVal(el, v) {
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, "value").set;
    set.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    set.call(el, v);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: v, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function key(el, k, code) {
    ["keydown", "keypress", "keyup"].forEach((t) => el.dispatchEvent(new KeyboardEvent(t, { key: k, code, keyCode: code === "Enter" ? 13 : 0, which: code === "Enter" ? 13 : 0, bubbles: true, cancelable: true })));
  }
  function click(el) {
    ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach((t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })));
  }
  // the round arrow button to the right of the search box
  function findGo(input) {
    const ir = input.getBoundingClientRect();
    const cy = ir.top + ir.height / 2;
    const btns = deep("button,[role=button],a[role=button]").filter(vis).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.left >= ir.right - 6 && Math.abs(r.top + r.height / 2 - cy) < 60;
    });
    const lab = (b) => [b.getAttribute("aria-label"), b.title, b.textContent].join(" ");
    const ok = btns.filter((b) => !/\b(clear|close|reset|remove|calendar|date)\b/i.test(lab(b)));   // not the x of the box, not the date pickers
    if (!ok.length) return null;
    const named = ok.find((b) => /\b(track|search|go|apply|submit|find)\b/i.test(lab(b)));
    if (named) return named;
    ok.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    return ok[0];
  }
  async function setDate(re, iso) {
    const el = findInput(re);
    if (!el) return "the " + (re.source.indexOf("start") >= 0 ? "Start" : "End") + " Date box was not found (the page's own date range is used)";
    const want = fmtDate(iso);
    if (sameDay(el.value, want)) return "";
    if (el.readOnly || el.disabled) return "the date boxes can't be typed into (the page's own date range is used)";
    setVal(el, want);
    key(el, "Enter", "Enter");
    el.dispatchEvent(new Event("blur", { bubbles: true })); el.blur();
    await sleep(450);
    return sameDay(el.value, want) ? "" : `the date box kept “${el.value}” instead of “${want}” (the page's own date range is used)`;
  }

  // ---------------- results table ----------------
  function readTable() {
    for (const t of deep("table,[role=table],[role=grid],[role=treegrid]")) {
      const names = Array.from(t.querySelectorAll("th,[role=columnheader]")).map((h) => norm(h.textContent).toLowerCase());
      const ti = names.findIndex((n) => /tracking\s*number/.test(n)), ci = names.findIndex((n) => /claim\s*status/.test(n));
      if (ti < 0 || ci < 0) continue;
      const di = names.findIndex((n) => /status\s*detail/.test(n)), ni = names.findIndex((n) => /claim\s*number/.test(n));
      const rows = [];
      t.querySelectorAll("tbody tr,[role=row]").forEach((r) => {
        if (r.querySelector("th,[role=columnheader]")) return;
        const cells = Array.from(r.querySelectorAll("td,[role=cell],[role=gridcell]"));
        if (cells.length <= Math.max(ti, ci)) return;
        const tn = norm(cells[ti].textContent);
        if (!tn) return;
        rows.push({ tn, status: pretty(cells[ci].textContent), claim: ni >= 0 ? norm((cells[ni] || {}).textContent) : "", detail: di >= 0 ? norm((cells[di] || {}).textContent) : "" });
      });
      return { rows, how: "table" };
    }
    return readGrid();
  }
  // not a real <table>: find the column headings by their text and read what stands under them
  function readGrid() {
    const leaves = deep("*").filter((e) => !e.children.length && norm(e.textContent) && vis(e));
    const names = ["payment details", "tracking number", "claim number", "ups account number", "inquiry date", "claim status", "status detail"];
    const heads = [];
    names.forEach((n) => { const e = leaves.find((l) => norm(l.textContent).toLowerCase() === n); if (e) heads.push({ n, r: e.getBoundingClientRect() }); });
    const ht = heads.find((h) => h.n === "tracking number"), hc = heads.find((h) => h.n === "claim status");
    if (!ht || !hc) return null;
    heads.sort((a, b) => a.r.left - b.r.left);
    const range = (h) => { const i = heads.indexOf(h); return [h.r.left - 10, i + 1 < heads.length ? heads[i + 1].r.left - 10 : Infinity]; };
    const bottom = Math.max(...heads.map((h) => h.r.bottom)) - 2;
    const body = leaves.filter((l) => l.getBoundingClientRect().top > bottom && !heads.some((h) => l.getBoundingClientRect().top < h.r.bottom));
    body.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    const groups = [];
    body.forEach((l) => {
      const y = l.getBoundingClientRect().top + l.getBoundingClientRect().height / 2;
      const g = groups[groups.length - 1];
      if (g && Math.abs(y - g.y) < 16) g.items.push(l); else groups.push({ y, items: [l] });
    });
    const inCol = (g, h) => { const [a, b] = range(h); return norm(g.items.filter((l) => { const r = l.getBoundingClientRect(); const x = r.left + r.width / 2; return x >= a && x < b; }).map((l) => l.textContent).join(" ")); };
    const rows = [];
    groups.forEach((g) => { const tn = inCol(g, ht); if (/[A-Za-z0-9]{8,}/.test(tn)) rows.push({ tn, status: pretty(inCol(g, hc)), claim: "", detail: "" }); });
    return { rows, how: "grid" };
  }
  function isLoading() {
    return deep('[role=progressbar],mat-spinner,mat-progress-spinner,[class*=spinner],[class*=loader],[class*=loading],[aria-busy=true],img[src*=spinner],img[src*=loading]')
      .some((e) => vis(e) && e.getBoundingClientRect().width < 400);
  }
  // wait until UPS shows the number we searched for (found) - or has settled without it (not found)
  async function waitResult(tn, waitMs) {
    const want = tnKey(tn);
    const t0 = Date.now(); let sig = "", changed = Date.now(), seenAt = 0;
    await sleep(700);
    while (Date.now() - t0 < waitMs + 12000) {
      const tb = readTable(), loading = isLoading() && Date.now() - t0 < waitMs + 6000;
      if (tb) {
        const hit = tb.rows.filter((r) => tnKey(r.tn).indexOf(want) >= 0);
        if (hit.length && !loading) {
          if (!seenAt) seenAt = Date.now();
          if (Date.now() - seenAt > 700) {                   // it stayed there: it is the answer
            const st = Array.from(new Set(hit.map((r) => r.status).filter(Boolean)));
            return { found: st.length > 0, status: st.join(" / "), claim: hit[0].claim, detail: hit[0].detail };
          }
        } else seenAt = 0;
        const s = tb.rows.map((r) => r.tn + "|" + r.status).join(";") + "|" + loading;
        if (s !== sig) { sig = s; changed = Date.now(); }
      }
      if (!loading && Date.now() - changed >= waitMs && Date.now() - t0 >= waitMs) return { found: false };
      await sleep(350);
    }
    return { found: false, timeout: true };
  }

  // ---------------- jobs ----------------
  let busy = false;
  async function ensureClaims() {
    if (/id\.ups\.com|\/login|\/signin|\/lasso\//i.test(location.href)) return { login: true };
    for (let i = 0; i < 40; i++) {
      const inp = findSearch();
      if (inp) return { inp };
      await sleep(400);
    }
    if (deep("input[type=password]").length) return { login: true };
    return { needNav: true };
  }
  async function search(m) {
    if (busy) return { ok: false, error: "busy" };
    busy = true;
    try {
      const e = await ensureClaims();
      if (e.login) return { login: true };
      if (e.needNav) return { needNav: true };
      const warn = [];
      if (m.start) { const w = await setDate(/start\s*date/i, m.start); if (w) warn.push(w); }
      if (m.end) { const w = await setDate(/end\s*date/i, m.end); if (w) warn.push(w); }
      const inp = findSearch() || e.inp;
      setVal(inp, m.tn);
      await sleep(300);
      const go = findGo(inp);
      if (go) click(go); else key(inp, "Enter", "Enter");
      const r = await waitResult(m.tn, m.waitMs || 8000);
      return Object.assign({ ok: true, warn: Array.from(new Set(warn)).join("; ") }, r);
    } finally { busy = false; }
  }
  function findByText(re, sel) {
    const c = deep(sel).filter((e) => vis(e) && re.test(norm(e.textContent)));
    c.sort((a, b) => norm(a.textContent).length - norm(b.textContent).length);
    return c[0] || null;
  }
  // fallback navigation: Products & Services › File a Claim
  async function menu() {
    const ps = findByText(/^products\s*&\s*services$/i, "a,button,[role=menuitem],[role=button],span,li");
    if (!ps) return { ok: false, error: "'Products & Services' not found" };
    click(ps); await sleep(1300);
    const fc = findByText(/^file a claim\b/i, "a,button,[role=menuitem],[role=button],span,li");
    if (!fc) return { ok: false, error: "'File a Claim' not found" };
    click(fc);
    return { ok: true, navigating: true };
  }
  // …then "View existing claim" / "Check Claim Status" when the page shows it
  async function existing() {
    for (let i = 0; i < 10; i++) {
      if (findSearch()) return { ok: true };
      const l = findByText(/^(view (an )?existing claims?|check claim status|view claims?)$/i, "a,button,[role=menuitem],[role=button],span,li");
      if (l) { click(l); return { ok: true, navigating: true }; }
      await sleep(500);
    }
    return { ok: false, error: "'View existing claim' not found" };
  }
  function debug() {
    const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)].join(","); };
    const out = { url: location.href, title: document.title, search: !!findSearch(), startDate: !!findInput(/start\s*date/i), endDate: !!findInput(/end\s*date/i) };
    out.inputs = inputs().map((i) => ({ type: i.type, aria: i.getAttribute("aria-label"), ph: i.placeholder, name: i.name, id: i.id, value: i.value, ro: i.readOnly, rect: r(i), box: norm((up(i) || {}).textContent).slice(0, 60) }));
    const s = findSearch(); const g = s && findGo(s);
    out.goButton = g ? { text: norm(g.textContent).slice(0, 30), aria: g.getAttribute("aria-label"), rect: r(g) } : null;
    out.buttonsRightOfSearch = s ? deep("button,[role=button]").filter(vis).filter((b) => b.getBoundingClientRect().left > s.getBoundingClientRect().right - 6 && Math.abs(b.getBoundingClientRect().top - s.getBoundingClientRect().top) < 80).map((b) => ({ text: norm(b.textContent).slice(0, 30), aria: b.getAttribute("aria-label"), rect: r(b) })) : [];
    const tb = readTable();
    out.table = tb ? { how: tb.how, rows: tb.rows.slice(0, 5) } : null;
    out.loading = isLoading();
    out.tablesOnPage = deep("table,[role=table],[role=grid]").map((t) => Array.from(t.querySelectorAll("th,[role=columnheader]")).map((h) => norm(h.textContent)).join(" | ").slice(0, 200));
    return { ok: true, text: JSON.stringify(out, null, 1) };
  }

  chrome.runtime.onMessage.addListener((m, s, reply) => {
    if (!m || !m.type) return;
    const jobs = { ping: async () => ({ ok: true, url: location.href }), search, menu, existing, debug: async () => debug() };
    const job = jobs[m.type];
    if (!job) return;
    job(m).then(reply, (e) => reply({ ok: false, error: String((e && e.message) || e) }));
    return true;
  });
})();
