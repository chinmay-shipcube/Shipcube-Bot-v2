// ShipCube UPS Claims Bot - side panel (controls only; bg.js does the work)
const $ = (id) => document.getElementById(id);
const send = (op, extra) => new Promise((res) => chrome.runtime.sendMessage(Object.assign({ type: "panel", op }, extra || {}), (r) => { void chrome.runtime.lastError; res(r || {}); }));
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let cfg = null, run = null, openSheet = "", openTitle = "", shownLog = "", pinged = "";

// ---------------- theme (same switch as ShipCube Bot v2) ----------------
function themeIcon() { $("themeBtn").textContent = document.documentElement.dataset.theme === "dark" ? "☀️" : "🌙"; }
$("themeBtn").onclick = () => { const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = t; try { localStorage.setItem("scbTheme", t); } catch {} themeIcon(); };
themeIcon();

// ---------------- settings ----------------
let saveT = null;
const saveCfg = () => send("saveCfg", { cfg });
const saveSoon = () => { clearTimeout(saveT); saveT = setTimeout(saveCfg, 300); };
function fillMain() {
  $("from").value = cfg.from || ""; $("to").value = cfg.to || ""; $("count").value = cfg.count || "";
  $("checkSel").value = cfg.check || "all"; $("revBtn").classList.toggle("on", !!cfg.rev);
  $("dateOn").checked = cfg.dateOn !== false; $("recheck").checked = cfg.recheck !== false; $("ownWin").checked = cfg.ownWin !== false;
  rangeHint(); showSheet();
}
function fillSettings() {
  $("cUrl").value = cfg.url || ""; $("cToken").value = cfg.token || "shipcube";
  $("trackCol").value = cfg.trackCol || ""; $("claimCol").value = cfg.claimCol || ""; $("dateCol").value = cfg.dateCol || "";
  $("claimsUrl").value = cfg.claimsUrl || ""; $("wait").value = cfg.wait || ""; $("gap").value = cfg.gap == null ? "" : cfg.gap;
  $("sound").checked = cfg.sound !== false;
}
function readSettings() {
  cfg.url = $("cUrl").value.trim(); cfg.token = $("cToken").value.trim() || "shipcube";
  cfg.trackCol = $("trackCol").value.trim(); cfg.claimCol = $("claimCol").value.trim(); cfg.dateCol = $("dateCol").value.trim();
  cfg.claimsUrl = $("claimsUrl").value.trim() || "https://www.ups.com/claims?loc=en_US";
  cfg.wait = Math.max(3, parseInt($("wait").value, 10) || 8); cfg.gap = Math.max(0, parseInt($("gap").value, 10) || 0);
  cfg.sound = $("sound").checked;
}
$("gear").onclick = () => { fillSettings(); $("main").classList.add("hide"); $("settings").classList.remove("hide"); };
$("closeSet").onclick = () => { $("settings").classList.add("hide"); $("main").classList.remove("hide"); };
$("saveSet").onclick = async () => { readSettings(); await saveCfg(); $("saveOut").textContent = "Saved ✔"; setTimeout(() => ($("saveOut").textContent = ""), 2000); pinged = ""; checkSheet(); };
$("sound").onchange = () => { cfg.sound = $("sound").checked; saveSoon(); };
$("testConn").onclick = async () => {
  readSettings(); await saveCfg();
  $("testOut").textContent = "Testing…";
  const v = await send("ping", { ss: curSheetUrl() || "" });
  if (!v.ok) { $("testOut").textContent = "✖ " + (v.error || "no answer"); return; }
  const c = v.cols || {};
  $("testOut").textContent = `✔ script v${v.version} · ${v.file} › ${v.sheet}: tracking ${c.tracking || "?"}, claim status ${c.claim || "?"}, order date ${c.date || "—"}`;
};
$("testNotify").onclick = () => send("notify");
$("stopSound").onclick = () => send("stopSound");

// ---------------- which Google Sheet ----------------
// "Auto" = a Google Sheet you have open in Chrome (the active tab, else the one whose name says Claims / Carrier / CBC, else the newest)
const sheetKey = (u) => ((u || "").match(/\/d\/([A-Za-z0-9_-]+)/) || [])[1] || "";
const gidOf = (u) => ((u || "").match(/[#&?]gid=(\d+)/) || [])[1] || "";
const isAuto = () => cfg.sheetIdx === "page" || cfg.sheetIdx == null;
const sheets = () => (Array.isArray(cfg.sheets) ? cfg.sheets : (cfg.sheets = []));
async function findOpenSheet() {
  let list = [];
  try { list = await chrome.tabs.query({ url: "https://docs.google.com/spreadsheets/d/*" }); } catch {}
  let t = null;
  try { const [a] = await chrome.tabs.query({ active: true, currentWindow: true }); if (a && /docs\.google\.com\/spreadsheets\/d\//.test(a.url || "")) t = a; } catch {}
  if (!t) t = list.find((x) => /claim|carrier|cbc|ups/i.test(x.title || "")) || list.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
  const url = t ? t.url : "", title = t ? (t.title || "").replace(/\s*-\s*Google (Sheets|Spreadsheets)\s*$/i, "") : "";
  if (url && url !== openSheet) { openSheet = url; openTitle = title; cfg.lastOpen = { name: title || "Google Sheet", url }; saveSoon(); showSheet(); checkSheet(); }
}
function curSheetUrl() {
  if (isAuto()) return openSheet || (cfg.lastOpen && cfg.lastOpen.url) || (sheets()[0] && sheets()[0].url) || "";
  return (sheets()[+cfg.sheetIdx] || sheets()[0] || {}).url || "";
}
function showSheet() {
  const sel = $("sheetSel"), list = sheets();
  sel.innerHTML = '<option value="page">Auto — the sheet you have open</option>' + list.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join("");
  sel.value = isAuto() ? "page" : String(Math.min(+cfg.sheetIdx || 0, Math.max(0, list.length - 1)));
  $("sheetDel").disabled = isAuto();
  const u = curSheetUrl();
  $("file").innerHTML = u ? `Sheet: <b>${esc(isAuto() ? (openTitle || (cfg.lastOpen && cfg.lastOpen.name) || "Google Sheet") : (sheets()[+cfg.sheetIdx] || {}).name)}</b>` : '<span class="bad">No Google Sheet open — open it in Chrome, or + Add its link.</span>';
}
$("sheetSel").onchange = () => { cfg.sheetIdx = $("sheetSel").value === "page" ? "page" : +$("sheetSel").value; cfg.gid = ""; saveSoon(); showSheet(); pinged = ""; checkSheet(); };
$("sheetAdd").onclick = () => { $("sheetForm").classList.remove("hide"); $("newUrl").focus(); };
$("sheetCancel").onclick = () => $("sheetForm").classList.add("hide");
$("sheetSave").onclick = () => {
  const u = $("newUrl").value.trim();
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(u)) { alert("Paste the address of the Google Sheet (docs.google.com/spreadsheets/d/…)"); return; }
  sheets().push({ name: $("newName").value.trim() || "Sheet " + (sheets().length + 1), url: u });
  cfg.sheetIdx = sheets().length - 1; cfg.gid = ""; $("newUrl").value = ""; $("newName").value = ""; $("sheetForm").classList.add("hide");
  saveSoon(); showSheet(); pinged = ""; checkSheet();
};
$("sheetDel").onclick = () => { if (isAuto()) return; sheets().splice(+cfg.sheetIdx, 1); cfg.sheetIdx = "page"; saveSoon(); showSheet(); };
// subsheets + which columns the script found
async function checkSheet() {
  const u = curSheetUrl();
  if (!u || !cfg.url) { $("colInfo").textContent = cfg.url ? "" : "Set the web app link first (⚙ Settings)."; return; }
  const key = sheetKey(u) + "|" + gidOf(u) + "|" + (cfg.gid || "");
  if (key === pinged) return; pinged = key;
  const t = await send("tabs", { ss: u });
  if (t.ok) {
    const sel = $("tabSel");
    sel.innerHTML = '<option value="">The subsheet in the link</option>' + (t.tabs || []).map((x) => `<option value="${x.gid}">${esc(x.name)}</option>`).join("");
    sel.value = cfg.gid || "";
  }
  const v = await send("ping", { ss: u, gid: cfg.gid || "" });
  const c = v.cols || {};
  $("colInfo").innerHTML = v.ok ? `Tracking = <b>${c.tracking || "?"}</b> · Claim status = <b>${c.claim || "?"}</b>${c.claimName ? " (“" + esc(c.claimName) + "”)" : ""} · Order date = <b>${c.date || "—"}</b>` : `<span class="bad">${esc(v.error || "no answer")}</span>`;
}
$("tabSel").onchange = () => { cfg.gid = $("tabSel").value; saveSoon(); pinged = ""; checkSheet(); };
$("tabRef").onclick = () => { pinged = ""; checkSheet(); };

// ---------------- range / options ----------------
function rangeHint() {
  const f = parseInt($("from").value, 10) || 0, to = parseInt($("to").value, 10) || 0, n = parseInt($("count").value, 10) || 0;
  $("rangeHint").textContent = n && f ? `Rows ${f} – ${f + n - 1}` : f && to ? `Rows ${f} – ${to}` : f ? `From row ${f} down to the last row` : to ? `Rows 1 – ${to}` : "Empty = every row that has a tracking number, top to bottom.";
}
["from", "to", "count"].forEach((id) => ($(id).oninput = () => { cfg[id] = $(id).value.trim(); rangeHint(); saveSoon(); }));
$("checkSel").onchange = () => { cfg.check = $("checkSel").value; saveSoon(); };
$("revBtn").onclick = () => { cfg.rev = !cfg.rev; $("revBtn").classList.toggle("on", cfg.rev); saveSoon(); };
$("dateOn").onchange = () => { cfg.dateOn = $("dateOn").checked; saveSoon(); };
$("recheck").onchange = () => { cfg.recheck = $("recheck").checked; saveSoon(); };
$("ownWin").onchange = () => { cfg.ownWin = $("ownWin").checked; saveSoon(); };

// ---------------- start / test / pause / stop ----------------
async function go(test) {
  if (!cfg.url) { $("alert").textContent = "Set the Apps Script web app link first: ⚙ Settings › Google Sheet."; $("alert").classList.remove("hide"); return; }
  await findOpenSheet();
  const ss = curSheetUrl();
  let from = parseInt($("from").value, 10) || 0, to = parseInt($("to").value, 10) || 0; const n = parseInt($("count").value, 10) || 0;
  if (n && from) to = from + n - 1;
  if (from && to && from > to) { const x = from; from = to; to = x; }
  const r = await send("start", { test, p: { ss, gid: cfg.gid || "", from: from || "", to: to || "", check: $("checkSel").value, rev: !!cfg.rev } });
  if (!r.ok) { $("alert").textContent = r.error || "Could not start"; $("alert").className = "alert bad"; }
  refresh();
}
$("start").onclick = () => go(false);
$("test").onclick = () => go(true);
$("pause").onclick = async () => { await send(run && run.paused ? "resume" : "pause"); refresh(); };
$("stop").onclick = async () => { await send("stop"); refresh(); };
$("clearLog").onclick = async () => { await send("clearLog"); shownLog = ""; $("log").innerHTML = ""; };
$("copyLog").onclick = () => { navigator.clipboard.writeText($("log").innerText).catch(() => {}); };
$("debug").onclick = async () => {
  const r = await send("debug");
  const txt = r.ok ? r.text : "ERROR: " + (r.error || "no answer");
  try { await navigator.clipboard.writeText(txt); $("alert").textContent = r.ok ? "Debug info copied — paste it to Claude." : txt; } catch { $("alert").textContent = txt.slice(0, 300); }
  $("alert").className = "alert"; $("alert").classList.remove("hide");
};

// ---------------- live state ----------------
function steps(r) {
  const order = ["read", "search", "write", "done"];
  document.querySelectorAll(".st").forEach((e) => (e.className = "st"));
  if (!r) return;
  const at = r.running ? (r.phase === "write" ? 2 : r.phase === "read" ? 0 : 1) : 3;
  document.querySelectorAll(".st").forEach((e) => {
    const i = order.indexOf(e.dataset.step);
    if (r.phase === "error" && i === at) e.classList.add("bad");
    else if (i < at || (!r.running && r.phase !== "error")) e.classList.add("done");
    else if (i === at) e.classList.add("wait");
  });
}
function render(st) {
  run = st.run; const r = run;
  const going = !!(r && r.running);
  $("start").disabled = going; $("test").disabled = going; $("stop").disabled = !going;
  $("pause").disabled = !going; $("pause").textContent = r && r.paused ? "▶ Resume" : "⏸ Pause";
  ["sheetSel", "sheetAdd", "tabSel", "from", "to", "count", "checkSel", "revBtn", "dateOn", "recheck", "ownWin"].forEach((id) => ($(id).disabled = going));
  $("sOk").textContent = r ? r.tnOk : 0; $("sNf").textContent = r ? r.tnNf : 0;
  $("sLeft").textContent = r ? Math.max(0, r.total - r.rows) : 0; $("sWritten").textContent = r ? r.written : 0;
  steps(r);
  const cur = $("cur");
  if (going && r.cur) { cur.innerHTML = `${r.test ? "🧪 Test · " : ""}${r.paused ? "⏸ Paused · " : ""}Now: <b>${esc(r.cur)}</b> · row ${Math.min(r.rows + 1, r.total)} of ${r.total}`; cur.classList.remove("hide"); } else cur.classList.add("hide");
  const al = $("alert");
  if (r && !r.running && (r.msg || r.fatal || (r.problems || []).length)) {
    al.className = "alert" + (r.fatal || (r.problems || []).length ? " bad" : "");
    al.innerHTML = esc(r.msg) + (r.problems || []).map((p) => "<br>⚠ " + esc(p)).join("");
    al.classList.remove("hide");
  } else if (going) al.classList.add("hide");
  // log
  const key = (st.log || []).length + ":" + ((st.log || []).slice(-1)[0] || {}).t;
  if (key !== shownLog) {
    shownLog = key;
    const box = $("log"), atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    box.innerHTML = (st.log || []).map((l) => `<div class="${l.c || ""}">${new Date(l.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}  ${esc(l.m)}</div>`).join("");
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
}
let busyRefresh = false;
async function refresh() {
  if (busyRefresh || !cfg) return; busyRefresh = true;
  try { const st = await send("state"); if (st.ok) render(st); } finally { busyRefresh = false; }
}
(async () => {
  const st = await send("init");
  cfg = st.cfg || {};
  $("ver").innerHTML = "<b>v" + (st.ver || "") + "</b> · UPS claims → Google Sheet";
  fillMain(); render(st);
  if (!cfg.url) { $("alert").textContent = "First time: open ⚙ Settings and paste the Apps Script web app link (see “How to set up the script”)."; $("alert").classList.remove("hide"); }
  await findOpenSheet(); checkSheet();
  setInterval(refresh, 1000);
  setInterval(() => { if (isAuto() && !(run && run.running)) findOpenSheet(); }, 3000);
})();
