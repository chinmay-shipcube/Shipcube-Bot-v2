// ShipCube UPS Claims Bot - background
//  * reads the rows (tracking numbers) from the Google Sheet through the Apps Script web app
//  * looks every tracking number up on the UPS Claims page (content.js does the clicking in the UPS tab)
//  * writes the claim status back to the sheet:  one line per tracking number, "Not found" when UPS has nothing
const ALLOWED = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(\?.*)?$/;
const L = chrome.storage.local;
const DEF = {
  url: "", token: "shipcube",
  claimsUrl: "https://www.ups.com/claims?loc=en_US",
  wait: 8,            // seconds to wait for UPS to show a result before it counts as "Not found"
  gap: 1000,          // pause between two searches (ms)
  dateOn: true,       // fill Start Date (row's Order Date) and End Date (today) on the UPS page
  recheck: true,      // a "Not found" is checked once more before it is written
  ownWin: true,       // the UPS tab works in its own Chrome window
  sound: true,
  trackCol: "", claimCol: "", dateCol: "",
  sheets: [], sheetIdx: "page", gid: "", from: "", to: "", count: "", check: "all", rev: false
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getCfg() { return Object.assign({}, DEF, (await L.get("cfg")).cfg || {}); }
async function setCfg(c) { await L.set({ cfg: c }); }

// ---------------- log (the side panel shows it) ----------------
let LOG = null;
async function log(m, c) {
  if (!LOG) LOG = (await L.get("log")).log || [];
  LOG.push({ t: Date.now(), m: String(m), c: c || "" });
  if (LOG.length > 400) LOG = LOG.slice(-400);
  await L.set({ log: LOG });
}

// ---------------- Google Sheet (Apps Script web app) ----------------
async function sheetPost(url, token, payload) {
  if (!ALLOWED.test(url || "")) return { ok: false, error: "Set the Apps Script web app link (…/exec) in ⚙ Settings" };
  let last = "";
  for (let k = 0; k < 4; k++) {                       // Google sometimes answers with a web page for a moment: try again
    if (k) await sleep([0, 3000, 8000, 15000][k]);
    try {
      const ctl = new AbortController(); const kill = setTimeout(() => ctl.abort(), 60000);
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ token }, payload)), redirect: "follow", signal: ctl.signal }).finally(() => clearTimeout(kill));
      const t = await r.text();
      try { return JSON.parse(t); } catch {}
      if (/<html/i.test(t)) {
        const title = ((t.match(/<title>([^<]*)<\/title>/i) || [])[1] || "").trim();
        last = `Google sent a web page instead of data (${title || "no text"})`; continue;
      }
      return { ok: false, error: "Unexpected reply: " + t.slice(0, 150) };
    } catch (e) { last = e.name === "AbortError" ? "the sheet didn't answer in 60 s" : "Network error: " + e.message; }
  }
  return { ok: false, error: last + " — if it keeps happening: Apps Script › Deploy › Manage deployments › ✎ › Who has access = Anyone › New version › Deploy" };
}

// ---------------- sound + notification when a run finishes ----------------
async function notifyDone(title, text) {
  const c = await getCfg();
  try { chrome.notifications.create("done" + Date.now(), { type: "basic", iconUrl: "icon128.png", title, message: text, priority: 2 }); } catch {}
  if (c.sound === false) return;
  try {
    if (!(await chrome.offscreen.hasDocument())) await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["AUDIO_PLAYBACK"], justification: "Play a sound when a run finishes" });
    setTimeout(() => chrome.offscreen.closeDocument().catch(() => {}), 30000);
  } catch {}
}
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === "offscreenDone") chrome.offscreen.closeDocument().catch(() => {}); });

// ---------------- dates ----------------
function usToday() {          // UPS runs on US time: End Date = today's date there (never a day "in the future")
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

// ---------------- run state (saved, so a sleeping service worker can carry on) ----------------
let R = null, loopOn = false;
async function loadR() { if (!R) R = (await L.get("run")).run || null; return R; }
async function saveR() { if (R) await L.set({ run: R }); }
function summary(r) {
  if (!r) return null;
  return { running: r.running, paused: r.paused, stop: r.stop, test: r.test, phase: r.phase, total: r.total, pos: r.pos, rows: r.rows, tnOk: r.tnOk, tnNf: r.tnNf,
    written: r.written, pending: (r.pending || []).length, cur: r.cur, sheet: r.sheetName, cols: r.cols, problems: r.problems || [], fatal: r.fatal || "", t0: r.t0, msg: r.msg || "" };
}

async function start(p, test) {
  await loadR();
  if (R && R.running) return { ok: false, error: "A run is already going" };
  const c = await getCfg();
  if (!ALLOWED.test(c.url)) return { ok: false, error: "Set the Apps Script web app link in ⚙ Settings first" };
  if (!p || !p.ss) return { ok: false, error: "No Google Sheet: open the sheet in Chrome, or add its link" };
  R = { id: Date.now(), running: true, paused: false, stop: false, test: !!test, phase: "read", p, items: [], pos: 0, total: 0, rows: 0, tnOk: 0, tnNf: 0, written: 0,
    cur: "", pending: [], problems: [], t0: Date.now(), tabId: null, winId: null, madeWin: false, cache: {}, nav: 0, warned: {}, msg: "" };
  await L.remove("log"); LOG = [];
  await saveR();
  runLoop();
  return { ok: true };
}

async function runLoop() {
  if (loopOn) return; loopOn = true;
  try { await loadR(); if (R && R.running) await mainRun(); }
  catch (e) { const m = String((e && e.message) || e); await log("✖ " + m, "bad"); if (R) R.fatal = m; }
  finally { loopOn = false; await finish(); }
}

async function mainRun() {
  const c = await getCfg(), p = R.p;
  if (R.phase === "read") {
    await log(R.test ? "🧪 Test run — only ONE row will be done" : "Reading the sheet…");
    const r = await sheetPost(c.url, c.token, { action: "read", ss: p.ss, gid: p.gid || "", from: p.from, to: p.to, trackCol: c.trackCol, claimCol: c.claimCol, dateCol: c.dateCol });
    if (!r.ok) throw new Error("Sheet: " + (r.error || "no answer"));
    let items = r.items || [];
    R.sheetName = r.sheet; R.cols = r.cols;
    await log(`Sheet “${r.file} › ${r.sheet}”: tracking = col ${r.cols.tracking}, claim status = col ${r.cols.claim} (“${r.cols.claimName}”), order date = ${r.cols.date ? "col " + r.cols.date : "none"} · ${items.length} rows with tracking numbers`);
    if (p.check === "blank") items = items.filter((x) => !x.status);
    else if (p.check === "nf") items = items.filter((x) => /not found/i.test(x.status));
    if (p.rev) items = items.slice().reverse();
    if (R.test) items = items.slice(0, 1);
    R.items = items; R.total = items.length; R.pos = 0; R.phase = "search";
    await saveR();
    if (!items.length) { R.msg = "Nothing to do in these rows"; await log("Nothing to do in these rows (check the row range / the Check box).", "warn"); return; }
    await log(`▶ ${items.length} row(s), ${items.reduce((a, x) => a + x.tns.length, 0)} tracking number(s)`);
  }
  await ensureTab(c);
  for (; R.pos < R.items.length; R.pos++) {
    while (R.paused && !R.stop) await sleep(500);
    if (R.stop) break;
    const it = R.items[R.pos];
    const lines = []; let cut = false;
    for (let i = 0; i < it.tns.length; i++) {
      if (R.stop) { cut = true; break; }
      const tn = it.tns[i];
      R.cur = `row ${it.row} · ${tn}` + (it.tns.length > 1 ? `  (${i + 1}/${it.tns.length})` : "");
      await saveR();
      const res = await searchOne(c, tn, it.date);
      lines.push(res.status);
      if (res.status === "Not found") R.tnNf++; else R.tnOk++;
      await log(`  row ${it.row} · ${tn} → ${res.status}${res.cached ? " (same number as before)" : ""}`, res.status === "Not found" ? "warn" : "ok");
      if (i < it.tns.length - 1 || R.pos < R.items.length - 1) await sleep(c.gap || 0);
    }
    if (cut) break;
    R.pending.push({ row: it.row, key: it.tns[0], value: lines.join("\n") });
    R.rows++;
    await saveR();
    await flush(c, R.test);
  }
  await flush(c, true);
}

// ---- one tracking number: UPS search (twice before it is called "Not found") ----
async function searchOne(c, tn, iso) {
  if (R.cache[tn] != null) return { status: R.cache[tn], cached: true };
  const tries = c.recheck ? 2 : 1;
  for (let a = 0; a < tries; a++) {
    let start = c.dateOn ? iso : "", end = c.dateOn ? usToday() : "";
    if (start && end && start > end) start = end;
    const r = await askTab(c, { type: "search", tn, start, end, waitMs: (c.wait || 8) * 1000 + a * 5000 });
    if (r.found && r.status) { R.cache[tn] = r.status; return { status: r.status }; }
    if (a < tries - 1) await log(`  ${tn}: no result — checking once more`, "muted");
  }
  R.cache[tn] = "Not found";
  return { status: "Not found" };
}

// ---- the UPS tab ----
async function waitLoaded(tabId, ms) {
  await sleep(700);
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 30000)) {
    try { const t = await chrome.tabs.get(tabId); if (t.status === "complete") return true; } catch { return false; }
    await sleep(400);
  }
  return false;
}
async function ensureTab(c) {
  if (R.tabId) { try { await chrome.tabs.get(R.tabId); return R.tabId; } catch { R.tabId = null; } }
  const url = c.claimsUrl || DEF.claimsUrl;
  if (c.ownWin !== false) {       // its own window: pages in a background tab get slowed down by Chrome
    const nw = await chrome.windows.create({ url, focused: false, state: "normal", width: 1280, height: 900 });
    R.winId = nw.id; R.tabId = nw.tabs[0].id; R.madeWin = true;
  } else {
    const ex = await chrome.tabs.query({ url: ["https://www.ups.com/*", "https://ups.com/*"] });
    const t = ex.find((x) => /\/claims/.test(x.url || "")) || ex[0];
    if (t) { R.tabId = t.id; await chrome.tabs.update(t.id, { url }); }
    else R.tabId = (await chrome.tabs.create({ url, active: false })).id;
  }
  chrome.tabs.update(R.tabId, { autoDiscardable: false }).catch(() => {});
  await waitLoaded(R.tabId); await sleep(2500);
  await saveR();
  return R.tabId;
}
async function focusTab(tabId) {
  try { const t = await chrome.tabs.get(tabId); await chrome.tabs.update(tabId, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); } catch {}
}
async function askTab(c, msg) {
  for (let k = 0; k < 4; k++) {
    const tabId = await ensureTab(c);
    let r = null;
    try { r = await chrome.tabs.sendMessage(tabId, msg); }
    catch {
      await log("  UPS page not ready — loading it again", "warn");
      await chrome.tabs.update(tabId, { url: c.claimsUrl || DEF.claimsUrl }).catch(() => {});
      await waitLoaded(tabId); await sleep(2500); continue;
    }
    if (!r) { await sleep(1000); continue; }
    if (r.login) { await focusTab(tabId); throw new Error("UPS wants you to log in. Log in in the UPS window that is open, then press ▶ Start again."); }
    if (r.needNav) { await goClaims(c, tabId); continue; }
    if (r.warn && !R.warned[r.warn]) { R.warned[r.warn] = 1; await log("  ⚠ " + r.warn, "warn"); }
    if (r.ok === false && r.error === "busy") { await sleep(1500); continue; }
    R.nav = 0;
    return r;
  }
  await focusTab(R.tabId);
  throw new Error("Could not use the UPS claims page. Is the UPS window logged in? (Use “Copy debug info” in the panel if it keeps happening.)");
}
// the claims table is not on the page: 1) the direct link, 2) Products & Services › File a Claim › View existing claim
async function goClaims(c, tabId) {
  R.nav = (R.nav || 0) + 1;
  if (R.nav % 2 === 1) {
    await log("  Opening the UPS claims page…", "muted");
    await chrome.tabs.update(tabId, { url: c.claimsUrl || DEF.claimsUrl }).catch(() => {});
    await waitLoaded(tabId); await sleep(2500);
    return;
  }
  await log("  Opening it through Products & Services › File a Claim…", "muted");
  await chrome.tabs.update(tabId, { url: "https://www.ups.com/us/en/home" }).catch(() => {});
  await waitLoaded(tabId); await sleep(2500);
  const r1 = await chrome.tabs.sendMessage(tabId, { type: "menu" }).catch(() => null);
  if (r1 && r1.navigating) { await waitLoaded(tabId); await sleep(2500); }
  const r2 = await chrome.tabs.sendMessage(tabId, { type: "existing" }).catch(() => null);
  if (r2 && r2.navigating) { await waitLoaded(tabId); await sleep(2500); }
}

// ---- write back ----
async function flush(c, force) {
  if (!R || !R.pending.length) return;
  if (!force && R.pending.length < 3 && Date.now() - (R.lastFlush || 0) < 15000) return;
  const batch = R.pending.slice();
  const keep = R.phase; R.phase = "write";
  const r = await sheetPost(c.url, c.token, { action: "write", ss: R.p.ss, gid: R.p.gid || "", trackCol: c.trackCol, claimCol: c.claimCol, writes: batch });
  R.phase = keep; R.lastFlush = Date.now();
  if (r.ok) {
    R.pending = R.pending.slice(batch.length);
    R.written += r.written || 0;
    await log(`✔ ${r.written} row(s) written to the sheet` + (r.moved && r.moved.length ? ` (rows moved: ${r.moved.join(", ")})` : ""), "ok");
    if (r.missing && r.missing.length) { R.problems.push("Row not found in the sheet any more: " + r.missing.join(", ")); await log("⚠ not found in the sheet any more: " + r.missing.join(", "), "warn"); }
  } else {
    await log("✖ could not write to the sheet: " + (r.error || "no answer") + (force ? "" : " — will try again"), "bad");
    if (force) R.problems.push("Not written to the sheet: " + batch.map((b) => "row " + b.row).join(", ") + " — " + (r.error || ""));
  }
  await saveR();
}

async function finish() {
  if (!R || !R.running) return;
  R.running = false; R.paused = false;
  R.phase = R.fatal ? "error" : R.stop ? "stopped" : "done";
  if (R.madeWin && !R.fatal) { try { await chrome.windows.remove(R.winId); } catch {} R.winId = null; R.tabId = null; R.madeWin = false; }
  const txt = `${R.rows} row(s) · ${R.tnOk} found · ${R.tnNf} not found · ${R.written} written to the sheet`;
  R.msg = (R.fatal ? "Stopped: " + R.fatal : R.stop ? "Stopped. " : R.test ? "Test run finished. " : "Done. ") + txt;
  await saveR();
  await log((R.fatal ? "■ Stopped with an error — " : R.stop ? "■ Stopped — " : "✔ Finished — ") + txt, R.fatal ? "bad" : "ok");
  notifyDone(R.fatal ? "UPS Claims Bot — stopped" : "UPS Claims Bot — finished", R.msg);
}

// ---------------- messages from the side panel ----------------
chrome.runtime.onMessage.addListener((m, s, send) => {
  if (!m || m.type !== "panel") return;
  (async () => { try { send(await panel(m)); } catch (e) { send({ ok: false, error: String((e && e.message) || e) }); } })();
  return true;
});
async function panel(m) {
  switch (m.op) {
    case "state": case "init": {
      await loadR();
      return { ok: true, cfg: await getCfg(), run: summary(R), log: (await L.get("log")).log || [], ver: chrome.runtime.getManifest().version };
    }
    case "saveCfg": await setCfg(Object.assign({}, await getCfg(), m.cfg)); return { ok: true };
    case "start": return start(m.p, m.test);
    case "pause": await loadR(); if (R && R.running) { R.paused = true; await saveR(); await log("⏸ Paused", "muted"); } return { ok: true };
    case "resume": await loadR(); if (R && R.running) { R.paused = false; await saveR(); await log("▶ Continuing", "muted"); } return { ok: true };
    case "stop": await loadR(); if (R && R.running) { R.stop = true; R.paused = false; await saveR(); await log("Stopping after the current search…", "muted"); } return { ok: true };
    case "clearLog": LOG = []; await L.remove("log"); return { ok: true };
    case "ping": {
      const c = await getCfg();
      return sheetPost(c.url, c.token, { action: "ping", ss: m.ss, gid: m.gid || "", trackCol: c.trackCol, claimCol: c.claimCol, dateCol: c.dateCol });
    }
    case "tabs": { const c = await getCfg(); return sheetPost(c.url, c.token, { action: "tabs", ss: m.ss }); }
    case "notify": await notifyDone("UPS Claims Bot — test", "This is how it looks when a run is finished."); return { ok: true };
    case "stopSound": try { await chrome.offscreen.closeDocument(); } catch {} return { ok: true };
    case "debug": {          // page info from the UPS tab, to send to Claude if something does not click
      await loadR();
      let id = R && R.tabId;
      if (id) { try { await chrome.tabs.get(id); } catch { id = null; } }
      if (!id) { const ex = await chrome.tabs.query({ url: ["https://www.ups.com/*", "https://ups.com/*"] }); const t = ex.find((x) => /\/claims/.test(x.url || "")) || ex[0]; id = t && t.id; }
      if (!id) return { ok: false, error: "No UPS tab is open" };
      try { return await chrome.tabs.sendMessage(id, { type: "debug" }); } catch { return { ok: false, error: "The UPS page has no bot script yet — refresh the UPS tab once (F5) and try again" }; }
    }
  }
  return { ok: false, error: "unknown op" };
}

// open the side panel when the toolbar icon is clicked
chrome.sidePanel && chrome.sidePanel.setPanelBehavior && chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
// watchdog: if Chrome put the worker to sleep in the middle of a run, carry on
chrome.alarms.create("wd", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "wd") return;
  await loadR();
  if (R && R.running && !loopOn) { await log("(background woke up — continuing)", "muted"); runLoop(); }
});
// if the bot's UPS window is closed by hand while running, a fresh one is opened by ensureTab()
chrome.windows.onRemoved.addListener(async (id) => { await loadR(); if (R && R.running && R.winId === id) { R.winId = null; R.tabId = null; R.madeWin = false; await saveR(); } });
chrome.tabs.onRemoved.addListener(async (id) => { await loadR(); if (R && R.running && R.tabId === id) { R.tabId = null; await saveR(); } });
