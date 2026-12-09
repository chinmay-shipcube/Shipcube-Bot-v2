const OLD_SCRIPT = 'Your Google <b>Apps Script is an old version</b> (needs v11). Open ⚙ Settings › Google Sheet › <b>How to update</b>.';
// ShipCube Bot v2 - side panel (controls; the background does the work)
const $ = (id) => document.getElementById(id);
const send = (op, extra) => new Promise((res) => chrome.runtime.sendMessage(Object.assign({ type: "panel", op }, extra || {}), (r) => { void chrome.runtime.lastError; res(r || {}); }));
let cfg = null, so = null, queue = null, logs = [];
let mode = "so";
try { mode = localStorage.getItem("scb.mode") || "so"; } catch {}
$("ver").innerHTML = "<b>v" + chrome.runtime.getManifest().version + "</b> · ShipHero → Google Sheet";

// ---------------- settings ----------------
async function saveCfg() { await send("saveCfg", { cfg }); }
let saveT = null;
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(saveCfg, 300); }
function fillMain() {
  $("speed").value = String(cfg.speed || 4);
  $("bulkSpeed").value = String(cfg.bulkSpeed || 2);
  $("from").value = cfg.so.from || ""; $("to").value = cfg.so.to || "";
  rangeHint(); cliMain(); showCols();
  $("skipDone").checked = cfg.so.skipDone !== false; $("errRun").checked = cfg.so.check === "error"; $("checkSel").value = cfg.so.check === "blank" ? "blank" : "all"; $("checkSel").disabled = $("errRun").checked; $("revBtn").classList.toggle("on", !!cfg.so.reverse);

  $("ownWin").checked = cfg.ownWindow !== false;
  $("paintOn").checked = !!cfg.so.paint; $("paintCol").value = cfg.so.paintColor || "#fbbc04"; if (window.paintShow) window.paintShow();
  showSheet();
}
// ---------------- which Google Sheet: "Auto" = the sheet open in the tab you're looking at (like the Tracking Bot),
// or one of your saved links. The Tab list then shows that spreadsheet's tabs.
let openSheet = "", openTitle = "";
const isAuto = () => cfg.so.sheetIdx === "page";
const sheetKey = (u) => ((u || "").match(/\/d\/([A-Za-z0-9_-]+)/) || [])[1] || "";
const gidOf = (u) => ((u || "").match(/[#&?]gid=(\d+)/) || [])[1] || "";
async function findOpenSheet() {
  let url = "", title = "";
  try {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (t && /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(t.url || "")) { url = t.url; title = (t.title || "").replace(/\s*-\s*Google (Sheets|Spreadsheets)\s*$/i, ""); }
  } catch {}
  if (url === openSheet) { if (title && title !== openTitle && !/^docs\.google\.com/.test(title)) { openTitle = title; showSheet(); } return; }
  if (/^docs\.google\.com/.test(title)) title = "";
  const before = openSheet; openSheet = url; openTitle = title;
  if (url) { cfg.so.lastOpen = { name: title || "Google Sheet", url }; saveSoon(); }
  showSheet();
  if (isAuto()) {
    if (sheetKey(url) !== sheetKey(before)) loadTabs(true);          // another spreadsheet
    else if (url && gidOf(url) !== gidOf(before)) { if (!cfg.so.pickTab) { markOpenTab(); detect(); } }   // another tab of the same one
  }
}
function sheets() { if (!Array.isArray(cfg.so.sheets)) cfg.so.sheets = []; return cfg.so.sheets; }
function curSheet() {
  if (isAuto()) return openSheet ? { name: openTitle || "Google Sheet", url: openSheet, auto: true }
    : cfg.so.lastOpen ? Object.assign({ last: true }, cfg.so.lastOpen) : sheets()[0] ? Object.assign({ last: true }, sheets()[0]) : null;
  return sheets()[+cfg.so.sheetIdx || 0] || sheets()[0] || null;
}
function showSheet() {
  const s = cfg && cfg.so; if (!s) return;
  if (s.sheetIdx == null || (!s.autoV1 && !s.running)) { if (!s.autoV1) { s.sheetIdx = "page"; s.autoV1 = 1; saveSoon(); } }
  const sel = $("sheetSel"), list = sheets();
  sel.innerHTML = '<option value="page">Auto — the sheet you have open</option>' + list.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join("");
  sel.value = isAuto() ? "page" : String(Math.min(+s.sheetIdx || 0, Math.max(0, list.length - 1)));
  $("sheetDel").disabled = isAuto();
  const c = curSheet();
  $("soFile").innerHTML = isAuto()
    ? (openSheet ? `<span class="ok">✓</span> Detected <b>${esc(openTitle || "Google Sheet")}</b> — the sheet in the tab you're looking at`
      : c ? `No Google Sheet open in this window — using the last one: <b>${esc(c.name)}</b>` : '<span class="warn">Open your Google Sheet in this window (or + Add its link).</span>')
    : (c ? "" : '<span class="warn">Click <b>+ Add</b> and paste your Google Sheet link.</span>');
  $("tabSel").options[0] && ($("tabSel").options[0].textContent = isAuto() ? "The subsheet you have open" : "The subsheet in the link");
}
$("sheetSel").onchange = async () => { const v = $("sheetSel").value; cfg.so.sheetIdx = v === "page" ? "page" : +v || 0; cfg.so.pickTab = ""; await saveCfg(); showSheet(); loadTabs(true); };
$("sheetAdd").onclick = () => { $("sheetForm").classList.toggle("hide"); if (!$("newUrl").value && openSheet) { $("newUrl").value = openSheet; $("newName").value = openTitle; } $("newUrl").focus(); };
$("sheetCancel").onclick = () => $("sheetForm").classList.add("hide");
$("sheetDel").onclick = async () => {
  const b = $("sheetDel");
  if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Remove?"; setTimeout(() => { delete b.dataset.armed; b.textContent = "🗑"; }, 3000); return; }
  if (isAuto()) return;
  sheets().splice(+cfg.so.sheetIdx || 0, 1); cfg.so.sheetIdx = sheets().length ? 0 : "page"; cfg.so.pickTab = ""; await saveCfg(); showSheet(); loadTabs(true);
};
$("sheetSave").onclick = async () => {
  const url = $("newUrl").value.trim();
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{10,}/.test(url)) { $("sheetOut").innerHTML = '<span class="bad">That isn\'t a Google Sheet link</span>'; return; }
  sheets().push({ name: $("newName").value.trim() || "Sheet " + (sheets().length + 1), url });
  cfg.so.sheetIdx = sheets().length - 1; cfg.so.pickTab = ""; await saveCfg();
  $("sheetOut").textContent = "Checking…";
  const r = await send("soTabs", { openSheet: url });
  if (r.ok) {
    if (!$("newName").value.trim() && r.file) { sheets()[cfg.so.sheetIdx].name = r.file; await saveCfg(); }
    $("sheetOut").textContent = ""; $("newUrl").value = ""; $("newName").value = ""; $("sheetForm").classList.add("hide");
  } else if (/Unknown action/i.test(r.error || "")) {      // the sheet is saved; only the subsheet list needs the new script
    $("sheetOut").textContent = ""; $("newUrl").value = ""; $("newName").value = ""; $("sheetForm").classList.add("hide");
  } else $("sheetOut").innerHTML = `<span class="bad">${esc(r.error)}</span>`;
  showSheet(); loadTabs(true);
};
$("speed").onchange = () => { cfg.speed = +$("speed").value; saveSoon(); if (so && so.running) send("soSpeed", { speed: cfg.speed }); };
$("bulkSpeed").onchange = () => { cfg.bulkSpeed = +$("bulkSpeed").value; saveSoon(); };
function rangeHint() {
  const f = parseInt(cfg.so.from, 10), t = parseInt(cfg.so.to, 10);
  if (f && t && t >= f) { $("count").value = String(t - f + 1); $("rangeHint").textContent = `Rows ${f}–${t} = ${t - f + 1} row${t > f ? "s" : ""}`; }
  else { if (document.activeElement !== $("count")) $("count").value = ""; $("rangeHint").textContent = f ? `From row ${f} to the last order` : t ? `From the first row to row ${t}` : "Every row of the sheet"; }
  if (f && t && t < f) $("rangeHint").innerHTML = '<span class="bad">“to” is smaller than “from”</span>';
}
$("from").oninput = () => {
  cfg.so.from = $("from").value.replace(/\D/g, "");
  const n = parseInt($("count").value, 10), f = parseInt(cfg.so.from, 10);
  if (n && f && !cfg.so.to) { cfg.so.to = String(f + n - 1); $("to").value = cfg.so.to; }
  rangeHint(); saveSoon();
};
$("to").oninput = () => { cfg.so.to = $("to").value.replace(/\D/g, ""); rangeHint(); saveSoon(); if (typeof detect === "function") detect(); };
$("count").oninput = () => {
  const n = parseInt($("count").value.replace(/\D/g, ""), 10), f = parseInt(cfg.so.from, 10) || 1;
  if (!cfg.so.from && n) { cfg.so.from = "1"; $("from").value = "1"; }
  cfg.so.to = n ? String(f + n - 1) : ""; $("to").value = cfg.so.to; rangeHint(); saveSoon();
};
$("checkSel").onchange = () => { cfg.so.check = $("checkSel").value; saveSoon(); };
$("errRun").onchange = () => { cfg.so.check = $("errRun").checked ? "error" : $("checkSel").value; $("checkSel").disabled = $("errRun").checked; saveSoon(); };
$("revBtn").onclick = () => { cfg.so.reverse = !cfg.so.reverse; $("revBtn").classList.toggle("on", cfg.so.reverse); saveSoon(); };
$("skipDone").onchange = () => { cfg.so.skipDone = $("skipDone").checked; saveSoon(); };
$("soRetry").onclick = async () => { if (so && so.running) return; syncMain(); await saveCfg(); send("soRetry"); };

(function () {                                      // 🎨 colour my rows: a Google-Sheets-style fill colour palette under the row selection
  const G = [["#000000","#434343","#666666","#999999","#b7b7b7","#cccccc","#d9d9d9","#efefef","#f3f3f3","#ffffff"],
    ["#980000","#ff0000","#ff9900","#ffff00","#00ff00","#00ffff","#4a86e8","#0000ff","#9900ff","#ff00ff"],
    ["#e6b8af","#f4cccc","#fce5cd","#fff2cc","#d9ead3","#d0e0e3","#c9daf8","#cfe2f3","#d9d2e9","#ead1dc"],
    ["#dd7e6b","#ea9999","#f9cb9c","#ffe599","#b6d7a8","#a2c4c9","#a4c2f4","#9fc5e8","#b4a7d6","#d5a6bd"],
    ["#cc4125","#e06666","#f6b26b","#ffd966","#93c47d","#76a5af","#6d9eeb","#6fa8dc","#8e7cc3","#c27ba0"],
    ["#a61c00","#cc0000","#e69138","#f1c232","#6aa84f","#45818e","#3c78d8","#3d85c6","#674ea7","#a64d79"],
    ["#85200c","#990000","#b45f06","#bf9000","#38761d","#134f5c","#1155cc","#0b5394","#351c75","#741b47"],
    ["#5b0f00","#660000","#783f04","#7f6000","#274e13","#0c343d","#1c4587","#073763","#20124d","#4c1130"]];
  const STD = ["#000000","#ffffff","#4285f4","#ea4335","#fbbc04","#34a853","#ff6d01","#46bdc6"];
  const pop = $("paintPop");
  const cur = () => ($("paintCol").value || "#fbbc04").toLowerCase();
  const paintShow = () => { $("paintSwatch").style.background = cur(); };
  const set = (c) => { $("paintCol").value = c; cfg.so.paintColor = c; cfg.so.paint = true; $("paintOn").checked = true; paintShow(); saveSoon(); build(); };
  const dot = (c) => `<span data-c="${c}" title="${c}" style="width:20px;height:20px;border-radius:50%;background:${c};cursor:pointer;border:1px solid rgba(128,128,128,.55);display:inline-flex;align-items:center;justify-content:center;font-size:12px;color:${/^#(0|1|2|3|4|5|6)/i.test(c) && c !== "#ffff00" ? "#fff" : "#000"}">${cur() === c ? "&#10003;" : ""}</span>`;
  const grid = (rows) => rows.map((r) => `<div style="display:flex;gap:4px;margin-bottom:4px">${r.map(dot).join("")}</div>`).join("");
  function build() {
    pop.innerHTML = `<div id="paintReset" style="cursor:pointer;font-size:12px;margin-bottom:8px">&#10006; Reset (no colour)</div>${grid(G.slice(0, 2))}<div style="height:4px"></div>${grid(G.slice(2))}<div class="hint" style="margin:6px 0 4px;text-transform:uppercase;letter-spacing:.04em">Standard</div>${grid([STD])}
      <div class="hint" style="margin:6px 0 4px;text-transform:uppercase;letter-spacing:.04em">Custom</div><label style="cursor:pointer;font-size:12px;display:flex;align-items:center;gap:6px"><input type="color" id="paintCustom" value="${cur()}" style="width:28px;height:22px;padding:0;border:none;background:none"> Pick any colour…</label>`;
    $("paintCustom").oninput = () => { $("paintCol").value = $("paintCustom").value; cfg.so.paintColor = $("paintCustom").value; cfg.so.paint = true; $("paintOn").checked = true; paintShow(); saveSoon(); };
    $("paintReset").onclick = () => { cfg.so.paint = false; $("paintOn").checked = false; pop.classList.add("hide"); saveSoon(); };
  }
  pop.onclick = (e) => { const c = e.target.closest("[data-c]"); if (c) { set(c.dataset.c); pop.classList.add("hide"); } };
  $("paintBtn").onclick = (e) => { e.stopPropagation(); build(); pop.classList.toggle("hide"); };
  document.addEventListener("click", (e) => { if (!pop.contains(e.target) && e.target !== $("paintBtn")) pop.classList.add("hide"); });
  $("paintOn").onchange = () => { cfg.so.paint = $("paintOn").checked; saveSoon(); };
  window.paintShow = paintShow;
})();
$("showBulk").onchange = () => { cfg.showBulk = $("showBulk").checked; saveSoon(); setMode(cfg.showBulk ? mode : "so"); };
$("ownWin").onchange = () => { cfg.ownWindow = $("ownWin").checked; saveSoon(); };

function openSettings() {
  $("main").classList.add("hide"); $("settings").classList.remove("hide"); showSteps(); window.scrollTo(0, 0);
  const s = cfg.so;
  $("cUrl").value = cfg.url || ""; $("cToken").value = cfg.token || "";
  $("bUrl").value = cfg.bulkUrl || ""; $("bToken").value = cfg.bulkToken || "";

  $("soVal").value = s.value || "Completed"; $("soErr").value = s.errValue || "Error"; $("soAl").value = s.alreadyValue || "Already Fulfilled";
  $("soUrl").value = s.url || ""; $("soToken").value = s.token || "";
  $("soundS").checked = cfg.sound !== false;
  $("showBulk").checked = !!cfg.showBulk;
  cliEdit = Math.max(0, clients().findIndex((c) => c.name === cfg.so.client)); cliShow();
  $("saveOut").textContent = ""; $("testSoOut").textContent = ""; $("testBulkOut").textContent = "";
}
function readSettings() {
  const L = (v) => String(v || "").toUpperCase().replace(/[^A-Z]/g, "");
  cfg.url = $("cUrl").value.trim(); cfg.token = $("cToken").value.trim() || "shipcube";
  cfg.bulkUrl = $("bUrl").value.trim(); cfg.bulkToken = $("bToken").value.trim() || "shipcube";
  Object.assign(cfg.so, {

    value: $("soVal").value.trim() || "Completed", errValue: $("soErr").value.trim() || "Error", alreadyValue: $("soAl").value.trim() || "Already Fulfilled",
    url: $("soUrl").value.trim(), token: $("soToken").value.trim(),
  });
}
function showSteps() {
  const set = !$("settings").classList.contains("hide");
  $("steps").classList.toggle("hide", set || mode !== "so"); $("bsteps").classList.toggle("hide", set || mode !== "bulk");
  $("gear").textContent = set ? "← Back" : "⚙ Settings";
}
function closeSettings() {
  if (isDirty && !$("closeSet").dataset.armed) { $("closeSet").dataset.armed = "1"; $("saveOut").innerHTML = '<span class="warn">● Unsaved changes — click Save, or Back again to throw them away</span>'; setTimeout(() => delete $("closeSet").dataset.armed, 4000); return; }
  delete $("closeSet").dataset.armed; isDirty = false;
  $("settings").classList.add("hide"); $("main").classList.remove("hide"); showSteps(); fillMain(); }

$("gear").onclick = () => ($("settings").classList.contains("hide") ? openSettings() : closeSettings());
$("closeSet").onclick = closeSettings;
// ---------------- clients (each with its own box rules) ----------------
// Stored as text (same format the bot always used):  rules "5 = 12X6X4\n10 = …\n* = 13x10x8_BOX"
//   sub (product rules) "shampoo, conditioner => 3 = 12X6X4 ; * = 14x10x6 Box" one per line, "# " in front = switched off
// The settings page edits them as rows: "1 – [5] units → [box]" … "Above [18] units → [box]".
const KITSCH_SUB = "shampoo, conditioner => 3 = 12X6X4 ; * = 14x10x6 Box\nbrush => 3 = 12X6X4 ; * = 14x10x6 Box\n504261 => * = 14x10x6 Box\nglazey => * = 14x10x6 Box";
const KNOWN_BOXES = ["12X6X4", "10x9x4 Box", "12x9x4 Box", "13x10x8_BOX", "14x10x6 Box", "6x6x6 Box"];
const KNOWN_FRESNO = ["Kitsch 6X6X6", "Kitsch 10x8x3", "Kitsch 12X6X4", "Kitsch 12x9x5"];
const DEF_CLIENTS = {
  ramona: () => [{ name: "Kitsch", match: "kitsch", rules: "5 = 12X6X4\n10 = 10x9x4 Box\n18 = 12x9x4 Box\n* = 13x10x8_BOX", sub: KITSCH_SUB }],
  fresno: () => [{ name: "Kitsch", match: "kitsch", rules: "3 = Kitsch 6X6X6\n10 = Kitsch 10x8x3\n20 = Kitsch 12X6X4\n* = Kitsch 12x9x5", sub: "" }],
};
const WH_NAME = { ramona: "Ramona", fresno: "Fresno" };
let cliEdit = 0, ed = null;
const curWh = () => (cfg.so.wh === "fresno" ? "fresno" : "ramona");
function clients() { if (!Array.isArray(cfg.so.clients) || !cfg.so.clients.length) cfg.so.clients = DEF_CLIENTS[curWh()](); return cfg.so.clients; }
// switch warehouse: the active warehouse's clients live in cfg.so.clients (what the bot uses), the other one waits in cfg.so.whData
function setWh(w) {
  if (w !== "fresno") w = "ramona";
  if (w === curWh()) return whShow();
  cfg.so.whData = cfg.so.whData || {};
  cfg.so.whData[curWh()] = { clients: clients(), client: cfg.so.client };
  const d = cfg.so.whData[w];
  cfg.so.clients = d && Array.isArray(d.clients) && d.clients.length ? d.clients : DEF_CLIENTS[w]();
  cfg.so.client = (d && d.client) || cfg.so.clients[0].name;
  delete cfg.so.whData[w];
  cfg.so.wh = w;
  saveCfg(); whShow(); cliMain();
  if (!$("settings").classList.contains("hide")) { cliEdit = Math.max(0, clients().findIndex((c) => c.name === cfg.so.client)); cliShow(); }
  if (typeof renderSO === "function") try { renderSO(); } catch {}
}
function whShow() {
  document.querySelectorAll(".whseg button").forEach((b) => b.classList.toggle("on", b.dataset.wh === curWh()));
}
document.querySelectorAll("#whSeg button").forEach((b) => (b.onclick = () => setWh(b.dataset.wh)));
document.querySelectorAll("#whSeg2 button").forEach((b) => (b.onclick = () => {
  if (b.dataset.wh === curWh()) return;
  if (qtyBad || subBad.find(Boolean)) { $("saveOut").innerHTML = '<span class="bad">Fix the box rules (⚠ in red) before switching warehouse</span>'; return; }
  if (isDirty) { cliStore(); }               // edits of this warehouse are kept (and saved with the switch)
  setWh(b.dataset.wh); $("saveOut").innerHTML = `<span class="ok">Now editing ${WH_NAME[curWh()]} rules</span>`;
}));
const subOf = (c) => (c.sub != null ? String(c.sub) : /kitsch/i.test((c.name || "") + " " + (c.match || "")) ? KITSCH_SUB : "");
// text <-> rows.  rows = [{ max: number, box }, …, { max: null, box }]  (the last one is always "Above")
function parseTiers(text, sep) {
  const rows = [];
  let above = null;
  String(text || "").split(sep).map((l) => l.trim()).filter(Boolean).forEach((l) => {
    const m = l.match(/^(\d+|\*)\s*=\s*(.*)$/); if (!m) return;
    if (m[1] === "*") above = m[2].trim(); else rows.push({ max: parseInt(m[1], 10), box: m[2].trim() });
  });
  rows.sort((a, b) => a.max - b.max);
  rows.push({ max: null, box: above || "" });
  return rows;
}
const tiersText = (rows, sep) => rows.filter((r) => r.box.trim()).map((r) => `${r.max == null ? "*" : r.max} = ${r.box.trim()}`).join(sep);
function parseSubs(text) {
  return String(text || "").split(/\n/).map((l) => l.trim()).filter((l) => l.replace(/^#\s*/, "").includes("=>")).map((l) => {
    const on = !l.startsWith("#"); const [kw, r] = l.replace(/^#\s*/, "").split("=>");
    return { on, keys: kw.trim(), rows: parseTiers(r, /;/) };
  });
}
const subsText = (subs) => subs.filter((x) => x.keys.trim() && x.rows.some((r) => r.box.trim())).map((x) => `${x.on ? "" : "# "}${x.keys.trim()} => ${tiersText(x.rows, " ; ")}`).join("\n");
// "1–5 → 12X6X4 · 6–10 → … · above 18 → …"
function tiersSummary(rows) {
  let from = 1; const out = [];
  rows.forEach((r) => {
    if (!r.box.trim()) return;
    if (r.max == null) out.push(`${from === 1 ? "any qty" : "above " + (from - 1)} → ${r.box}`);
    else { out.push(`${from === r.max ? from : from + "–" + r.max} → ${r.box}`); from = r.max + 1; }
  });
  return out.join(" · ");
}
// problems in a row list ("" = fine)
function tiersProblem(rows) {
  let prev = 0;
  for (const r of rows) {
    if (r.max == null) break;
    if (!Number.isInteger(r.max) || r.max < 1) return "every row needs a number of units";
    if (r.max <= prev) return `the rows must go up: ${r.max} comes after ${prev}`;
    if (!r.box.trim()) return `pick a box for ${prev + 1}–${r.max} units`;
    prev = r.max;
  }
  return "";
}
// one editable row list (used for the quantity rules AND each product rule)
function tierEditor(host, rows, onChange) {
  host.innerHTML = "";
  const box = document.createElement("div"); box.className = "tiers"; host.appendChild(box);
  const lastMax = () => { const n = rows.filter((r) => r.max != null); return n.length ? n[n.length - 1].max : 0; };
  const labels = () => {                       // refresh the "6 –" labels and the Above number without re-drawing (keeps the cursor)
    let from = 1;
    [...box.children].forEach((el, i) => {
      const r = rows[i];
      if (r.max == null) { const a = el.querySelector(".mx"); if (a && document.activeElement !== a) a.value = lastMax() || ""; el.querySelector(".rng").textContent = rows.length === 1 ? "Any number of" : "Above"; }
      else { el.querySelector(".rng").textContent = `${from} –`; from = (Number.isInteger(r.max) ? r.max : from) + 1; }
    });
    const bad = tiersProblem(rows);
    [...box.querySelectorAll(".mx")].forEach((x) => x.classList.remove("err"));
    if (bad) { let prev = 0; rows.forEach((r, i) => { if (r.max == null) return; if (!Number.isInteger(r.max) || r.max <= prev) box.children[i].querySelector(".mx").classList.add("err"); prev = Number.isInteger(r.max) ? r.max : prev; }); }
    onChange(bad);
  };
  rows.forEach((r, i) => {
    const el = document.createElement("div"); el.className = "tier" + (r.max == null ? " above" : "");
    const last = r.max == null;
    el.innerHTML = `<span class="rng"></span>` +
      (last && rows.length === 1 ? "" : `<input class="mx" type="number" min="1" step="1" inputmode="numeric" placeholder="${last ? "0" : "units"}" title="${last ? "Type the number: it becomes “Above N” and the row above ends at N" : "Up to this many units"}">`) +
      `<span class="u">units</span><span class="ar">→</span><input class="bx" list="boxList" placeholder="${last ? "box (empty = stop with an error)" : "box name"}" spellcheck="false">` +
      (last ? `<span class="xs"></span>` : `<button class="x" title="Remove this row">✕</button>`);
    const mx = el.querySelector(".mx"), bx = el.querySelector(".bx");
    if (mx) mx.value = last ? lastMax() || "" : r.max;
    bx.value = r.box;
    if (mx) mx.oninput = () => {
      const v = parseInt(mx.value, 10);
      if (last) { const prev = rows.filter((x) => x.max != null).pop(); if (prev && !isNaN(v)) prev.max = v; const pm = box.children[rows.indexOf(prev)]; if (pm) pm.querySelector(".mx").value = isNaN(v) ? "" : v; }
      else r.max = isNaN(v) ? NaN : v;
      labels();
    };
    bx.oninput = () => { r.box = bx.value; labels(); };
    const x = el.querySelector(".x");
    if (x) x.onclick = () => { rows.splice(i, 1); tierEditor(host, rows, onChange); };
    box.appendChild(el);
  });
  const add = document.createElement("button"); add.className = "sm"; add.textContent = "+ Add row";
  add.title = "Adds a row before “Above”";
  add.onclick = () => {
    const m = lastMax(); rows.splice(rows.length - 1, 0, { max: m + 5, box: "" });
    tierEditor(host, rows, onChange);
    const ins = host.querySelectorAll(".tier:not(.above) .bx"); if (ins.length) ins[ins.length - 1].focus();
  };
  host.appendChild(add);
  labels();
}
function boxList() {
  const set = new Set(curWh() === "fresno" ? KNOWN_FRESNO : KNOWN_BOXES);
  clients().forEach((c) => { parseTiers(c.rules, /\n/).forEach((r) => r.box && set.add(r.box)); parseSubs(subOf(c)).forEach((x) => x.rows.forEach((r) => r.box && set.add(r.box))); });
  if (ed) { ed.qty.forEach((r) => r.box && set.add(r.box.trim())); }
  $("boxList").innerHTML = [...set].filter(Boolean).map((b) => `<option value="${esc(b)}">`).join("");
}
let qtyBad = "", subBad = [];
function rulesMsg() {
  const msg = qtyBad ? `Box by quantity: ${qtyBad}` : subBad.find(Boolean) || "";
  $("rulesMsg").innerHTML = msg ? `<span class="bad">⚠ ${esc(msg)}</span>` : `<span class="ok">✓</span> ${esc(tiersSummary(ed.qty))}`;
}
function drawSubs() {
  const host = $("subRules"); host.innerHTML = ""; subBad = [];
  if (!ed.subs.length) host.innerHTML = '<div class="hint" style="margin:2px 0 6px">No product rules — the box is chosen by quantity only.</div>';
  ed.subs.forEach((x, i) => {
    const card = document.createElement("div"); card.className = "prule" + (x.on ? "" : " off");
    card.innerHTML = `<div class="row" style="gap:6px;flex-wrap:nowrap"><label title="Switch this rule on/off"><input type="checkbox" class="on"></label>
      <input class="kw" placeholder="words or SKUs, e.g. shampoo, conditioner, 504261" spellcheck="false" style="flex:1;min-width:0"><button class="x" title="Delete this product rule">🗑</button></div><div class="pt"></div>`;
    card.querySelector(".on").checked = x.on;
    card.querySelector(".kw").value = x.keys;
    card.querySelector(".on").onchange = (e) => { x.on = e.target.checked; card.classList.toggle("off", !x.on); dirty(); };
    card.querySelector(".kw").oninput = (e) => { x.keys = e.target.value; dirty(); };
    card.querySelector(".x").onclick = () => { ed.subs.splice(i, 1); drawSubs(); dirty(); };
    tierEditor(card.querySelector(".pt"), x.rows, (bad) => { subBad[i] = bad ? `Product rule “${x.keys || "?"}”: ${bad}` : ""; rulesMsg(); dirty(); });
    host.appendChild(card);
  });
  rulesMsg();
}
function cliShow() {
  const list = clients(); if (cliEdit >= list.length) cliEdit = 0;
  $("cliSel").innerHTML = list.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join("");
  $("cliSel").value = String(cliEdit);
  const c = list[cliEdit]; $("cliName").value = c.name || "";
  ed = { qty: parseTiers(c.rules, /\n/), subs: parseSubs(subOf(c)) };
  drawing = true;
  boxList();
  tierEditor($("qtyRules"), ed.qty, (bad) => { qtyBad = bad; rulesMsg(); dirty(); });
  drawSubs();
  drawing = false; clean();
}
function cliStore() {
  const c = clients()[cliEdit]; if (!c || !ed) return;
  c.name = $("cliName").value.trim() || c.name || "Client";
  c.rules = tiersText(ed.qty, "\n");
  c.sub = subsText(ed.subs);
}
function cliMain() {
  const list = clients(); const sel = $("cliMain");
  sel.innerHTML = list.map((c) => `<option>${esc(c.name)}</option>`).join("");
  if (!list.some((c) => c.name === cfg.so.client)) cfg.so.client = list[0].name;
  sel.value = cfg.so.client;
  const c = list.find((x) => x.name === cfg.so.client);
  const np = c ? parseSubs(subOf(c)).filter((x) => x.on).length : 0;
  whShow();
  $("cliInfo").innerHTML = c ? `<b>${WH_NAME[curWh()]}</b> boxes: ${esc(tiersSummary(parseTiers(c.rules, /\n/)))}${np ? ` · <span title="${esc(parseSubs(subOf(c)).filter((x) => x.on).map((x) => x.keys + ": " + tiersSummary(x.rows)).join("\n"))}">+ ${np} product rule${np > 1 ? "s" : ""}</span>` : ""}` : "";
}
// "unsaved changes" marker on the Save bar
let isDirty = false, drawing = false;
function dirty() { if (!ed || drawing) return; isDirty = true; $("saveOut").innerHTML = '<span class="warn">● Unsaved changes</span>'; }
function clean() { isDirty = false; }
$("settings").addEventListener("input", (e) => { if (e.target.closest(".set") && !["showBulk", "soundS"].includes(e.target.id)) dirty(); });   // those two save at once
$("cliMain").onchange = () => { cfg.so.client = $("cliMain").value; cliMain(); saveSoon(); };
$("cliSel").onchange = () => { cliStore(); cliEdit = +$("cliSel").value; cliShow(); };
$("cliAdd").onclick = () => { cliStore(); clients().push({ name: "New client", match: "", rules: "5 = 12X6X4\n* = 12x9x4 Box", sub: "" }); cliEdit = clients().length - 1; cliShow(); dirty(); $("cliName").select(); };
$("subAdd").onclick = () => { ed.subs.push({ on: true, keys: "", rows: [{ max: 3, box: "" }, { max: null, box: "" }] }); drawSubs(); dirty(); const k = $("subRules").querySelectorAll(".kw"); k[k.length - 1].focus(); };
$("cliDel").onclick = () => {
  if (clients().length < 2) { $("saveOut").innerHTML = '<span class="bad">Keep at least one client</span>'; return; }
  if (!$("cliDel").dataset.armed) { $("cliDel").dataset.armed = "1"; $("cliDel").textContent = "Delete?"; setTimeout(() => { delete $("cliDel").dataset.armed; $("cliDel").textContent = "🗑"; }, 3000); return; }
  clients().splice(cliEdit, 1); cliEdit = 0; cliShow(); dirty();
};
$("saveSet").onclick = async () => {
  if (qtyBad || subBad.find(Boolean)) { $("saveOut").innerHTML = `<span class="bad">Not saved — fix the box rules first (⚠ in red)</span>`; $("boxCard").scrollIntoView({ block: "start", behavior: "smooth" }); return; }
  readSettings(); cliStore();
  for (const c of clients()) {
    if (!parseTiers(c.rules, /\n/).some((r) => r.box)) { $("saveOut").innerHTML = `<span class="bad">${esc(c.name)}: add at least one box</span>`; return; }
  }
  const names = clients().map((c) => c.name.toLowerCase());
  if (new Set(names).size !== names.length) { $("saveOut").innerHTML = '<span class="bad">Two clients have the same name</span>'; return; }
  await saveCfg(); cliShow(); cliMain(); $("saveOut").innerHTML = '<span class="ok">Saved ✓</span>';
};
$("testBulk").onclick = async () => { readSettings(); await saveCfg(); $("testBulkOut").textContent = "…"; const r = await send("testSheet", { which: "bulk" }); $("testBulkOut").innerHTML = !r.ok ? `<span class="bad">✗ ${esc(r.error)}</span>` : r.version >= 11 ? `<span class="ok">✓ Connected — script v${r.version} (up to date)</span>` : `<span class="bad">Connected, but the script is OLD (${r.version ? "v" + r.version : "before v11"}). Update it — steps below.</span>`; $("howTo").open = !(r.ok && r.version >= 11); };
$("testSo").onclick = async () => {
  readSettings(); await saveCfg(); $("testSoOut").textContent = "Reading…";
  const r = await send("testSheet", { which: "so", openSheet: (curSheet() || {}).url || "" });
  $("testSoOut").innerHTML = r.ok
    ? `<span class="ok">✓ ${esc(r.file || "")} › ${esc(r.sheet)} · Order Id ${r.cols ? r.cols.id || "—" : "?"} · Order Number ${r.cols ? r.cols.order : "?"} · Status ${r.cols ? r.cols.status : "?"} · last row ${r.last}</span>\n` + ((r.items || []).map((x) => `row ${x.row}: ${x.id ? x.id + " · " : ""}${x.order} · ${x.status || "(empty)"}${x.sci ? "  ⚠ number lost (E+)" : ""}`).join("\n") || "(no orders in those rows)")
    : `<span class="bad">✗ ${r.error}${/Unknown action/i.test(r.error || "") ? " — update the Apps Script to v6" : ""}</span>`;
};

function syncMain() {
  cfg.speed = +$("speed").value || 4; cfg.bulkSpeed = +$("bulkSpeed").value || 2;
  cfg.so.from = $("from").value.replace(/\D/g, ""); cfg.so.to = $("to").value.replace(/\D/g, "");
  cfg.so.skipDone = $("skipDone").checked; cfg.so.check = $("errRun").checked ? "error" : $("checkSel").value; cfg.ownWindow = $("ownWin").checked; cfg.so.paint = $("paintOn").checked; cfg.so.paintColor = $("paintCol").value;
  if ($("cliMain").value) cfg.so.client = $("cliMain").value;
  cfg.so.manualCols = $("soManual").checked;
  if (cfg.so.manualCols) { cfg.so.idCol = colL($("soId").value); cfg.so.orderCol = colL($("soOrd").value); cfg.so.statusCol = colL($("soSt").value); }
}
// ---------------- mode ----------------
function setMode(m) {
  if (!(cfg && cfg.showBulk)) m = "so";            // Bulk ship hidden (⚙ Settings → Panel): always Single orders
  $("modeSeg").classList.toggle("hide", !(cfg && cfg.showBulk));
  mode = m; try { localStorage.setItem("scb.mode", m); } catch {}
  document.querySelectorAll("#modeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
  $("soView").classList.toggle("hide", m !== "so"); $("bulkView").classList.toggle("hide", m !== "bulk");
  showSteps();
}
document.querySelectorAll("#modeSeg button").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

// ---------------- buttons ----------------
// what the run depends on (speed and "own window" are not part of it: changing them keeps ▶ Resume / ▶ Continue)
function sigNow() {
  const sh = curSheet();
  return JSON.stringify([sh ? sh.url : "", $("tabSel").value, $("from").value.trim(), $("to").value.trim(), $("count").value.trim(),
    $("soManual").checked ? [$("soId").value, $("soOrd").value, $("soSt").value].join(",").toUpperCase() : "",
    $("errRun").checked ? "error" : $("checkSel").value, !!cfg.so.reverse, $("cliMain").value, curWh()]);
}
const settingsChanged = () => !!(so && !so.sig && !so.running && so.items && so.items.length - so.pos + (so.retry || []).length > 0) ||       // an unfinished run saved by an older version: no way to tell, so a new Start is safer than Continue
  !!(so && so.sig && (so.running || (so.items && so.items.length - so.pos + (so.retry || []).length > 0)) && so.sig !== sigNow());
$("soStart").onclick = async () => {
  const changed = settingsChanged();
  if (so && so.running && so.paused && !changed) { syncMain(); return send("soResume", { speed: cfg.speed }); }
  await findOpenSheet();
  if (!curSheet()) { $("soFile").innerHTML = '<span class="bad">Open your Google Sheet in this window first (or + Add its link).</span>'; return; }
  syncMain(); await saveCfg();
  if (changed && so && so.running) await send("soStop");          // changed settings = a NEW run: the paused one is ended (its tabs close)
  send("soStart", { fresh: changed, openSheet: curSheet().url, speed: cfg.speed, sig: sigNow() });
};
$("soFresh").onclick = async () => { if (so && so.running) return; await findOpenSheet(); syncMain(); await saveCfg(); send("soStart", { fresh: true, openSheet: (curSheet() || {}).url || "", speed: cfg.speed, sig: sigNow() }); };
$("soPause").onclick = () => { if (so && so.paused) { syncMain(); send("soResume", { speed: cfg.speed }); } else send("soPause"); };
$("soStop").onclick = () => send("soStop");
$("bGen").onclick = async () => { syncMain(); await saveCfg(); send("bulkStart", { mode: "gen" }); };
$("bDl").onclick = async () => { syncMain(); await saveCfg(); send("bulkStart", { mode: "dl" }); };
$("bStop").onclick = () => send("bulkStop");
$("clearLog").onclick = () => send("clearLog");
$("copyLog").onclick = () => navigator.clipboard.writeText(logs.map((l) => `${new Date(l.t).toLocaleTimeString()}  ${l.m}`).join("\n"));

// ---------------- render ----------------
const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
function step(k, st) { const el = document.querySelector(`[data-step="${k}"]`); if (el) el.className = "st" + (st ? " " + st : ""); }
const STAGE = { load: "loading", search: "searching", open: "opening", pack: "packing items", box: "choosing box", complete: "completing" };
let soProbsHtml = "";
// ShipHero's "The order is fulfilled…" / "already shipped" (not "not fulfilled" / "unfulfilled")
const isFulfilledMsg = (m) => { m = String(m || ""); return /\bfulfill?ed\b|already\s+(been\s+)?(shipped|fulfill?ed)/i.test(m) && !/\bnot\s+(been\s+|yet\s+)?fulfill?ed\b/i.test(m); };
function renderSO() {
  const s = so;
  const left = s ? (s.items.length - s.pos) + (s.retry || []).length : 0;
  const active = s ? Object.entries(s.active || {}) : [];
  $("sOk").textContent = s ? s.ok + (s.dryOk ? ` +${s.dryOk}` : "") : 0;
  $("sFail").textContent = s ? s.fail : 0;
  $("sLeft").textContent = s ? left + active.length : 0;
  $("sWritten").textContent = s ? s.written : 0;
  const running = !!(s && s.running);
  const chg = settingsChanged();
  $("soStart").textContent = chg ? "▶ Start" : running && s.paused ? "▶ Resume" : (!running && s && left > 0 ? "▶ Continue" : "▶ Start");
  $("soStart").classList.toggle("hide", running && !(s.paused && chg));      // paused + settings changed: ▶ Start (new run) replaces ▶ Resume          // while running (or paused) only Pause/Resume + Stop show
  $("soPause").classList.toggle("hide", !!(running && s.paused && chg)); $("soPause").disabled = !running; $("soPause").textContent = s && s.paused ? "▶ Resume" : "⏸ Pause";
  $("soStop").disabled = !running; $("soFresh").disabled = running;
  { // status pill + progress bar
    const total = s ? s.items.length : 0, done = s ? Math.min(total, s.ok + s.fail + (s.dryOk || 0)) : 0, pct = total ? Math.round(done / total * 100) : 0;
    const pill = $("soPill"), fin = !!(s && s.finishedAt && !running);
    pill.className = "pill" + (running ? (s.paused ? " pause" : " run") : fin ? (s.fail ? " err" : " done") : "");
    pill.textContent = running ? (s.paused ? "⏸ Paused" : `● Running · ${active.length} tab${active.length === 1 ? "" : "s"}`) : fin ? (s.fail ? `Done · ${s.fail} failed` : "✓ Done") : (s && left > 0 ? "Stopped" : "Ready");
    $("soBar").style.width = pct + "%"; $("soProgTx").textContent = total ? `${done} / ${total} · ${pct}%` : "";
  }
  const nf = s && !running ? (s.failed || []).filter((f) => f.item).length : 0;          // ↻ Retry failed after a run
  $("soRetry").classList.toggle("hide", !nf); $("soRetry").textContent = `↻ Retry failed (${nf})`;
  // speed
  const d = s && s.durations && s.durations.length ? s.durations.reduce((a, b) => a + b, 0) / s.durations.length : 0;
  $("rate").textContent = running && d ? `≈ ${(60000 / d * Math.max(1, active.length)).toFixed(1)} orders/min` : "";
  // steps
  step("read", s ? "done" : ""); step("work", running ? (s.paused ? "wait" : "done") : s && s.finishedAt ? "done" : "");
  step("write", s && s.writes && s.writes.length ? "wait" : s && s.written ? "done" : ""); step("done", s && s.finishedAt && !running ? (s.fail ? "bad" : "done") : "");
  // tabs
  $("soTabs").innerHTML = active.map(([id, a], i) => `<div class="go" data-tab="${esc(id)}" title="Click: show this ShipHero tab"><i>${i + 1}</i> <span class="lnk" data-row="${a.item.row}" title="Click: show this row in the sheet">row ${a.item.row}</span> · <b>${esc(a.item.order || a.item.id)}</b> <span class="muted">${STAGE[a.stage] || (a.via === "search" ? "searching" : "opening")}</span></div>`).join("")
    + (s && s.paused ? `<div class="warn">Paused — ${(s.idle || []).length} tab(s) waiting</div>` : "")
    + (s && s.writes && s.writes.length ? `<div class="${s.wstuck ? "bad" : "muted"}">⏳ ${s.writes.length} result(s) waiting to be written to the sheet…${s.werr ? ` (${esc(s.werr)})` : ""} <button id="wNow" style="padding:2px 8px">Write now</button> <button id="wCopy" style="padding:2px 8px">Copy results</button></div>` : "");
  if ($("wNow")) { $("wNow").onclick = () => send("soWriteNow"); $("wCopy").onclick = () => navigator.clipboard.writeText("Row\tOrder\tStatus\n" + s.writes.map((w) => `${w.row}\t${w.order}\t${w.value}`).join("\n")); }
  // failed list
  const f = s && s.failed || [];
  $("soProbs").classList.toggle("hide", !f.length);
  if (f.length) {
    const show = (x) => { const m = /^error sku - (.*)$/.exec(x.msg || ""); return m ? m[1] : x.msg; };   // SKU errors: show just the SKU(s), easy to copy
    const nFul = f.filter((x) => isFulfilledMsg(x.msg)).length;
    const html = `<b>${f.length} order(s) need a look</b> <button id="cpF">Copy list</button> <button id="clrF" title="Empties this list (the sheet is not changed; ↻ Retry failed then has nothing to retry)">✕ Clear list</button>${nFul ? ` <button id="mkDone" title="Writes “${esc(cfg.so.value || "Completed")}” in Status for the rows whose problem is “The order is fulfilled…” and takes them off this list">✓ Mark fulfilled as ${esc(cfg.so.value || "Completed")} (${nFul})</button>` : ""}${f.some((x) => /^error sku - /.test(x.msg || "")) ? ` <button id="cpSku">Copy SKUs</button>` : ""}<div class="pl">${f.map((x) => `<div class="lnk" data-row="${x.row}" title="Click: show this row in the sheet">${esc(`row ${x.row}\t${x.order}\t${show(x)}`)}</div>`).join("")}</div>`;
    if (html !== soProbsHtml) {                      // only redraw when the list really changed, and keep the scroll position (it jumped back to the left during a run)
      const old = $("soProbs").querySelector(".pl"), sl = old ? old.scrollLeft : 0, st = old ? old.scrollTop : 0;
      $("soProbs").innerHTML = html; soProbsHtml = html;
      const nw = $("soProbs").querySelector(".pl"); if (nw) { nw.scrollLeft = sl; nw.scrollTop = st; }
    }
    $("cpF").onclick = () => navigator.clipboard.writeText("Row\tOrder\tProblem\n" + f.map((x) => `${x.row}\t${x.order}\t${show(x)}`).join("\n"));
    $("clrF").onclick = () => send("soClearFailed");
    if ($("mkDone")) $("mkDone").onclick = async () => {
      const b = $("mkDone"); b.disabled = true; b.textContent = "Writing…";
      const r = await send("soMarkFulfilled");
      if (!r.ok) { b.disabled = false; b.textContent = r.error || "Nothing to mark"; }
    };
    if ($("cpSku")) $("cpSku").onclick = () => { const u = []; f.forEach((x) => { const m = /^error sku - (.*)$/.exec(x.msg || ""); if (m) m[1].split(/,\s*/).forEach((k) => { if (k && u.indexOf(k) < 0) u.push(k); }); }); navigator.clipboard.writeText(u.join("\n")); };
  } else soProbsHtml = "";
  $("soAlert").classList.add("hide");
}
function bstep(k, st) { const el = document.querySelector(`[data-bstep="${k}"]`); if (el) el.className = "st" + (st ? " " + st : ""); }
function renderBulk() {
  const q = queue || {};
  const has = (q.items || []).length > 0;
  bstep("read", has ? "done" : "");
  bstep("gen", q.mode === "gen" ? (q.running ? "wait" : "done") : q.mode === "dl" ? "done" : "");
  bstep("dl", q.mode === "dl" ? (q.running ? "wait" : "done") : "");
  bstep("done", has && !q.running && q.mode === "dl" ? "done" : "");
  const act = Object.values(q.active || {});
  $("bAt").textContent = q.i || 0; $("bTotal").textContent = (q.items || []).length; $("bActive").textContent = q.running ? act.length : 0;
  $("bMode").textContent = q.mode ? (q.mode === "dl" ? "download" : "generate") + (q.running ? "" : " ✓") : "—";
  $("bGen").disabled = $("bDl").disabled = !!q.running; $("bStop").disabled = !q.running;
  $("bTabs").innerHTML = q.running ? act.map((a, i) => `<div><i>${i + 1}</i> ${esc(a.label || "row " + a.row)}${a.rounds ? ` <span class="muted">status #${a.rounds + 1}</span>` : ""}${a.step ? ` <span class="muted">· ${esc(a.step)}</span>` : ""}</div>`).join("") : "";
}
function renderLog() {
  const el = $("log"); const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.innerHTML = logs.slice(-250).map((l) => `<div class="${l.c}">${new Date(l.t).toLocaleTimeString()}  ${esc(l.m)}</div>`).join("");
  if (atEnd) el.scrollTop = el.scrollHeight;
}
async function load() {
  const r = await send("state");
  cfg = r.cfg; so = r.so; queue = r.queue; logs = r.log || [];
  fillMain(); renderSO(); renderBulk(); renderLog(); setMode(mode);
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "session") {
    if (ch.so) { so = ch.so.newValue; renderSO(); }
    if (ch.queue) { queue = ch.queue.newValue; renderBulk(); }
    if (ch.log) { logs = ch.log.newValue || []; renderLog(); }
  }
  if (area === "local" && ch.cfg && ch.cfg.newValue && $("settings").classList.contains("hide")) {
    const prevSo = (cfg && cfg.so) || {};
    cfg = Object.assign(cfg || {}, ch.cfg.newValue); cfg.so = Object.assign({}, prevSo, ch.cfg.newValue.so || {});
    if (!(document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName))) fillMain();
  }
});
// ---------------- Bulk Ship switches (copied into every ShipHero page) ----------------
let pflags = {};
function bulkGate() {     // the page switches only matter while Bulk Ship automation is ON
  const on = pflags["shipcubeBot.bulkOn"] === "1";
  document.querySelectorAll("#bulkSw input, #bulkSw select").forEach((el) => (el.disabled = !on));
  $("bulkSw").style.opacity = on ? "1" : ".45";
  $("bulkOffNote").classList.toggle("hide", on);
}
function fillPflags() {
  document.querySelectorAll("[data-pf]").forEach((el) => {
    const v = pflags[el.dataset.pf] != null ? String(pflags[el.dataset.pf]) : el.dataset.def;
    if (el.type === "checkbox") el.checked = v === "1"; else el.value = v;
  });
  bulkGate();
}
document.querySelectorAll("[data-pf]").forEach((el) => (el.onchange = () => {
  pflags[el.dataset.pf] = el.type === "checkbox" ? (el.checked ? "1" : "0") : el.value;
  chrome.storage.local.set({ pflags });
}));
document.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => send("pageCmd", { cmd: b.dataset.cmd })));
chrome.storage.local.get("pflags", (r) => { pflags = (r && r.pflags) || {}; fillPflags(); });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.pflags) { pflags = ch.pflags.newValue || {}; fillPflags(); }
  if (area === "session" && ch.debug && ch.debug.newValue) navigator.clipboard.writeText(ch.debug.newValue.text).then(() => logs.push({ t: Date.now(), m: "Debug info copied — paste it to Claude.", c: "ok" }) && renderLog(), () => {});
});
// ---------------- Tab (sub-sheet) list + the columns found on it ----------------
let tabsFor = null, detT = null;
function markOpenTab() {        // in Auto: show which tab is open next to "The subsheet you have open"
  const g = gidOf(openSheet), sel = $("tabSel");
  [...sel.options].forEach((o) => { o.textContent = o.textContent.replace(/\s+\((open|in the link)\)$/, ""); if (o.dataset.gid && o.dataset.gid === (isAuto() ? g : o.dataset.link)) o.textContent += isAuto() ? "  (open)" : "  (in the link)"; });
}
async function loadTabs(force) {
  const sh = curSheet(); const key = sh ? sheetKey(sh.url) + (isAuto() ? "" : "|" + sh.url) : "";
  const sel = $("tabSel");
  if (!key) { sel.innerHTML = `<option value="">${isAuto() ? "The subsheet you have open" : "—"}</option>`; $("colInfo").textContent = ""; return; }
  if (!force && tabsFor === key) return;
  tabsFor = key;
  sel.innerHTML = '<option value="">Loading subsheets…</option>';
  const r = await send("soTabs", { openSheet: sh.url });
  const keep = cfg.so.pickTab || "";
  sel.innerHTML = `<option value="">${isAuto() ? "The subsheet you have open" : "The subsheet in the link"}</option>`;
  if (!r.ok) {
    $("colInfo").innerHTML = /Unknown action/i.test(r.error || "") ? `<span class="warn">${OLD_SCRIPT}</span>` : `<span class="bad">${esc(r.error)}</span>`;
    return;
  }
  (r.tabs || []).forEach((t) => { const o = document.createElement("option"); o.value = t.name; o.textContent = t.name; o.dataset.gid = t.gid; o.dataset.link = r.open || ""; sel.appendChild(o); });
  markOpenTab();
  const valid = (r.tabs || []).some((t) => t.name === keep);
  sel.value = valid ? keep : "";
  if (!valid && keep) { cfg.so.pickTab = ""; saveCfg(); }
  detect();
}
function detect() {
  clearTimeout(detT);
  detT = setTimeout(async () => {
    if (!curSheet()) return;
    showCols();
    if (cfg.so.manualCols && cfg.so.orderCol && cfg.so.statusCol) { $("colInfo").innerHTML = `Using your columns: Order Id <b>${cfg.so.idCol || "—"}</b> · Order Number <b>${cfg.so.orderCol}</b> · Status <b>${cfg.so.statusCol}</b>`; return; }
    $("colInfo").textContent = "Finding the columns…";
    const r = await send("soDetect", { openSheet: (curSheet() || {}).url || "" });
    if (r.ok && r.cols && !cfg.so.manualCols) { $("soId").value = r.cols.id || ""; $("soOrd").value = r.cols.order || ""; $("soSt").value = r.cols.status || ""; }
    $("colInfo").innerHTML = r.ok && r.cols
      ? `<span class="ok">✓</span> subsheet <b>${esc(r.sheet)}</b>: Order Id <b>${r.cols.id || "—"}</b> · Order Number <b>${r.cols.order}</b> · Status <b>${r.cols.status}</b>`
      : `<span class="bad">${esc(r.error || "columns not found")}</span>`;
  }, 400);
}
// ---------------- Columns (main view): found by headings, or your own letters ----------------
function showCols() {
  const man = !!cfg.so.manualCols;
  $("soManual").checked = man;
  ["soId", "soOrd", "soSt"].forEach((k) => { $(k).disabled = !man; $(k).style.background = man ? "var(--card)" : "var(--dis)"; });
  if (man) { $("soId").value = cfg.so.idCol || ""; $("soOrd").value = cfg.so.orderCol || ""; $("soSt").value = cfg.so.statusCol || ""; }
}
const colL = (v) => String(v || "").toUpperCase().replace(/[^A-Z]/g, "");
$("soManual").onchange = () => {
  cfg.so.manualCols = $("soManual").checked;
  if (cfg.so.manualCols) { cfg.so.idCol = colL($("soId").value); cfg.so.orderCol = colL($("soOrd").value); cfg.so.statusCol = colL($("soSt").value); }
  saveSoon(); showCols(); detect();
};
["soId", "soOrd", "soSt"].forEach((k) => ($(k).oninput = () => {
  $(k).value = colL($(k).value);
  cfg.so.idCol = colL($("soId").value); cfg.so.orderCol = colL($("soOrd").value); cfg.so.statusCol = colL($("soSt").value);
  saveSoon(); clearTimeout(detT); detT = setTimeout(detect, 800);
}));
$("tabSel").onchange = async () => { cfg.so.pickTab = $("tabSel").value; await saveCfg(); detect(); };
$("tabRef").onclick = () => loadTabs(true);
chrome.tabs.onActivated.addListener(() => findOpenSheet());
chrome.tabs.onUpdated.addListener((id, ch) => { if (ch.url || ch.title) findOpenSheet(); });
window.addEventListener("focus", () => findOpenSheet());
setInterval(() => { if (!document.hidden) findOpenSheet(); }, 2000);     // the #gid= changes when you click another sheet tab
// ---------------- updates (git pull) + team config ----------------
function showUpdate(u) {
  const bar = $("updBar");
  if (!u || !u.version) { bar.classList.add("hide"); return; }
  bar.classList.remove("hide");
  $("updTxt").innerHTML = u.busy ? `Update <b>v${esc(u.version)}</b> pulled — it installs when this run finishes.` : `Update <b>v${esc(u.version)}</b> pulled — reloading…`;
}
$("updBtn").onclick = () => send("reloadNow");
chrome.storage.session.get("update", (r) => showUpdate(r && r.update));
chrome.storage.onChanged.addListener((ch, area) => { if (area === "session" && ch.update) showUpdate(ch.update.newValue); });
async function teamInfo() {
  const v = (await chrome.storage.local.get("teamVer")).teamVer;
  $("teamInfo").innerHTML = `This PC: bot <b>v${chrome.runtime.getManifest().version}</b> · team settings <b>${v ? esc(v) : "not loaded"}</b>`;
}
$("testBulkSheet").onclick = async () => {
  readSettings(); await saveCfg(); $("testBulkSheetOut").textContent = "…";
  if (!cfg.bulkUrl) { $("testBulkSheetOut").innerHTML = '<span class="bad">Paste the Bulk Ship sheet\'s web app link</span>'; return; }
  const r = await send("testSheet", { which: "bulkSheet" });
  $("testBulkSheetOut").innerHTML = r.ok ? `<span class="ok">✓ ${esc(r.sheet)} — columns: ${esc((r.columns || []).join(", "))}${r.version ? ` · script v${r.version}` : ""}</span>` : `<span class="bad">✗ ${esc(r.error)}</span>`;
};
const expC = (c) => ({ name: c.name, match: c.match || "", rules: String(c.rules || "").split(/\n/).filter(Boolean), productRules: subOf(c).split(/\n/).filter(Boolean) });
function whClients(w) {          // the clients of a warehouse (the active one, the stored one, or its defaults)
  if (w === curWh()) return { clients: clients(), client: cfg.so.client || "" };
  const d = (cfg.so.whData || {})[w];
  return d && Array.isArray(d.clients) && d.clients.length ? { clients: d.clients, client: d.client || d.clients[0].name } : { clients: DEF_CLIENTS[w](), client: "Kitsch" };
}
$("teamExport").onclick = async () => {
  readSettings(); cliStore(); await saveCfg();
  const pf = (await chrome.storage.local.get("pflags")).pflags || {};
  const now = new Date(), pad = (n) => String(n).padStart(2, "0");
  const t = {
    configVersion: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    webAppUrl: cfg.url || "", password: cfg.token || "",
    bulkWebAppUrl: cfg.bulkUrl || "", bulkPassword: cfg.bulkToken || "",
    speed: cfg.speed || 4, bulkSpeed: cfg.bulkSpeed || 2, ownWindow: cfg.ownWindow !== false,
    sheets: (cfg.so.sheets || []).map((x) => ({ name: x.name, url: x.url })),
    client: whClients("ramona").client || "",
    clients: whClients("ramona").clients.map(expC),       // = Ramona (older bot versions read this)
    warehouses: { ramona: { client: whClients("ramona").client, clients: whClients("ramona").clients.map(expC) }, fresno: { client: whClients("fresno").client, clients: whClients("fresno").clients.map(expC) } },
    showBulk: !!cfg.showBulk,
    completedWord: cfg.so.value || "Completed", errorWord: cfg.so.errValue || "Error", alreadyWord: cfg.so.alreadyValue || "Already Fulfilled", skipCompleted: cfg.so.skipDone !== false,
    bulkSwitches: Object.fromEntries(Object.entries(pf).filter(([k]) => !["shipcubeBot.bulkOn", "shipcubeBot.autogen"].includes(k))),
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(t, null, 2) + "\n"], { type: "application/json" }));
  a.download = "team-config.json"; a.click();
  $("teamOut").innerHTML = '<span class="ok">Downloaded ✓</span> Put it in the bot folder (replace the old one), then commit + push.';
};
$("teamLoad").onclick = async () => {
  const r = await send("teamLoad");
  $("teamOut").innerHTML = r.ok ? `<span class="ok">✓ Team settings “${esc(r.version)}” loaded</span>` : `<span class="bad">${esc(r.error)}</span>`;
  const st = await send("state"); cfg = st.cfg; fillMain(); openSettings(); teamInfo();
};
$("updCheck").onclick = async () => {
  const r = await send("checkUpdate");
  $("teamOut").innerHTML = r.update ? `Update v${esc(r.update.version)} found.` : `<span class="ok">Up to date (v${chrome.runtime.getManifest().version}).</span> Pulled already? Run UPDATE.bat first.`;
};
teamInfo();
load().then(async () => { showSheet(); await findOpenSheet(); loadTabs(true); });

// ---- dark / light theme (remembered; first time follows the computer's setting) ----
(function () {
  const btn = document.getElementById("themeBtn");
  const apply = (t) => { document.documentElement.dataset.theme = t; if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙"; };
  apply(document.documentElement.dataset.theme || "light");
  if (btn) btn.onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    apply(t); try { localStorage.setItem("scbTheme", t); } catch (e) {}
  };
})();

// ---- click a row -> the sheet jumps to it; click a tab -> that ShipHero tab comes to the front ----
async function gotoRow(row) {
  const t = (so && so.target) || {}, ss = t.ss || (curSheet() || {}).url || "";
  const id = (ss.match(/\/d\/([^/]+)/) || [])[1]; if (!id) return;
  const opt = [...$("tabSel").options].find((o) => o.value && o.value === (so && so.sheet));
  const gid = (opt && opt.dataset.gid) || gidOf(ss) || "0";
  const col = t.orderCol || t.statusCol || "A";
  const hash = `#gid=${gid}&range=${col}${row}`;
  try {
    const tabs = await chrome.tabs.query({ url: `https://docs.google.com/spreadsheets/d/${id}/*` });
    if (tabs.length) {
      const tb = tabs.find((x) => x.active) || tabs[0];
      await chrome.tabs.update(tb.id, { active: true, url: tb.url.split("#")[0] + hash });
      await chrome.windows.update(tb.windowId, { focused: true });
    } else await chrome.tabs.create({ url: `https://docs.google.com/spreadsheets/d/${id}/edit${hash}` });
  } catch {}
}
$("soTabs").addEventListener("click", async (e) => {
  const r = e.target.closest("[data-row]"); if (r) return gotoRow(r.dataset.row);
  const d = e.target.closest("[data-tab]"); if (!d) return;
  try { const tb = await chrome.tabs.update(+d.dataset.tab, { active: true }); await chrome.windows.update(tb.windowId, { focused: true }); } catch {}
});
$("soProbs").addEventListener("click", (e) => { const r = e.target.closest("[data-row]"); if (r) gotoRow(r.dataset.row); });

// changing a setting re-checks whether the buttons should say Start (new run) or Resume / Continue (same run)
["input", "change", "click"].forEach((ev) => $("soView").addEventListener(ev, () => setTimeout(() => { try { renderSO(); } catch (e) {} }, 60)));

// ---- notification & sound settings ----
$("soundS").onchange = () => { cfg.sound = $("soundS").checked; saveSoon(); };
$("testNotify").onclick = async () => { cfg.sound = $("soundS").checked; await saveCfg(); $("notifyOut").textContent = "✓ sent"; send("testNotify"); setTimeout(() => ($("notifyOut").textContent = ""), 3000); };
$("stopSound").onclick = () => send("stopSound");
