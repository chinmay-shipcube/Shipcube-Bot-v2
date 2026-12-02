/* global XLSX */
'use strict';

// ===================== Default XPaths (same as the Python scripts) =====================
// Every entry is a list: tried top to bottom, first match wins. Editable in the side panel.
const DEFAULT_XP = {
  // --- Batch labels (shipping.shiphero.com/bulk-ship/batches) ---
  search: [
    '/html/body/div[1]/div[2]/main/section/div/section/div/div[2]/div[1]/div[1]/input',
    '//input[contains(@placeholder,"Search")]',
    '//input[contains(@aria-label,"search")]',
    '//input[@type="search"]',
  ],
  openRow: [
    '/html/body/div[1]/div[2]/main/section/div/section/div/div[2]/div[2]/table/tbody/tr/td[1]/div/a',
    '//table//tbody//tr//td[1]//a',
    '//a[contains(@href,"/bulk-ship/batches/")]',
  ],
  status: [
    '//div[@class="badges__container"]//div[contains(@class, "sc-6fa518b-0")]',
    '//div[contains(@class,"badges__container")]//*[normalize-space(text())]',
  ],
  print: [
    '//*[@id="__next"]/div[2]/main/section/div/section/section[3]/div[1]/div[2]/div/div/div/button/span',
    '//button[contains(.,"Print")]',
    '//button[contains(@aria-label,"Print")]',
    '//button[contains(.,"Download")]',
  ],
  // Shown instead of Print once labels were printed (used to retry a label that failed, e.g. network drop)
  // ("Re-print labels" button; the hyphen is dropped by translate so "Reprint" and "Re-print" both match)
  reprint: [
    '/html/body/div[1]/div[2]/main/section/div/section/section[3]/div[1]/div[2]/div/div/div/button/span/span',
    '//button[contains(translate(normalize-space(.),"REPINT-","repint"),"reprint")]',
    '//*[@role="button"][contains(translate(normalize-space(.),"REPINT-","repint"),"reprint")]',
    '//a[contains(translate(normalize-space(.),"REPINT-","repint"),"reprint")]',
  ],
  // --- Packing slips (app.shiphero.com/dashboard/orders/details/<order id>) ---
  shipmentsList: ['//*[@id="shipments_ajax"]/ul'],
  shipmentItems: ['//*[@id="shipments_ajax"]/ul/li'],
  shipmentTitle: ['./div[1]/span[2]'],
  packingSlipLink: ['./div[6]/a[3]', './div[6]/a[4]'], // ShipHero moved it from a[4] to a[3] (Nov 2026)
  // --- Cluster labels (same order page, the shipment's Label link) ---
  clusterLabelLink: ['./div[6]/a[1]', './div[6]/a[2]'], // ShipHero moved it from a[2] to a[1] (Nov 2026)
};
const RELATIVE_XP = new Set(['shipmentTitle', 'packingSlipLink', 'clusterLabelLink']);

const XP_FIELDS = [
  { group: 'Batch labels' },
  { key: 'search', label: 'Batches page · search box' },
  { key: 'openRow', label: 'Batches page · batch link in results' },
  { key: 'status', label: 'Batch page · status badge' },
  { key: 'print', label: 'Batch page · Print button' },
  { key: 'reprint', label: 'Batch page · Reprint labels button (retries a failed label)' },
  { group: 'Packing slips' },
  { key: 'shipmentsList', label: 'Order page · Shipments list' },
  { key: 'shipmentItems', label: 'Order page · each shipment' },
  { key: 'shipmentTitle', label: 'Inside shipment · title (checked for "- Voided")' },
  { key: 'packingSlipLink', label: 'Inside shipment · Packing Slip link' },
  { group: 'Cluster labels' },
  { key: 'clusterLabelLink', label: 'Inside shipment · Label link (uses the Shipments XPaths above)' },
  { group: 'Loading indicators' },
  { key: 'busy', label: 'CSS selectors that mean "still loading"', css: true },
];

const DEFAULT_BUSY = [
  '[aria-busy="true"]',
  '.MuiCircularProgress-root',
  '.MuiLinearProgress-root',
  '.MuiSkeleton-root',
  '.ant-spin-spinning',
  '[class*="spinner" i]',
  '[class*="skeleton" i]',
  '[class*="loader" i]',
  '[class*="loading" i]',
  '[data-testid*="loading" i]',
  '[data-testid*="spinner" i]',
];

const DEFAULTS = {
  runLabels: true,
  runSlips: true,
  runCluster: true,
  runMerge: true,
  rootFolder: 'ShipHero',
  labelsFolder: 'Batch Label',
  slipsFolder: 'Packing Slip',
  clusterFolder: 'Cluster Label',
  mergeFolder: 'Merged',
  slipNaming: 'id', // 'id' -> <Order ID>-P.pdf, 'number' -> <Order Number>-P.pdf
  clusterNaming: 'plain', // cluster label file: 'plain' -> <Order Number>-L.pdf, 'hash' -> #<Order Number>-L.pdf
  mergeOrder: 'labelsFirst',
  listUrl: 'https://shipping.shiphero.com/bulk-ship/batches',
  directBatch: true, // open each batch by URL instead of searching the list (faster)
  batchUrl: 'https://shipping.shiphero.com/bulk-ship/batch/?batchId={id}',
  orderBaseUrl: 'https://app.shiphero.com/dashboard/orders/details/',
  orderTabs: '2', // order pages worked on at the same time (1-4)
  batchTabs: '2', // batch label pages worked on at the same time (1-3; needs folder access, else 1)
  stallSec: '120', // a batch with no progress for this long is retried once at the end of the queue (0 = off)
  runMode: 'fresh', // 'fresh' = clear old results in the sheet at every Start; 'resume' = skip rows already done
  closeTabs: true, // close the tabs this run opened once everything has finished
  runVerify: true, // after merging a batch, check label items vs packing slip items
  deleteOld: true, // fresh run: delete old label / packing slip / cluster / merged PDFs first
  maxLoadMin: 0, // 0 = wait forever
  maxStartMin: 0, // 0 = wait forever
  xp: null, // user overrides, merged over DEFAULT_XP
  busy: null,
};

const POLL_MS = 600; // how often page state is checked
const QUIET_MS = 1500; // network + DOM must be quiet this long to count as "settled"

// ===================== Code that runs inside the ShipHero page =====================
// Must be self-contained: Chrome serializes it and runs it in the tab.
async function pageProbe(cmd, cfg, arg) {
  const S = window.__BLA;
  const now = Date.now();
  const path = location.pathname.replace(/\/+$/, '');
  const base = {
    url: location.href,
    readyState: document.readyState,
    hooks: !!S,
    onList: path === cfg.listPath,
    pending: S ? S.pending : 0,
    netQuietMs: S ? (S.pending > 0 ? 0 : now - S.lastNet) : 99999,
    domQuietMs: S ? now - S.lastMut : 99999,
    loginPage: /\/(login|signin|sign-in|authorize)\b/i.test(location.pathname) ||
      !!document.querySelector('input[type="password"]'),
  };
  const xpAll = (p, ctx) => {
    const out = [];
    try {
      const r = document.evaluate(p, ctx || document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
    } catch (_) {}
    return out;
  };
  const firstOf = (paths, ctx) => {
    for (const p of paths) { const r = xpAll(p, ctx); if (r.length) return r; }
    return [];
  };
  const visible = (el) => {
    if (!el || el.nodeType !== 1 || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity || '1') > 0;
  };
  const firstVisible = (paths) => {
    for (const p of paths) for (const el of xpAll(p)) if (visible(el)) return el;
    return null;
  };
  const busy = () => {
    for (const sel of cfg.busySelectors) {
      let els;
      try { els = document.querySelectorAll(sel); } catch (_) { continue; }
      for (const el of els) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return sel;
      }
    }
    const txt = xpAll('//body//*[not(self::script) and not(self::style)][text()[normalize-space(.)="Loading" or starts-with(normalize-space(.),"Loading.") or starts-with(normalize-space(.),"Loading…") or starts-with(normalize-space(.),"Please wait")]]');
    for (const el of txt) if (visible(el)) return 'text "' + el.textContent.trim().slice(0, 30) + '"';
    return null;
  };
  // Print and "Reprint labels" are told apart by their text, so a Print XPath that lands on
  // the Reprint button (same place on the page) is never clicked as Print.
  const isReprint = (b) => /re-?print/i.test(b.innerText || b.textContent || '');
  const findButton = (paths, wantReprint) => {
    for (const p of paths || []) for (const e of xpAll(p)) {
      if (!visible(e)) continue;
      const b = e.closest('button,[role="button"],a') || e;
      // "Print packing list" (Pick items section) is never the label button.
      if (/packing list|pick list/i.test(b.innerText || b.textContent || '')) continue;
      if (isReprint(b) === wantReprint) return b;
    }
    return null;
  };
  const printButton = () => findButton(cfg.xp.print, false);
  const reprintButton = () => findButton(cfg.xp.reprint, true) || findButton(cfg.xp.print, true);
  const btnInfo = (btn) => ({
    found: !!btn,
    disabled: !!btn && (btn.disabled === true || btn.getAttribute('aria-disabled') === 'true'),
    text: btn ? (btn.innerText || '').trim().slice(0, 40) : '',
  });
  const setVal = (el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  switch (cmd) {
    case 'list':
      return { ...base, search: !!firstVisible(cfg.xp.search), busy: busy() };
    case 'search': {
      const input = firstVisible(cfg.xp.search);
      if (!input) return { ...base, ok: false };
      input.focus();
      setVal(input, '');
      setVal(input, arg);
      for (const type of ['keydown', 'keypress', 'keyup']) {
        input.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
          charCode: type === 'keypress' ? 13 : 0, bubbles: true, cancelable: true,
        }));
      }
      return { ...base, ok: true };
    }
    case 'findRow': {
      // Only open a row that really belongs to this Batch ID (never "the first row").
      const id = String(arg);
      const seen = new Set();
      const links = [];
      for (const p of cfg.xp.openRow) for (const el of xpAll(p)) {
        if (!seen.has(el) && visible(el)) { seen.add(el); links.push(el); }
      }
      const tokens = (s) => String(s || '').split(/[^A-Za-z0-9_-]+/).filter(Boolean);
      let best = null, bestScore = 0;
      for (const a of links) {
        const row = a.closest('tr') || a.parentElement || a;
        let score = 0;
        if ((a.innerText || '').trim() === id) score = 3;
        else if (tokens(a.getAttribute('href')).includes(id)) score = 2;
        else if (tokens(row.innerText).includes(id)) score = 1;
        if (score > bestScore) { best = a; bestScore = score; }
      }
      const sample = links.slice(0, 3).map((a) => ((a.closest('tr') || a).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80));
      if (best) {
        const href = best.href || '';
        best.click();
        return { ...base, busy: busy(), clicked: true, href, rows: links.length };
      }
      return { ...base, busy: busy(), clicked: false, rows: links.length, sample };
    }
    case 'batch': {
      let badges = [];
      for (const p of cfg.xp.status) {
        const texts = xpAll(p).filter(visible).map((e) => (e.innerText || e.textContent || '').trim()).filter(Boolean);
        if (texts.length) { badges = [...new Set(texts)]; break; }
      }
      const out = {
        ...base,
        busy: busy(),
        badges,
        print: btnInfo(printButton()),
        reprint: btnInfo(reprintButton()),
      };
      // Accuracy check (only when asked; reading all text of a huge page is not free).
      if (arg) out.idInText = document.body ? new RegExp('(^|\\D)' + String(arg).replace(/\W/g, '\\$&') + '(\\D|$)').test(document.body.textContent) : false;
      return out;
    }
    case 'order': {
      // Same logic as the Python scripts: first shipment that is not "- Voided", then its links:
      // Packing Slip (div[6]/a[3]) and Label (div[6]/a[1]). Both come from the SAME shipment, so one
      // page visit serves the packing slip and the cluster label of an order.
      const onOrder = decodeURIComponent(location.pathname).split('/').includes(String(arg.id));
      const widget = firstOf(cfg.xp.shipmentsList)[0] || null;
      const items = firstOf(cfg.xp.shipmentItems);
      // The XPath link is used when its text says what it is. ShipHero moves these links around (the packing
      // slip went from a[4] to a[3]), so a link whose text names something else is skipped, and the shipment's
      // links are searched by text instead. A link with no telling text is only used as a last resort.
      const pickLink = (li, want) => {
        const words = (x) => ((x.innerText || '') + ' ' + (x.getAttribute('title') || '') + ' ' + (x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('href') || '')).toLowerCase();
        const isWanted = (x) => (want === 'label' ? /label/.test(words(x)) && !/packing|slip|return/.test(words(x)) : /packing|slip/.test(words(x)));
        const isOther = (x) => (want === 'label' ? /packing|slip|invoice|pick|return/.test(words(x)) : /label|invoice|pick|return|track/.test(words(x)) && !/packing|slip/.test(words(x)));
        let byXp = [];
        for (const p of want === 'label' ? cfg.xp.clusterLabelLink : cfg.xp.packingSlipLink) byXp.push(...xpAll(p, li).filter((x) => x.href));
        let a = byXp.find(isWanted)
          || [...li.querySelectorAll('a[href]')].find(isWanted)
          || byXp.find((x) => !isOther(x))
          || null;
        return { href: a ? a.href : '', text: a ? (a.innerText || '').trim().slice(0, 40) : '' };
      };
      let valid = null;
      for (const li of items) {
        const t = firstOf(cfg.xp.shipmentTitle, li)[0];
        const title = t ? (t.innerText || t.textContent || '').trim() : '';
        if (title.includes('- Voided')) continue;
        valid = { title, slip: pickLink(li, 'packing'), label: pickLink(li, 'label') };
        break;
      }
      return { ...base, onOrder, busy: busy(), widget: !!widget, count: items.length, valid };
    }
    case 'clickPrint': { // arg: 'print' (default) or 'reprint'
      const re = arg === 'reprint';
      const btn = re ? reprintButton() : printButton();
      const name = re ? 'Reprint labels button' : 'Print button';
      if (!btn) return { ok: false, reason: `${name} not found` };
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return { ok: false, reason: `${name} disabled` };
      btn.click();
      return { ok: true, text: (btn.innerText || '').trim().slice(0, 40) };
    }
    case 'confirmDialog': {
      // A confirmation box after "Reprint labels": click its Reprint / Print / Confirm button.
      const boxes = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.modal,.MuiDialog-root,.ReactModal__Content')].filter(visible);
      for (const d of boxes) {
        if (!/print/i.test(d.innerText || '')) continue;
        const b = [...d.querySelectorAll('button,[role="button"]')].filter(visible)
          .find((x) => /^(re-?print( all)?( labels?)?|print( all)?( labels?)?|confirm|yes|continue|ok)$/i.test((x.innerText || '').trim()));
        if (b && !b.disabled) { b.click(); return { clicked: (b.innerText || '').trim().slice(0, 40) }; }
      }
      return { clicked: '' };
    }
    case 'arm':
      if (S) { S.armed = true; S.captured = []; }
      return { ok: !!S };
    case 'disarm':
      if (S) { S.armed = false; S.captured = []; }
      return { ok: true };
    case 'captured':
      return { captured: S ? S.captured.slice() : [] };
    case 'fetchBlob': {
      try {
        const res = await fetch(arg, { credentials: 'include' });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(blob);
        });
        return { ok: true, dataUrl, type: blob.type, size: blob.size };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    }
  }
  return null;
}

// Runs in the open tab when "Test on open tab" is pressed: counts matches for every XPath line.
function pageXpTest(xpCfg, rel, busySel) {
  const count = (p, ctx) => {
    try { return document.evaluate(p, ctx || document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null).snapshotLength; }
    catch (_) { return -1; }
  };
  let li = null;
  for (const p of xpCfg.shipmentItems || []) {
    try {
      const r = document.evaluate(p, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      if (r.snapshotLength) { li = r.snapshotItem(0); break; }
    } catch (_) {}
  }
  const out = {};
  for (const [k, lines] of Object.entries(xpCfg)) {
    out[k] = lines.map((p) => (rel.includes(k) ? (li ? count(p, li) : null) : count(p)));
  }
  out.busy = busySel.map((s) => { try { return document.querySelectorAll(s).length; } catch (_) { return -1; } });
  return { url: location.href, out };
}

// ===================== Helpers & state =====================
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeFilename = (name, fallback = 'file') => String(name).trim().replace(/[^A-Za-z0-9._#-]/g, '_') || fallback;
const safeFolder = (name) => String(name || '').replace(/[<>:"|?*#%\x00-\x1f]/g, '_').trim().replace(/^\.+|\.+$/g, '');
const fmtDur = (ms) => {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${m}m ${sec}s` : m ? `${m}m ${sec}s` : `${sec}s`;
};
const fmtBytes = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? (b / 1024).toFixed(0) + ' KB' : b + ' B');
const normUrl = (u) => { try { return new URL(u).href; } catch (_) { return u; } };
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

let settings = { ...DEFAULTS };
const xp = () => ({ ...DEFAULT_XP, ...(settings.xp || {}) });
const busySelectors = () => settings.busy || DEFAULT_BUSY;

const book = { wb: null, name: '', bookType: 'xlsx', handle: null, original: null, unsaved: false };

function newJob(kind) {
  return {
    kind,
    title: { labels: 'Batch labels', slips: 'Packing slips', cluster: 'Cluster labels', merge: 'Merged packs' }[kind],
    tag: { labels: 'L', slips: 'S', cluster: 'C', merge: 'M' }[kind],
    runKey: { labels: 'runLabels', slips: 'runSlips', cluster: 'runCluster' }[kind],
    columns: kind === 'labels' ? ['Batch ID'] : kind === 'slips' ? ['Order ID', 'Order #', 'Batch'] : ['Order ID', 'Order #'],
    skipRe: kind === 'labels' ? /^(downloaded|shipped)$/i : /^downloaded$/i,
    sheet: null,
    tabId: null, listPath: '', dateFolder: '',
    active: false, stop: false, skip: false, state: 'Idle',
    idx: -1, processed: 0, startedAt: 0, endedAt: 0, lastDownloadId: null, note: '',
    phase: { label: '', since: 0, detail: '' },
    dl: { armed: false, base: '', claimedId: null, own: new Set(), urls: new Set(), newTabs: new Set() },
  };
}
const jobs = { labels: newJob('labels'), slips: newJob('slips'), cluster: newJob('cluster'), merge: newJob('merge') };
const workJobs = () => [jobs.labels, jobs.slips, jobs.cluster];
let combineRunning = false; // "Merge all" in progress
const anyActive = () => combineRunning || Object.values(jobs).some((j) => j.active);
const resumeMode = () => settings.runMode === 'resume';
const isOrderJob = (job) => job.kind === 'slips' || job.kind === 'cluster';

class Halt extends Error { constructor(kind) { super(kind); this.kind = kind; } } // stop | skip
class Fatal extends Error {} // stops that job without marking the row
class NetFail extends Error {} // the network failed: the only failure a batch label is retried for
// A batch made no progress for the stall limit (page hung, PDF never came): it goes to the end of the queue
// and is tried once more there (with Reprint labels if Print was already clicked).
class StallFail extends Error {}

function log(job, msg, level = '') {
  const line = el('div', level);
  line.appendChild(el('span', '', `${new Date().toLocaleTimeString()} `));
  line.appendChild(el('span', 'tag ' + (job ? job.tag : ''), job ? `[${{ L: 'label', S: 'slip', C: 'cluster', M: 'merge' }[job.tag]}]` : '[desk]'));
  line.appendChild(document.createTextNode(' ' + msg));
  const box = $('#log');
  box.appendChild(line);
  while (box.childElementCount > 2000) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}

const rowLabel = (job, row) => (isOrderJob(job) ? `Order ${row.id}` : `Batch ${row.id}`);

function setPhase(job, label, detail = '') {
  Object.assign(job.phase, { label, since: Date.now(), detail });
  renderJob(job.parent || job); // order tabs show their progress on the packing-slip / cluster cards
}

function checkHalt(job) {
  if (job.stop) throw new Halt('stop');
  if (job.skip) throw new Halt('skip');
}

// Polls fn() until it returns something truthy. No time limit unless maxMs > 0.
// stall: batch-label waits only. A StallFail is thrown when NOTHING has happened for the stall limit ("Stuck
// batch limit" in Setup). While ShipHero is visibly working (spinner, page loading, button "still preparing",
// PDF request running) fn sets job.stallActive and the clock restarts, so a big batch (400+ labels) that is
// slow but busy is never cut off. STALL_CEILING_MS is the absolute cap for one wait even while busy.
const STALL_CEILING_MS = 15 * 60000;
async function waitFor(job, label, fn, { maxMs = 0, interval = POLL_MS, stall = false } = {}) {
  setPhase(job, label);
  const t0 = Date.now();
  const stallMs = stall && job.kind === 'labels' ? (Number(settings.stallSec) || 0) * 1000 : 0;
  let lastActive = t0;
  job.stallActive = false;
  for (;;) {
    checkHalt(job);
    const res = await fn(Date.now() - t0);
    if (res) return res;
    if (job.stallActive) { lastActive = Date.now(); job.stallActive = false; }
    if (maxMs > 0 && Date.now() - t0 > maxMs) throw new Error(`Gave up after ${fmtDur(maxMs)}: ${label}`);
    if (stallMs > 0 && Date.now() - lastActive > stallMs) throw new StallFail(`No progress for ${fmtDur(stallMs)} (${label.toLowerCase()}${job.phase.detail ? `: ${job.phase.detail}` : ''}).`);
    if (stallMs > 0 && Date.now() - t0 > Math.max(STALL_CEILING_MS, stallMs)) throw new StallFail(`Still not done after ${fmtDur(Math.max(STALL_CEILING_MS, stallMs))} (${label.toLowerCase()}).`);
    await sleep(interval);
  }
}

// Tracks how long a condition has been continuously true.
function idleTracker() {
  let since = null;
  return (isIdle) => {
    if (!isIdle) { since = null; return 0; }
    if (since === null) since = Date.now();
    return Date.now() - since;
  };
}

async function probe(job, cmd, arg = null) {
  const cfg = { xp: xp(), listPath: job.listPath, busySelectors: busySelectors() };
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: job.tabId }, world: 'MAIN', func: pageProbe, args: [cmd, cfg, arg],
    });
    const v = res ? res.result : null;
    if (v && v.hooks === false) {
      await chrome.scripting.executeScript({ target: { tabId: job.tabId }, world: 'MAIN', files: ['hooks.js'] }).catch(() => {});
    }
    job.errorPage = false;
    return v;
  } catch (e) {
    // Chrome's "can't reach this page" screen (network failure) can't be scripted.
    job.errorPage = /error page/i.test((e && e.message) || '');
    return null; // tab is navigating; caller polls again
  }
}

async function ensureTabAlive(job) {
  try {
    return await chrome.tabs.get(job.tabId);
  } catch (_) {
    throw new Fatal(`The ${job.title.toLowerCase()} tab was closed.`);
  }
}

async function checkStillOnShipHero(job) {
  const tab = await ensureTabAlive(job);
  const url = tab.url || tab.pendingUrl || '';
  let host = '';
  try { host = new URL(url).host; } catch (_) {}
  if (tab.status === 'complete' && host && !/(^|\.)shiphero\.com$/i.test(host)) {
    throw new Fatal(`The tab left ShipHero (${host}). Are you still logged in? Log in again, then press Start.`);
  }
}

// ===================== PDF bytes, storage for merging =====================
// A real, complete PDF starts with %PDF- and ends with %%EOF. Anything else (an HTML login
// page, a cut-off download) is rejected instead of being saved under a .pdf name.
function isPdf(buf) {
  const u = new Uint8Array(buf);
  if (u.length < 64) return false;
  const dec = new TextDecoder('latin1');
  if (!dec.decode(u.subarray(0, 1024)).includes('%PDF-')) return false;
  return dec.decode(u.subarray(Math.max(0, u.length - 2048))).includes('%%EOF');
}

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open('label-desk', 2);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains('pdfs')) r.result.createObjectStore('pdfs');
        if (!r.result.objectStoreNames.contains('handles')) r.result.createObjectStore('handles'); // remembered folder
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('pdfs', mode);
    const req = fn(tx.objectStore('pdfs'));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k));
const idbGet = (k) => idb('readonly', (s) => s.get(k));
const idbDel = (k) => idb('readwrite', (s) => s.delete(k));
const idbClear = () => idb('readwrite', (s) => s.clear());
const idbCount = () => idb('readonly', (s) => s.count());

async function renderStorage() {
  try {
    const n = await idbCount();
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    $('#storageInfo').textContent = `Stored PDFs waiting to merge: ${n}${est ? ` (${fmtBytes(est.usage || 0)} used)` : ''}`;
  } catch (_) {}
}

async function readWithProgress(job, res) {
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    checkHalt(job);
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    job.phase.detail = `${fmtBytes(got)}${total ? ' / ' + fmtBytes(total) : ''}`;
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

// Gets the PDF bytes for a URL using your ShipHero session: inside the ShipHero tab for
// same-site links, otherwise directly with Chrome's cookies. No time limit.
async function fetchBytes(job, url) {
  let pageOrigin = '';
  try { pageOrigin = new URL((await chrome.tabs.get(job.tabId)).url).origin; } catch (_) {}
  let same = /^blob:/i.test(url);
  try { same = same || new URL(url).origin === pageOrigin; } catch (_) {}
  const http = /^https?:/i.test(url);
  const order = same ? ['page', ...(http ? ['ext'] : [])] : http ? ['ext', 'page'] : [];
  job.note = '';
  for (const how of order) {
    try {
      let buf = null;
      if (how === 'page') {
        const r = await probe(job, 'fetchBlob', url);
        if (r && r.ok) buf = await (await fetch(r.dataUrl)).arrayBuffer();
        else if (r) job.note = `page fetch: ${r.error}`;
      } else {
        const res = await fetch(url, { credentials: 'include' });
        if (res.ok) buf = await readWithProgress(job, res);
        else job.note = `HTTP ${res.status}`;
      }
      if (buf && isPdf(buf)) return buf;
      if (buf) job.note = `received ${fmtBytes(buf.byteLength)} that is not a complete PDF`;
    } catch (e) {
      if (e instanceof Halt) throw e;
      job.note = e.message;
    }
  }
  return null;
}

// Reads a file Chrome already saved (needs "Allow access to file URLs" for this extension).
async function readLocalFile(path) {
  let allowed = false;
  try { allowed = await chrome.extension.isAllowedFileSchemeAccess(); } catch (_) {}
  if (!allowed) return null;
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('GET', encodeURI('file:///' + path.replace(/\\/g, '/')));
    x.responseType = 'arraybuffer';
    x.onload = () => resolve(x.response && x.response.byteLength ? x.response : null);
    x.onerror = () => resolve(null);
    x.send();
  });
}

async function readBack(job, item) {
  const local = await readLocalFile(item.filename);
  if (local && isPdf(local)) return local;
  const src = item.finalUrl || item.url;
  if (/^(https?|blob):/i.test(src)) return fetchBytes(job, src);
  return null;
}

// ===================== Downloads =====================
// Each job "arms" its own download slot; every new download is matched to the right job,
// so labels, slips and merged packs never get mixed-up file names.
function targetName(job, base, ext) {
  const sub = { labels: [settings.labelsFolder], slips: [settings.slipsFolder], cluster: [settings.clusterFolder], merge: [settings.mergeFolder, job.subFolder || settings.labelsFolder] }[job.kind];
  const parts = [settings.rootFolder, ...sub].flatMap((p) => String(p || '').split(/[\\/]+/)).map(safeFolder).filter(Boolean);
  return [...parts, `${safeFilename(base)}.${ext}`].join('/');
}

// Other files this panel saves itself (e.g. the master-sheet backup). Because this panel listens to
// onDeterminingFilename, Chrome ignores the `filename` given to downloads.download() unless the
// listener suggests it again — so every such download must be registered here.
const plainSaves = new Map(); // url -> { filename, conflictAction }
async function saveFile(blob, filename, conflictAction = 'uniquify') {
  if (await writeToFolder(filename, blob)) return null;
  const url = URL.createObjectURL(blob);
  plainSaves.set(normUrl(url), { filename, conflictAction });
  try {
    return await chrome.downloads.download({ url, filename, conflictAction, saveAs: false });
  } finally {
    setTimeout(() => { plainSaves.delete(normUrl(url)); URL.revokeObjectURL(url); }, 60000);
  }
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const plain = plainSaves.get(normUrl(item.url));
  if (plain) { suggest(plain); return; }
  const urls = [item.url, item.finalUrl].filter(Boolean).map(normUrl);
  let job = [...Object.values(jobs), ...orderWorkers, ...batchWorkers].find((j) => j.dl.armed && (j.dl.claimedId === item.id || urls.some((u) => j.dl.urls.has(u))));
  // Downloads started by the ShipHero page itself (the batch Print button) belong to a batch tab: the only one
  // waiting, or else the one whose Batch ID is in the download's link (.../bulk-ship-batch/<date>/<BatchID>/...).
  if (!job && item.byExtensionId !== chrome.runtime.id) {
    const free = batchWorkers.filter((w) => w.dl.armed && w.dl.claimedId === null);
    const names = (w) => [item.url, item.finalUrl, item.referrer].some((u) => u && safeDecode(u).split(/[^A-Za-z0-9_-]+/).includes(String(w.currentId)));
    job = free.length === 1 ? free[0] : free.find((w) => w.currentId && names(w)) || null;
  }
  if (!job) { suggest(); return; }
  job.dl.claimedId = item.id;
  let ext = 'pdf';
  if (!/pdf/i.test(item.mime || '')) {
    const m = /\.([A-Za-z0-9]{1,5})$/.exec(item.filename || '');
    if (m && !/^(html?|php|aspx?)$/i.test(m[1])) ext = m[1].toLowerCase();
  }
  suggest({ filename: targetName(job.dl.kind ? Object.assign(Object.create(job), { kind: job.dl.kind }) : job, job.dl.base, ext), conflictAction: 'overwrite' });
});

chrome.tabs.onCreated.addListener((tab) => {
  for (const w of batchWorkers) if (w.dl.armed && tab.openerTabId === w.tabId) w.dl.newTabs.add(tab.id);
});
const safeDecode = (u) => { try { return decodeURIComponent(u); } catch (_) { return u; } };

function armDownload(job, base) {
  Object.assign(job.dl, { armed: true, base, kind: job.kind, claimedId: null });
  job.dl.own.clear();
  job.dl.urls.clear();
  job.dl.newTabs.clear();
}

// Closes the PDF tabs ShipHero opened for a batch label (e.g. d2kg...cloudfront.net/prod/bulk-ship-batch/
// <date>/<BatchID>/<name>.pdf). Matched by URL, not only by "opened from the batch tab", because Chrome
// doesn't always record which tab opened them. Never touches the automation tabs or ShipHero pages.
async function closeLabelPdfTabs(job, batchId, urls = new Set()) { // batchId: one ID or a list
  const ids = new Set([].concat(batchId).map(String));
  const keep = new Set([job.tabId, ...workJobs().map((j) => j.tabId), ...orderWorkers.map((w) => w.tabId), ...batchWorkers.map((w) => w.tabId)]);
  let tabs = [];
  try { tabs = await chrome.tabs.query({}); } catch (_) { return 0; }
  let closed = 0;
  for (const t of tabs) {
    if (keep.has(t.id)) continue;
    const u = t.url || t.pendingUrl || '';
    let host = '', path = '';
    try { const x = new URL(u); host = x.host; path = x.pathname; } catch (_) { continue; }
    if (/(^|\.)shiphero\.com$/i.test(host)) continue;
    const same = urls.has(normUrl(u));
    const labelPdf = /\.pdf$/i.test(path) && /bulk-ship/i.test(path) && path.split('/').some((seg) => ids.has(seg));
    if (same || labelPdf) { await chrome.tabs.remove(t.id).then(() => closed++).catch(() => {}); }
  }
  return closed;
}

async function disarmDownload(job) {
  job.dl.armed = false;
  for (const id of job.dl.newTabs) if (id !== job.tabId) await chrome.tabs.remove(id).catch(() => {});
  job.dl.newTabs.clear();
}

function looksLikeFileUrl(url, via) {
  if (/^(blob|data):/i.test(url)) return true;
  if (/pdf/i.test(url)) return true;
  try {
    if (new URL(url).host !== new URL(settings.listUrl).host) return true; // e.g. a storage/CDN link
  } catch (_) { return false; }
  return via === 'window.open';
}

async function startOwnDownload(job, url) {
  if (job.dl.own.has(url) || job.dl.claimedId !== null) return;
  job.dl.own.add(url);
  let dlUrl = url;
  if (/^blob:/i.test(url)) {
    const r = await probe(job, 'fetchBlob', url);
    if (!r || !r.ok) { log(job, 'Could not read the PDF from the page.', 'warn'); return; }
    dlUrl = URL.createObjectURL(await (await fetch(r.dataUrl)).blob());
  }
  job.dl.urls.add(normUrl(dlUrl));
  try {
    const id = await chrome.downloads.download({ url: dlUrl, filename: targetName(job, job.dl.base, 'pdf'), conflictAction: 'overwrite', saveAs: false });
    if (job.dl.claimedId === null) job.dl.claimedId = id;
  } catch (e) {
    log(job, `Download could not start: ${e.message}`, 'warn');
  }
}

// Waits (no limit) until Chrome reports the claimed download as complete, then checks it is a PDF.
async function waitDownloadComplete(job) {
  let resumes = 0, restarts = 0;
  const item = await waitFor(job, 'Saving PDF', async () => {
    if (job.dl.claimedId === null) { job.phase.detail = 'restarting download'; return false; }
    const [it] = await chrome.downloads.search({ id: job.dl.claimedId });
    if (!it) throw new Error('The download disappeared from Chrome’s download list.');
    if (it.state === 'complete') {
      if (!it.exists) throw new Error('Download finished but the file is missing.');
      return it;
    }
    if (it.state === 'interrupted') {
      if (it.canResume && resumes < 5) {
        resumes++;
        log(job, `Download interrupted (${it.error}), resuming…`, 'warn');
        await chrome.downloads.resume(it.id).catch(() => {});
        return false;
      }
      const src = it.finalUrl || it.url;
      if (/^https?:/i.test(src) && restarts < 3) {
        restarts++;
        log(job, `Download interrupted (${it.error}), restarting (${restarts}/3)…`, 'warn');
        job.dl.claimedId = null;
        job.dl.own.clear();
        await startOwnDownload(job, src);
        return false;
      }
      const why = `Download failed: ${it.error || 'interrupted'}`;
      throw /^NETWORK_/.test(it.error || '') ? new NetFail(why) : new Error(why); // NETWORK_FAILED, NETWORK_TIMEOUT, …
    }
    job.phase.detail = `${fmtBytes(it.bytesReceived)}${it.totalBytes > 0 ? ' / ' + fmtBytes(it.totalBytes) : ''}`;
    return false;
  });

  const mime = item.mime || '';
  const isPdfType = /pdf/i.test(mime) || (/\.pdf$/i.test(item.filename) && !/^text\//i.test(mime));
  if (!isPdfType) {
    await chrome.downloads.removeFile(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    throw new Error(/html/i.test(mime)
      ? 'ShipHero returned a web page instead of a PDF (session expired or link not available).'
      : `Downloaded file is not a PDF (${mime || 'unknown type'}).`);
  }
  job.lastDownloadId = item.id;
  const gotName = item.filename.split(/[\\/]/).pop();
  if (job.dl.base && !gotName.toLowerCase().startsWith(safeFilename(job.dl.base).toLowerCase())) {
    log(job, `Chrome saved this as "${gotName}" instead of "${safeFilename(job.dl.base)}.pdf": another extension that renames downloads (e.g. "Shiphero 4 in 1 Bot") is overriding the name. Give Label Desk folder access at Start so it saves files itself, or turn that extension off while running.`, 'warn');
  }
  log(job, `Saved ${item.filename.split(/[\\/]/).slice(-3).join('/')} (${fmtBytes(item.fileSize || item.bytesReceived)})`, 'ok');
  return item;
}

// Writes a file straight into the chosen main folder (not through Chrome's downloads), so no
// other extension can rename it or drop it into Downloads. Returns the saved path, or null when
// there is no folder with edit access (then the caller falls back to a Chrome download).
let folderWriteWarned = false;
async function writeToFolder(relPath, data) {
  const dir = await getMergeFolder(false, 'readwrite');
  if (!dir) return null;
  try {
    const parts = relPath.split('/').filter(Boolean);
    // Chosen folder is the main folder itself (e.g. "ShipHero Batch Labels"): don't nest it again.
    if (parts.length > 1 && parts[0].toLowerCase() === dir.name.toLowerCase()) parts.shift();
    const file = parts.pop();
    let d = dir;
    for (const seg of parts) d = await d.getDirectoryHandle(seg, { create: true });
    const w = await (await d.getFileHandle(file, { create: true })).createWritable();
    await w.write(data);
    await w.close();
    return [dir.name, ...parts, file].join('/');
  } catch (e) {
    if (!folderWriteWarned) { folderWriteWarned = true; log(null, `Could not write into the folder (${e.message}); using Chrome downloads instead.`, 'warn'); }
    return null;
  }
}

// Size of a file in the chosen folder (same path rules as writeToFolder); -1 = no folder access, 0 = missing.
async function folderFileSize(relPath) {
  const dir = await getMergeFolder(false, 'read');
  if (!dir) return -1;
  try {
    const parts = relPath.split('/').filter(Boolean);
    if (parts.length > 1 && parts[0].toLowerCase() === dir.name.toLowerCase()) parts.shift();
    const file = parts.pop();
    let d = dir;
    for (const seg of parts) d = await d.getDirectoryHandle(seg);
    return (await (await d.getFileHandle(file)).getFile()).size;
  } catch (_) { return 0; }
}

// True when Chrome's download (absolute path) is the same file writeToFolder just wrote
// ("<chosen folder>/<sub>/<name>"), e.g. both are ...\ShipHero Batch Labels\Batch Label\8177051-L.pdf.
function isSameSavedFile(chromePath, savedPath) {
  const norm = (p) => '/' + String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '').toLowerCase();
  return norm(chromePath).endsWith(norm(savedPath));
}

// Saves bytes we already hold (already verified as PDF) to the job's folder.
async function saveBytes(job, base, buf) {
  const direct = await writeToFolder(targetName(job, base, 'pdf'), buf);
  if (direct) {
    log(job, `Saved ${direct} (${fmtBytes(buf.byteLength)})`, 'ok');
    return { filename: direct, direct: true };
  }
  armDownload(job, base);
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
  try {
    job.dl.own.add(url);
    job.dl.urls.add(normUrl(url));
    const id = await chrome.downloads.download({ url, filename: targetName(job, base, 'pdf'), conflictAction: 'overwrite', saveAs: false });
    if (job.dl.claimedId === null) job.dl.claimedId = id;
    return await waitDownloadComplete(job);
  } finally {
    await disarmDownload(job);
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

// ===================== Batch labels flow =====================
async function openListPage(job) {
  const tab = await ensureTabAlive(job);
  let onList = false;
  try {
    const u = new URL(tab.url || tab.pendingUrl);
    onList = u.host === new URL(settings.listUrl).host && u.pathname.replace(/\/+$/, '') === job.listPath;
  } catch (_) {}
  if (!onList) await chrome.tabs.update(job.tabId, { url: settings.listUrl });

  const idle = idleTracker();
  await waitFor(job, 'Opening batches page', async () => {
    await checkStillOnShipHero(job);
    const s = await probe(job, 'list');
    if (!s) { job.phase.detail = 'page loading'; return false; }
    if (s.loginPage) throw new Fatal('ShipHero is showing the login page. Log in, then press Start.');
    if (!s.onList) { job.phase.detail = 'navigating'; return false; }
    if (s.readyState === 'complete' && !s.busy && s.search) return s;
    job.phase.detail = s.busy ? `still loading (${s.busy})` : !s.search ? 'waiting for the search box' : 'loading';
    const quiet = s.readyState === 'complete' && !s.busy && s.netQuietMs >= QUIET_MS && s.domQuietMs >= QUIET_MS;
    if (!s.search && idle(quiet) >= 120000) throw new Error('Search box not found on the batches page (check the "search box" XPath).');
    return false;
  });
}

async function searchAndOpen(job, batchId) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await probe(job, 'search', batchId);
    if (!r || !r.ok) throw new Error('Search box not found.');
    const t0 = Date.now();
    const idle = idleTracker();
    const res = await waitFor(job, attempt > 1 ? `Searching (try ${attempt})` : 'Searching', async () => {
      const f = await probe(job, 'findRow', batchId);
      if (!f) return false;
      if (f.clicked) return f;
      job.phase.detail = f.busy ? `results loading (${f.busy})` : `${f.rows} row(s) shown`;
      const quiet = !f.busy && f.netQuietMs >= QUIET_MS && f.domQuietMs >= QUIET_MS && Date.now() - t0 >= 5000;
      if (idle(quiet) >= 4000) return f;
      return false;
    });
    if (res.clicked) return;
    log(job, `Batch ${batchId} not in results (try ${attempt}/3). Rows seen: ${res.sample.join(' | ') || 'none'}`, 'warn');
  }
  throw new Error(`Batch ${batchId} was not found in the search results.`);
}

// Waits until the batch page has REALLY finished loading. There is no order-count
// check anywhere: a 2000-order batch is waited for exactly like a 5-order batch.
// direct = the page was opened by URL (?batchId=...), not by clicking a search result.
async function waitBatchLoaded(job, batchId, direct = false) {
  let hardSince = null, reclicks = 0;
  const t0 = Date.now();
  const listIdle = idleTracker();
  const noBadgeIdle = idleTracker();
  const offPageIdle = idleTracker();
  const errorIdle = idleTracker();
  return waitFor(job, 'Loading batch page', async () => {
    await checkStillOnShipHero(job);
    const s = await probe(job, 'batch');
    if (s && (s.busy || s.readyState !== 'complete')) job.stallActive = true; // ShipHero still loading (big batch)
    // Network failure: Chrome shows its error page, or the computer is offline. Fail this try so it is retried.
    if (errorIdle(!s && (job.errorPage || !navigator.onLine)) >= 10000) {
      throw new NetFail(navigator.onLine ? 'The batch page could not load (network error).' : 'Network connection lost while loading the batch page.');
    }
    if (!s) { hardSince = null; job.phase.detail = job.errorPage ? 'network error, checking again' : 'page is navigating'; return false; }
    if (s.loginPage) throw new Fatal('ShipHero is showing the login page. Log in again, then press Start.');
    const soft = s.netQuietMs >= QUIET_MS && s.domQuietMs >= QUIET_MS;
    if (direct && !urlHasId(s.url, batchId)) {
      // Still on the previous page, or ShipHero redirected away (e.g. unknown batch).
      hardSince = null;
      job.phase.detail = 'opening batch';
      if (offPageIdle(s.readyState === 'complete' && !s.busy && soft) >= 20000) return { ...s, badges: [], notHere: true };
      return false;
    }
    offPageIdle(false);
    const hasBadge = s.badges.length > 0;
    const hard = s.readyState === 'complete' && !s.busy && hasBadge;
    if (hard) { if (hardSince === null) hardSince = Date.now(); } else hardSince = null;
    const heldFor = hard ? Date.now() - hardSince : 0;
    const status = hasBadge ? decideStatus(s.badges) : '';
    const printReady = s.print && s.print.found && !s.print.disabled;
    const needed = status !== 'Ready to Print' || printReady; // what we act on is on screen
    // 1. Ready = status visible, no loading indicators, and network + page content both settled.
    if (hard && soft) return s;
    // 2. The page keeps polling the server or redrawing small things after it has loaded. When the status
    //    is shown, nothing is loading, Print is enabled (for Ready to Print) and that has held for 5 s with
    //    EITHER the network OR the page content quiet, it is loaded. While a big batch is still loading,
    //    spinners or both network and page activity keep it waiting.
    if (hard && needed && heldFor >= 5000 && (s.netQuietMs >= QUIET_MS || s.domQuietMs >= QUIET_MS)) {
      log(job, `Batch ${batchId}: loaded (${s.netQuietMs >= QUIET_MS ? 'page still redrawing' : `${s.pending} background request(s) still running`}, but ${status === 'Ready to Print' ? 'status and Print button' : 'status'} ready for ${Math.round(heldFor / 1000)}s).`);
      return s;
    }
    // 3. Safety net: otherwise fully loaded for 60 s.
    if (hard && heldFor >= 60000) return s;

    job.phase.detail = s.busy ? `still loading (${s.busy})`
      : !hasBadge ? 'waiting for the status'
      : !needed ? 'waiting for the Print button'
      : `settling (${s.pending} request(s) in flight${s.domQuietMs < QUIET_MS ? ', page still changing' : ''})`;
    const quiet = s.readyState === 'complete' && !s.busy && soft;

    if (!hasBadge && s.onList) {
      if (listIdle(quiet) >= 5000 && Date.now() - t0 > 10000) {
        if (++reclicks > 3) throw new Error('The batch page did not open after clicking the row.');
        log(job, `Batch page didn't open, clicking the row again (${reclicks}/3)`, 'warn');
        await probe(job, 'findRow', batchId);
        listIdle(false);
      }
    } else listIdle(false);

    // Page fully stopped loading but shows no status badge. Opened by URL: fall back to
    // search sooner. Opened from search: record the status as Unknown.
    if (!hasBadge && !s.onList) {
      if (noBadgeIdle(quiet) >= (direct ? 45000 : 120000)) return s;
    } else noBadgeIdle(false);
    return false;
  }, { maxMs: settings.maxLoadMin * 60000, stall: true });
}

const batchUrl = (id) => settings.batchUrl.replace('{id}', encodeURIComponent(id));
// True when the URL contains this exact ID (so 807465 never matches a page for 8074653).
const urlHasId = (url, id) => new RegExp('(^|[^A-Za-z0-9])' + String(id).replace(/\W/g, '\\$&') + '([^A-Za-z0-9]|$)').test(decodeURIComponent(url || ''));

// Fast path: open the batch straight from its URL. Returns null if that didn't work,
// so the caller can fall back to the search flow.
async function openBatchDirect(job, id) {
  await ensureTabAlive(job);
  await chrome.tabs.update(job.tabId, { url: batchUrl(id) });
  await sleep(300);
  const page = await waitBatchLoaded(job, id, true);
  if (page.notHere) { log(job, `Batch ${id}: the direct link did not open the batch, using search instead.`, 'warn'); return null; }
  if (!page.badges.length) { log(job, `Batch ${id}: no status shown on the direct page, using search instead.`, 'warn'); return null; }
  // Accuracy: the page heading must name this batch ("Batch 8074653").
  const check = await probe(job, 'batch', id);
  if (check && check.idInText === false) { log(job, `Batch ${id}: the opened page does not show this Batch ID, using search instead.`, 'warn'); return null; }
  return page;
}

function decideStatus(badges) {
  const lower = badges.map((b) => b.toLowerCase().replace(/\s+/g, ' ').trim());
  if (lower.includes('shipped')) return 'Shipped';
  if (lower.includes('ready to print')) return 'Ready to Print';
  return badges[0] || 'Unknown';
}

// Waits for the button to use: 'print', or 'reprint' ("Reprint labels") when allowed and Print is not
// on the page. Returns null when neither shows up after the page has been fully quiet for 60 s.
async function waitLabelButton(job, allowPrint, allowReprint) {
  const idle = idleTracker();
  const want = allowPrint ? 'Print' : 'Reprint labels';
  return waitFor(job, `Waiting for ${want} button`, async () => {
    const s = await probe(job, 'batch');
    if (!s) return false;
    const pr = allowPrint ? s.print : { found: false };
    const re = allowReprint ? s.reprint : { found: false };
    // Settled = nothing loading and either network or page quiet (some batch pages keep polling the server).
    const quiet = s.readyState === 'complete' && !s.busy && (s.netQuietMs >= QUIET_MS || s.domQuietMs >= QUIET_MS);
    if (!s.busy && pr.found && !pr.disabled) return 'print';
    // Reprint only once the page has settled, so a Print button that is still rendering wins.
    if (!pr.found && re.found && !re.disabled && quiet) return 'reprint';
    const btn = pr.found ? pr : re;
    if (s.busy || (btn.found && btn.disabled)) job.stallActive = true; // ShipHero still preparing
    job.phase.detail = !btn.found ? 'not visible yet'
      : btn.disabled ? 'disabled (ShipHero still preparing)' : 'page busy';
    if (btn.found) idle(false);
    else if (idle(quiet) >= 60000) return 'none';
    return false;
  }, { stall: true }).then((r) => (r === 'none' ? null : r));
}

// Waits until the computer is online again (no time limit).
async function waitOnline(job) {
  if (navigator.onLine) return;
  log(job, 'The network is offline. Waiting for it to come back…', 'warn');
  await waitFor(job, 'Waiting for the network', async () => navigator.onLine);
  log(job, 'Network is back.', 'ok');
}

// which: 'print' or 'reprint'. try_.printed is set once the button was clicked, so a retry knows the
// labels exist in ShipHero and "Reprint labels" can be used.
// Reads "Batch ID: 8345565" from the first pages of a label PDF (cover / pick list pages). '' if not found.
async function labelBatchIdOf(buf) {
  if (!window.pdfjsLib || !window.LabelVerify) return '';
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf).slice(), isEvalSupported: false, disableFontFace: true }).promise;
  try {
    for (let i = 1; i <= Math.min(3, doc.numPages); i++) {
      const lines = LabelVerify.itemsToLines((await (await doc.getPage(i)).getTextContent()).items);
      for (const l of lines) { const m = /\bBatch ID:?\s*([A-Za-z0-9_-]+)/i.exec(l); if (m) return m[1]; }
    }
    return '';
  } finally { await doc.destroy(); }
}

// Safety: the label PDF must name THIS batch ("Batch ID: <id>" on its first page) before it is saved as
// <id>-L.pdf. A PDF for another batch is never saved. If the ID can't be read (layout changed), it is saved
// with a warning in the log.
async function checkLabelBatchId(job, batchId, buf) {
  let found = '';
  try { found = await labelBatchIdOf(buf); } catch (e) { log(job, `Batch ${batchId}: could not read the Batch ID inside the label (${e.message}); saving it anyway.`, 'warn'); return; }
  if (!found) { log(job, `Batch ${batchId}: no "Batch ID" text found inside the label PDF; saving it anyway.`, 'warn'); return; }
  if (String(found) !== String(batchId)) throw new Error(`Safety check: the downloaded label PDF is for Batch ${found}, not ${batchId}. It was NOT saved.`);
  if (job.tm) job.tm.idOk = true;
}

async function printAndDownload(job, batchId, which = 'print', try_ = {}) {
  armDownload(job, `${batchId}-L`);
  const canWrite = !!(await getMergeFolder(false, 'readwrite'));
  let directUrl = null;
  const labelUrls = new Set(); // PDF links ShipHero opened for this label, so their tabs can be closed
  try {
    await probe(job, 'arm');
    const c = await probe(job, 'clickPrint', which);
    if (!c || !c.ok) throw new Error(c ? c.reason : `Could not click ${which === 'reprint' ? 'Reprint labels' : 'Print'}`);
    try_.printed = true;
    if (job.tm) job.tm.clicked = Date.now();

    let confirmed = which !== 'reprint', lastCheck = 0;
    const silent = idleTracker();
    await waitFor(job, which === 'reprint' ? 'Waiting for reprinted label PDF' : 'Waiting for label PDF', async () => {
      if (job.dl.claimedId !== null) return true;
      if (!navigator.onLine) throw new NetFail('Network connection lost while waiting for the label PDF.');
      await checkStillOnShipHero(job);
      if (Date.now() - lastCheck >= 5000) {
        lastCheck = Date.now();
        if (!confirmed) {
          const d = await probe(job, 'confirmDialog');
          if (d && d.clicked) { confirmed = true; log(job, `Batch ${batchId}: confirmed "${d.clicked}" in the reprint box.`); }
        }
        // The batch page turned into Chrome's network error screen while waiting.
        const s = await probe(job, 'batch');
        if (s && (s.busy || s.pending > 0)) job.stallActive = true; // PDF still being generated / requested
        if (silent(!s && job.errorPage) >= 15000) throw new NetFail('The batch page failed with a network error while waiting for the label PDF.');
      }
      const cap = await probe(job, 'captured');
      for (const c2 of (cap && cap.captured) || []) {
        if (/^https?:/i.test(c2.url)) labelUrls.add(normUrl(c2.url));
        if (!looksLikeFileUrl(c2.url, c2.via)) continue;
        const age = Date.now() - c2.t;
        // With folder access, fetch the label ourselves and write it into the folder. ShipHero opens the
        // PDF link in a new tab (no Chrome download), so a short settle time is enough here.
        if (canWrite && /^https?:/i.test(c2.url) && age >= 600) {
          directUrl = c2.url;
          // Close ShipHero's PDF tab right away so it doesn't download the same PDF alongside our fetch.
          await closeLabelPdfTabs(job, batchId, labelUrls).catch(() => 0);
          return true;
        }
        // Otherwise (no folder access, or a blob: link): give a download ShipHero starts itself 3 s to be claimed first.
        if (age >= 3000 && !(canWrite && /^https?:/i.test(c2.url))) await startOwnDownload(job, c2.url);
      }
      for (const tid of [...job.dl.newTabs]) {
        let t;
        try { t = await chrome.tabs.get(tid); } catch (_) { job.dl.newTabs.delete(tid); continue; }
        if (t.status === 'loading') job.stallActive = true; // label PDF tab still loading
        const u = t.url || t.pendingUrl || '';
        if (/^https?:/i.test(u)) labelUrls.add(normUrl(u));
        if (t.status === 'complete' && /^(https?|blob|data):/i.test(u) && looksLikeFileUrl(u, 'tab')) await startOwnDownload(job, u);
      }
      job.phase.detail = job.dl.newTabs.size ? 'label tab opened, collecting PDF' : 'ShipHero is generating the PDF';
      return job.dl.claimedId !== null;
    }, { maxMs: settings.maxStartMin * 60000, stall: true });

    if (job.tm) job.tm.pdf = Date.now();
    if (directUrl && job.dl.claimedId === null) {
      setPhase(job, 'Downloading label PDF');
      const buf = await fetchBytes(job, directUrl); // no time limit; must be a complete PDF
      if (buf) {
        await checkLabelBatchId(job, batchId, buf);
        const saved = await writeToFolder(targetName(job, `${batchId}-L`, 'pdf'), buf);
        if (saved) { log(job, `Saved ${saved} (${fmtBytes(buf.byteLength)})`, 'ok'); return { buf }; }
        const item = await saveBytes(job, `${batchId}-L`, buf);
        return { item, buf };
      }
      log(job, `Batch ${batchId}: fetching the label directly failed (${job.note || 'unknown'}), using Chrome download.`, 'warn');
      await startOwnDownload(job, directUrl);
    }

    const item = await waitDownloadComplete(job);
    // Chrome saved it (possibly under a wrong name): with folder access, write the correctly
    // named copy into the folder and remove Chrome's copy from Downloads.
    if (canWrite) {
      const buf = await readBack(job, item);
      if (buf) {
        try { await checkLabelBatchId(job, batchId, buf); } catch (e) {
          await chrome.downloads.removeFile(item.id).catch(() => {}); // wrong batch: remove Chrome's copy too
          await chrome.downloads.erase({ id: item.id }).catch(() => {});
          throw e;
        }
        const saved = await writeToFolder(targetName(job, `${batchId}-L`, 'pdf'), buf);
        if (saved) {
          // Remove Chrome's copy only when it is a DIFFERENT file. When the main folder setting matches the
          // chosen folder, Chrome already saved it at exactly this path, and removing it would delete the label.
          if (!isSameSavedFile(item.filename, saved)) {
            await chrome.downloads.removeFile(item.id).catch(() => {});
            await chrome.downloads.erase({ id: item.id }).catch(() => {});
          }
          log(job, `Saved ${saved} (${fmtBytes(buf.byteLength)})`, 'ok');
          return { buf };
        }
      }
    }
    return { item, buf: null };
  } finally {
    await probe(job, 'disarm');
    await disarmDownload(job);
    // Close the label PDF tab now, and again shortly after in case ShipHero opens it late.
    const sweep = () => closeLabelPdfTabs(job, batchId, labelUrls).then((n) => { if (n) log(job, `Batch ${batchId}: closed ${n} label PDF tab(s).`); });
    await sweep();
    setTimeout(sweep, 4000);
    setTimeout(sweep, 15000);
  }
}

// A label that failed because of the NETWORK (offline, Chrome's network error page, a NETWORK_* download
// error) is tried again up to BATCH_TRIES times. Any other failure is recorded as Failed straight away.
// Once Print was clicked, ShipHero shows "Reprint labels" instead, and the retry clicks that.
const BATCH_TRIES = 3;
async function processBatchWithRetry(job, row) {
  // printed: Print was clicked in this run. prevFailed: this batch failed with a network error in the
  // previous run, so its labels may already exist in ShipHero (it then shows Reprint labels, not Print).
  const had = row.prevStatus !== undefined ? { status: row.prevStatus, error: row.prevError } : { status: row.status, error: row.error };
  const try_ = { printed: !!row.stallPrinted, force: !!reprintRun, prevFailed: /^failed$/i.test(had.status || '') && /network/i.test(had.error || '') };
  delete row.prevStatus; delete row.prevError;
  for (let attempt = 1; ; attempt++) {
    try_.attempt = attempt;
    try {
      const res = await processBatch(job, row, try_);
      if (attempt > 1 && res.status === 'Downloaded') log(job, `Batch ${row.id}: label saved on try ${attempt}.`, 'ok');
      return res;
    } catch (e) {
      if (e instanceof Halt || e instanceof Fatal) throw e;
      if (e instanceof StallFail) { e.printed = try_.printed; throw e; } // runJob moves it to the end of the queue
      if (!(e instanceof NetFail) && navigator.onLine) throw e; // not a network failure: no retry
      if (!(e instanceof NetFail)) e.message = `Network connection lost: ${e.message}`;
      if (attempt >= BATCH_TRIES) { e.message = `${e.message} (tried ${attempt} times)`; throw e; }
      log(job, `Batch ${row.id}: ${e.message} Retrying (${attempt + 1}/${BATCH_TRIES})${try_.printed ? ', using Reprint labels if Print is gone' : ''}…`, 'warn');
      await waitOnline(job);
      await waitFor(job, `Retrying in a moment (${attempt + 1}/${BATCH_TRIES})`, async (ms) => ms >= attempt * 5000);
    }
  }
}

// Where a batch's time went, for the log: page load · button · ShipHero making the PDF · saving.
function batchTiming(tm) {
  const s = (a, b) => (tm[a] && tm[b] ? `${((tm[b] - tm[a]) / 1000).toFixed(1)}s` : '–');
  return `page ${s('t0', 'loaded')} · button ${s('loaded', 'clicked')} · PDF ready ${s('clicked', 'pdf')} · save ${s('pdf', 'done')}`;
}

async function processBatch(job, row, try_ = {}) {
  const id = row.id;
  const tm = job.tm = { t0: Date.now() };
  let page = settings.directBatch ? await openBatchDirect(job, id) : null;
  if (!page) {
    await openListPage(job);
    await searchAndOpen(job, id);
    page = await waitBatchLoaded(job, id);
    // Accuracy: the search row matched this ID; warn if the page itself doesn't show it.
    const check = await probe(job, 'batch', id);
    if (check && check.idInText === false) log(job, `Batch ${id}: the ID is not shown on the opened page — the row matched it in search, so continuing.`, 'warn');
  }
  tm.loaded = Date.now();
  const status = decideStatus(page.badges);
  const ready = status === 'Ready to Print';
  // The label failed after Print was clicked (this run or the last one): ShipHero may now show the
  // batch as Shipped (or another status) with "Reprint labels". Only then is a non-ready batch printed.
  // force: the Reprint button on the Batch labels card asked for this batch to be downloaded again.
  const retryLabel = !!(try_.printed || try_.prevFailed || try_.force);
  if (!ready && !retryLabel) return { status };

  const use = await waitLabelButton(job, ready, ready || retryLabel);
  if (!use) {
    if (ready) throw new Error('Print button not found on the batch page (check the "Print button" XPath).');
    if (try_.force) throw new Error(`The batch shows "${status}", but no Re-print labels button was found (check the "Reprint labels button" XPath).`);
    if (try_.printed) throw new Error(`The label failed and the batch now shows "${status}", but no Reprint labels button was found (check the "Reprint labels button" XPath).`);
    log(job, `Batch ${id}: failed last run, now "${status}" with no Reprint labels button; recording the status.`, 'warn');
    return { status };
  }
  if (use === 'reprint') {
    log(job, `Batch ${id}: ${try_.force ? 'reprint requested' : try_.printed ? 'Print was already clicked' : 'failed in the last run'}, so the label is fetched again with "Reprint labels" (status ${status}).`, 'warn');
  }
  const got = await printAndDownload(job, id, use, try_);
  // Safety: never mark a batch Downloaded unless its label file is really in the folder.
  const size = await folderFileSize(targetName(job, `${id}-L`, 'pdf'));
  if (size === 0 && !got.item) { // written into the folder (no Chrome download to fall back on)
    throw new Error(`The label was downloaded, but ${settings.labelsFolder}/${id}-L.pdf is not in the folder.`);
  }

  if (settings.runMerge) {
    // Keep a copy of the label for merging. The label is only marked Downloaded after this,
    // so a merge can never start before the label is saved AND its copy is ready.
    setPhase(job, 'Keeping a copy for merging');
    const item = got.item;
    let buf = got.buf || null;
    for (let attempt = 1; attempt <= 3 && !buf && item; attempt++) {
      buf = await readBack(job, item);
      if (!buf && attempt < 3) { job.phase.detail = `retrying (${attempt}/3)`; await sleep(2000); }
    }
    if (buf && !tm.idOk && item) {
      try { await checkLabelBatchId(job, id, buf); } catch (e) {
        await chrome.downloads.removeFile(item.id).catch(() => {});
        await chrome.downloads.erase({ id: item.id }).catch(() => {});
        throw e;
      }
    }
    if (buf) await idbPut('L:' + id, new Blob([buf], { type: 'application/pdf' }));
    else log(job, `Batch ${id}: label saved, but a copy for merging could not be read (${job.note || 'not reachable'}). The merge step will try again from the saved file.`, 'warn');
    renderStorage();
  }
  tm.done = Date.now();
  return { status: 'Downloaded', timing: batchTiming(tm) + (tm.idOk ? ' · Batch ID ✓' : '') };
}

// ===================== Packing slips & cluster labels flow =====================
// Packing slips and cluster labels share ONE queue of orders. Each order page is opened once and both
// links are taken from the same first non-voided shipment: packing slip -> <id>-P.pdf,
// cluster label -> <Order Number>-L.pdf. Several order tabs work through the queue at the same time.

async function loadOrderPage(ctx, orderId) {
  await ensureTabAlive(ctx);
  await chrome.tabs.update(ctx.tabId, { url: settings.orderBaseUrl + encodeURIComponent(orderId) });
  await sleep(300);
  let hardSince = null;
  const noWidgetIdle = idleTracker();
  return waitFor(ctx, 'Loading order page', async () => {
    await checkStillOnShipHero(ctx);
    const p = await probe(ctx, 'order', { id: orderId });
    if (!p) { hardSince = null; ctx.phase.detail = 'page loading'; return false; }
    if (p.loginPage) throw new Fatal('ShipHero is showing the login page. Log in again, then press Start.');
    if (!p.onOrder || p.readyState !== 'complete') { hardSince = null; ctx.phase.detail = 'opening order'; return false; }
    const soft = p.netQuietMs >= QUIET_MS && p.domQuietMs >= QUIET_MS;
    const hard = !p.busy && p.widget;
    if (hard) { if (hardSince === null) hardSince = Date.now(); } else hardSince = null;
    if (hard && (soft || Date.now() - hardSince >= 60000)) return p;
    ctx.phase.detail = p.busy ? `still loading (${p.busy})`
      : !p.widget ? 'waiting for Shipments'
      : `settling (${p.pending} request(s) in flight)`;
    if (!p.widget) { if (noWidgetIdle(!p.busy && soft) >= 30000) return p; } else noWidgetIdle(false);
    return false;
  }, { maxMs: settings.maxLoadMin * 60000 });
}

// No shipment / all voided -> that status; otherwise null (there is something to download).
function orderPageStatus(page) {
  if (!page.widget || page.count === 0) return 'No shipment';
  if (!page.valid) return 'All shipments voided';
  return null;
}

// Fetches the PDF with the session (verified as a complete PDF) and saves it; falls back to a
// Chrome download. Returns the bytes when available (for merging), else null.
async function saveOrderDoc(ctx, orderId, href, fileBase, what, needCopy) {
  setPhase(ctx, `Fetching ${what}`);
  let buf = await fetchBytes(ctx, href);
  if (buf) {
    await saveBytes(ctx, fileBase, buf);
    return buf;
  }
  log(ctx, `Order ${orderId}: direct fetch failed (${ctx.note || 'unknown'}), using Chrome download.`, 'warn');
  armDownload(ctx, fileBase);
  let item;
  try {
    await startOwnDownload(ctx, href);
    if (ctx.dl.claimedId === null) throw new Error(`Chrome did not start the ${what} download.`);
    item = await waitDownloadComplete(ctx);
  } finally {
    await disarmDownload(ctx);
  }
  if (needCopy) buf = await readBack(ctx, item);
  return buf;
}

async function slipOnPage(ctx, row, page) {
  const st = orderPageStatus(page);
  if (st) return st;
  if (!page.valid.slip.href) throw new Error(`Packing slip link not found in shipment "${page.valid.title}" (check the "Packing Slip link" XPath).`);
  const fileBase = orderDocBase('slips', row);
  const linkedToBatch = row.batch && linked.has(row.batch);
  const nameBatch = fileBase.slice(0, -2); // "<BatchID>-P" -> BatchID, when slips are named by batch
  const byName = !!(jobs.labels.sheet && jobs.labels.sheet.rows.some((b) => b.id === nameBatch));
  const inCluster = !!(jobs.cluster.sheet && jobs.cluster.sheet.rows.some((c) => c.id === row.id || (row.num && c.num === row.num)));
  const keep = settings.runMerge && (linkedToBatch || byName || inCluster);
  const buf = await saveOrderDoc(ctx, row.id, page.valid.slip.href, fileBase, 'packing slip', keep);
  if (buf && keep) {
    const blob = new Blob([buf], { type: 'application/pdf' });
    if (linkedToBatch || inCluster) await idbPut('P:' + row.id, blob);
    if (byName && !linkedToBatch) await idbPut('P:' + nameBatch, blob);
    renderStorage();
  }
  return 'Downloaded';
}

// File name (without .pdf) of an order's document: packing slip <Order ID or Number>-P, cluster label <Order Number>-L.
function orderDocBase(kind, row) {
  if (kind === 'slips') return `${settings.slipNaming === 'number' && row.num ? row.num : row.id}-P`;
  return clusterBase(row);
}
// Cluster label file name: <Order Number>-L, or #<Order Number>-L with "Cluster label name" = #Order Number-L.pdf.
// Order ID when the number is empty. A "#" already typed in the sheet is not doubled.
const clusterNum = (row) => String(row.num || row.id).replace(/^#+/, '');
const clusterBase = (row) => `${settings.clusterNaming === 'hash' ? '#' : ''}${clusterNum(row)}-L`;

async function clusterOnPage(ctx, row, page) {
  const st = orderPageStatus(page);
  if (st) return st;
  if (!page.valid.label.href) throw new Error(`Label link not found in shipment "${page.valid.title}" (check the "Label link" XPath).`);
  // Same naming as the cluster Python script: <Order Number>-L.pdf (Order ID if the number is empty).
  const buf = await saveOrderDoc(ctx, row.id, page.valid.label.href, orderDocBase('cluster', row), 'label', settings.runMerge);
  if (buf && settings.runMerge) {
    await idbPut('CL:' + row.id, new Blob([buf], { type: 'application/pdf' }));
    renderStorage();
  }
  return 'Downloaded';
}

// ---- order tabs ----
const orderRun = { fatal: false };
const orderWorkers = []; // tabs working through the order queue right now

function makeWorker(n) {
  const wk = {
    n, kind: 'slips', title: `order tab ${n}`, tag: 'S', tabId: null, listPath: '', note: '', currentId: '', taskGen: 0,
    phase: { label: '', since: 0, detail: '' },
    dl: { armed: false, base: '', kind: '', claimedId: null, own: new Set(), urls: new Set(), newTabs: new Set() },
  };
  Object.defineProperty(wk, 'stop', { get: () => jobs.slips.stop || jobs.cluster.stop || orderRun.fatal });
  // "Skip" on either card skips the orders being worked on at that moment.
  Object.defineProperty(wk, 'skip', { get: () => (jobs.slips.skipGen || 0) + (jobs.cluster.skipGen || 0) > wk.taskGen });
  return wk;
}
// A worker seen as the packing-slip or cluster job (folder, file names, log tag, progress card).
const docCtx = (wk, kind) => Object.assign(Object.create(wk), { kind, parent: jobs[kind], tag: jobs[kind].tag, title: jobs[kind].title });

async function processOrderTask(wk, task, want) {
  wk.taskGen = (jobs.slips.skipGen || 0) + (jobs.cluster.skipGen || 0);
  wk.currentId = task.id;
  const parts = ['slips', 'cluster'].filter((k) => task[k] && want.has(k)).map((k) => [k, task[k]]);
  for (const [, row] of parts) row.busy = true;
  renderAll();
  const t0 = Date.now();
  let page = null, pageErr = null;
  try {
    page = await loadOrderPage(docCtx(wk, parts[0][0]), task.id); // ONE page load for both documents
  } catch (e) { pageErr = e; }
  try {
    for (const [kind, row] of parts) {
      const job = jobs[kind];
      const ctx = docCtx(wk, kind);
      try {
        if (pageErr) throw pageErr;
        const status = kind === 'slips' ? await slipOnPage(ctx, row, page) : await clusterOnPage(ctx, row, page);
        job.processed++;
        row.busy = false;
        await recordResult(job, row, status);
        log(job, `${rowLabel(job, row)} → ${status} (${fmtDur(Date.now() - t0)}, tab ${wk.n})`, status === 'Downloaded' ? 'ok' : '');
      } catch (e) {
        row.busy = false;
        if (e instanceof Halt && e.kind === 'stop') return;
        if (e instanceof Fatal) { orderRun.fatal = true; log(job, e.message, 'error'); return; }
        job.processed++;
        const msg = e instanceof Halt ? 'Skipped manually' : e.message;
        log(job, `${rowLabel(job, row)} → Failed: ${msg}`, 'error');
        await recordResult(job, row, 'Failed', msg);
      }
      if (kind === 'slips') {
        if (row.batch) scheduleMerge(row.batch);
        for (const c of clusterRowsForSlip(row)) scheduleClusterMerge(c.id);
      } else scheduleClusterMerge(row.id);
    }
  } finally {
    for (const [, row] of parts) row.busy = false;
    wk.currentId = '';
    renderAll();
  }
}

async function runOrderJobs(oj, windowId, activeFirst) {
  const want = new Set(oj.map((j) => j.kind));
  orderRun.fatal = false;
  for (const j of oj) {
    Object.assign(j, { active: true, stop: false, skip: false, skipGen: 0, state: 'Running', idx: -1, processed: 0, startedAt: Date.now(), endedAt: 0, tabId: null, extraTabs: [] });
  }
  // One task per Order ID: the packing-slip row and/or the cluster row of that order.
  const tasks = new Map();
  for (const j of oj) {
    for (const row of j.sheet.rows) {
      if (redownloadRun) { if (!(redownloadRun[j.kind] && redownloadRun[j.kind].has(row.id))) continue; } // Re-download: chosen rows only
      else if (resumeMode() && j.skipRe.test(row.status)) continue;
      if (row.dup) { await recordResult(j, row, 'Duplicate', 'Same ID appears earlier in the sheet'); continue; }
      if (row.invalid) { await recordResult(j, row, 'Failed', 'Invalid ID'); continue; }
      const t = tasks.get(row.id) || { id: row.id };
      t[j.kind] = row;
      tasks.set(row.id, t);
    }
  }
  const queue = [...tasks.values()];
  const shared = queue.filter((t) => t.slips && t.cluster).length;
  const n = Math.max(1, Math.min(Number(settings.orderTabs) || 2, 4, queue.length || 1));
  log(null, `Orders: ${queue.length} order page(s) to open${shared ? `, ${shared} of them shared by packing slip + cluster label` : ''}; ${n} tab(s) at a time.`);
  renderAll();

  let next = 0;
  orderWorkers.length = 0;
  for (let i = 0; i < n; i++) orderWorkers.push(makeWorker(i + 1));
  const work = async (wk, i) => {
    const tab = await chrome.tabs.create({ windowId, url: new URL(settings.orderBaseUrl).origin + '/', active: activeFirst && i === 0 });
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    wk.tabId = tab.id;
    for (const j of oj) { if (j.tabId === null) j.tabId = tab.id; j.extraTabs.push(tab.id); }
    while (!wk.stop) {
      const task = queue[next++];
      if (!task) break;
      await processOrderTask(wk, task, want);
    }
  };
  try {
    await Promise.all(orderWorkers.map((wk, i) => work(wk, i).catch((e) => {
      orderRun.fatal = true;
      log(null, `Order tab ${wk.n} stopped: ${e.message}`, 'error');
    })));
  } finally {
    const ended = orderRun.fatal || oj.some((j) => j.stop) ? 'Stopped' : 'Finished';
    if (want.has('cluster') && settings.runMerge && ended === 'Finished') {
      setTimeout(() => log(jobs.cluster, 'Cluster packs are ready. Click "Merge all" on the Cluster labels card to combine them into one PDF.'), 0);
    }
    for (const j of oj) {
      Object.assign(j, { active: false, idx: -1, endedAt: Date.now(), state: ended });
      log(j, `${ended} after ${fmtDur(j.endedAt - j.startedAt)}.`, ended === 'Finished' ? 'ok' : 'warn');
    }
    for (const wk of orderWorkers) for (const id of wk.dl.newTabs) oj[0].extraTabs.push(id);
    orderWorkers.length = 0;
    renderAll();
    updateChrome();
  }
}

// ===================== Merging =====================
// Orders are linked to a batch by the Batch ID column on the orders sheet.
const linked = new Map(); // batchId -> [order rows]

function buildLinks() {
  linked.clear();
  if (!jobs.labels.sheet || !jobs.slips.sheet) return;
  const ids = new Set(jobs.labels.sheet.rows.map((r) => r.id));
  for (const r of jobs.slips.sheet.rows) {
    if (r.batch && ids.has(r.batch)) {
      if (!linked.has(r.batch)) linked.set(r.batch, []);
      linked.get(r.batch).push(r);
    }
  }
}

let mergeWorker = null, mergeSeq = 0;
const mergeWaiters = new Map();
function mergeInWorker(parts, { skipBad = false, onProgress = null } = {}) {
  if (!mergeWorker) {
    mergeWorker = new Worker('merge-worker.js');
    mergeWorker.onmessage = (e) => {
      const w = mergeWaiters.get(e.data.id);
      if (e.data.progress !== undefined) { if (w && w.onProgress) w.onProgress(e.data.progress, e.data.total); return; }
      mergeWaiters.delete(e.data.id);
      if (w) e.data.ok ? w.resolve(e.data) : w.reject(new Error(e.data.error));
    };
    mergeWorker.onerror = (e) => {
      for (const w of mergeWaiters.values()) w.reject(new Error('Merge worker crashed: ' + (e.message || 'out of memory?')));
      mergeWaiters.clear();
      mergeWorker = null;
    };
  }
  const id = ++mergeSeq;
  return new Promise((resolve, reject) => {
    mergeWaiters.set(id, { resolve, reject, onProgress });
    Promise.all(parts.map(async (p) => ({ name: p.name, bytes: await p.blob.arrayBuffer() })))
      .then((bufs) => mergeWorker.postMessage({ id, parts: bufs, skipBad }, bufs.map((b) => b.bytes)))
      .catch(reject);
  });
}

// Finds the newest completed download Chrome saved as "<base>.pdf" in this job's folder and reads it
// back (from its source URL, or from disk when "Allow access to file URLs" is on). Stores the copy.
// ---- Reading PDFs straight from your folder (for "Merge now") ----
// You choose the main folder once (e.g. Downloads\ShipHero); Chrome remembers it.
let mergeDir = null;
async function handleStore(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('handles', mode);
    const req = fn(tx.objectStore('handles'));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}
// False when a remembered folder has been deleted or moved since it was chosen.
async function folderExists(d) {
  try { for await (const _ of d.entries()) break; return true; } catch (e) { return !(e && (e.name === 'NotFoundError' || e.name === 'NotReadableError')); }
}

async function getMergeFolder(ask, mode = 'read') {
  if (!mergeDir) mergeDir = (await handleStore('readonly', (s) => s.get('mergeDir')).catch(() => null)) || null;
  if (mergeDir) {
    let p = await mergeDir.queryPermission({ mode }).catch(() => 'denied');
    if (p !== 'granted' && ask) p = await mergeDir.requestPermission({ mode }).catch(() => 'denied');
    if (p === 'granted') {
      if (await folderExists(mergeDir)) return mergeDir;
      // The remembered folder no longer exists (deleted or moved): forget it and ask again.
      log(null, `The remembered folder "${mergeDir.name}" no longer exists (deleted or moved).${ask ? ' Choose the main folder again (e.g. Downloads\\ShipHero Batch Labels).' : ' Click "Folder…" on the Merged packs card to choose it again.'}`, 'warn');
      mergeDir = null;
      await handleStore('readwrite', (s) => s.delete('mergeDir')).catch(() => {});
      renderMerge();
    }
    if (!ask) return null;
  }
  if (!ask || !window.showDirectoryPicker) return null;
  try {
    mergeDir = await window.showDirectoryPicker({ id: 'label-desk-main', mode });
    // Remember it for next time; if that fails, still use it now.
    await handleStore('readwrite', (s) => s.put(mergeDir, 'mergeDir')).catch(() => {});
    log(jobs.merge, `Reading PDFs from the folder "${mergeDir.name}".`);
    renderMerge();
    return mergeDir;
  } catch (e) {
    if (e.name !== 'AbortError') log(jobs.merge, `Could not open that folder (${e.message}).`, 'warn');
    return null;
  }
}

// Looks for <name> in the chosen folder: <folder>/<sub>/, <folder>/<main>/<sub>/, or <folder>/ itself.
async function fileFromFolder(job, name) {
  const dir = await getMergeFolder(false);
  if (!dir) return null;
  const split = (p) => String(p || '').split(/[\\/]+/).map(safeFolder).filter(Boolean);
  const sub = split({ labels: settings.labelsFolder, slips: settings.slipsFolder, cluster: settings.clusterFolder }[job.kind]);
  for (const segs of [sub, [...split(settings.rootFolder), ...sub], []]) {
    let d = dir;
    for (const seg of segs) { d = d && (await d.getDirectoryHandle(seg).catch(() => null)); }
    if (!d) continue;
    const fh = await d.getFileHandle(name).catch(() => null);
    if (!fh) continue;
    const buf = await (await fh.getFile()).arrayBuffer();
    if (isPdf(buf)) return new Blob([buf], { type: 'application/pdf' });
    log(jobs.merge, `${name} was found in the folder but is not a complete PDF, so it is ignored.`, 'warn');
  }
  return null;
}

// ---- Fresh run: remove the previous run's PDFs ----
// Only *.pdf files inside the Batch Label, Packing Slip, Cluster Label and Merged folders of the
// chosen main folder are touched. The Excel file, Backups and anything else are never deleted.
async function listOldPdfs(dir) {
  const split = (p) => String(p || '').split(/[\\/]+/).map(safeFolder).filter(Boolean);
  const resolve = async (segs) => {
    for (const base of [[...split(settings.rootFolder), ...segs], segs]) {
      let d = dir;
      for (const seg of base) { d = d && (await d.getDirectoryHandle(seg).catch(() => null)); }
      if (d && base.length) return d;
    }
    return null;
  };
  const found = [];
  const collect = async (d, what, depth, prefix) => {
    for await (const [name, h] of d.entries()) {
      if (h.kind === 'file' && /\.pdf$/i.test(name)) found.push({ parent: d, name, what, path: prefix + name });
      else if (h.kind === 'directory' && depth > 0) await collect(h, what, depth - 1, `${prefix}${name}/`);
    }
  };
  const seen = new Set();
  for (const [what, folder, depth] of [['batch label', settings.labelsFolder, 0], ['packing slip', settings.slipsFolder, 0],
    ['cluster label', settings.clusterFolder, 0], ['merged', settings.mergeFolder, 2]]) {
    const segs = split(folder);
    if (!segs.length || seen.has(segs.join('/').toLowerCase())) continue; // never the main folder itself
    seen.add(segs.join('/').toLowerCase());
    const d = await resolve(segs);
    if (d) await collect(d, what, depth, `${segs.join('/')}/`);
  }
  return found;
}

async function deleteOldPdfs(list) {
  let ok = 0, failed = 0;
  for (const f of list) {
    try { await f.parent.removeEntry(f.name); ok++; } catch (e) { failed++; log(null, `Could not delete ${f.path} (${e.message}).`, 'warn'); }
  }
  log(null, `Deleted ${ok} old PDF(s) from the previous run${failed ? `; ${failed} could not be deleted (open in another program?)` : ''}.`, failed ? 'warn' : 'ok');
}

let pendingDelete = null; // PDFs listed at Start, deleted only after "Start now"

async function recoverCopy(job, base, key) {
  const fromFolder = await fileFromFolder(job, `${safeFilename(base)}.pdf`);
  if (fromFolder) { await idbPut(key, fromFolder); return fromFolder; }
  const folder = targetName(job, 'X', 'pdf').replace(/X\.pdf$/, '').replace(/\//g, '\\');
  const rx = (folder + base + '.pdf').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
  let items = [];
  try {
    items = await chrome.downloads.search({ filenameRegex: rx, state: 'complete', exists: true, orderBy: ['-startTime'], limit: 1 });
  } catch (_) {}
  const item = items[0];
  if (!item) return null;
  const buf = await readBack(job, item).catch(() => null);
  if (!buf) { log(jobs.merge, `${base}.pdf is saved but could not be read for merging (${job.note || 'not reachable'}).`, 'warn'); return null; }
  const blob = new Blob([buf], { type: 'application/pdf' });
  await idbPut(key, blob);
  return blob;
}

// Every batch on the batch sheet can be merged: the Batch ID is enough.
const mergeTargets = () => (settings.runMerge && jobs.labels.sheet ? jobs.labels.sheet.rows.filter((r) => !r.dup && !r.invalid) : []);

let mergeChain = Promise.resolve();
function scheduleMerge(batchId, final = false, force = false) {
  if (!settings.runMerge && !force) return mergeChain;
  mergeChain = mergeChain.then(() => doMerge(batchId, final, force)).catch((e) => log(jobs.merge, `Batch ${batchId}: ${e.message}`, 'error'));
  return mergeChain;
}
function mergeAllReady(force = false) {
  const rows = jobs.labels.sheet ? jobs.labels.sheet.rows.filter((r) => !r.dup && !r.invalid) : [];
  for (const r of force ? rows : mergeTargets()) scheduleMerge(r.id, true, force);
  const crows = jobs.cluster.sheet ? jobs.cluster.sheet.rows.filter((r) => !r.dup && !r.invalid) : [];
  for (const r of force ? crows : clusterMergeTargets()) scheduleClusterMerge(r.id, true, force);
  return mergeChain;
}

// Finds a PDF for this batch: the copy kept during the run, else the file already saved on disk.
async function findCopy(job, key, base) {
  return (await idbGet(key)) || (await recoverCopy(job, base, key));
}

// force = you pressed "Merge now": use whatever <BatchID>-L / -P files exist, whatever the sheet says,
// and merge again even if the batch was merged before.
async function doMerge(batchId, final, force = false) {
  const job = jobs.merge;
  const lrow = jobs.labels.sheet && jobs.labels.sheet.rows.find((r) => r.id === batchId);
  if (!lrow || (!force && /^Merged/.test(lrow.merged || ''))) return;
  // Packing slips for this batch: orders linked to it on the orders sheet, or else simply the
  // file <BatchID>-P.pdf in the packing slip folder (no Order ID needed).
  const orders = linked.get(batchId) || [];

  // Decide only once the label and every linked order have been processed.
  const labelBusy = !!lrow.busy; // a batch tab is still working on this label
  const waiting = orders.filter((o) => !o.status || o.busy);
  if ((!lrow.status || labelBusy || waiting.length) && !final) return;
  if (!orders.length && jobs.slips.active && !final) return; // a <BatchID>-P.pdf may still be on its way

  // Merge only when the label AND every packing slip are available; otherwise record what is missing.
  // Confirm both sides: use the stored copy, or recover it from the file already saved on disk.
  setPhase(job, `Checking label + slips for ${batchId}`);
  // No status yet (e.g. "Merge now" on files from an earlier run): look for the saved file anyway.
  const labelBlob = force || lrow.status === 'Downloaded' || (final && !lrow.status)
    ? await findCopy(jobs.labels, 'L:' + batchId, `${batchId}-L`)
    : null;
  const slips = [], missingSlips = [];
  if (orders.length) {
    for (const o of orders) {
      const base = `${settings.slipNaming === 'number' && o.num ? o.num : o.id}-P`;
      const b = force || o.status === 'Downloaded' ? await findCopy(jobs.slips, 'P:' + o.id, base) : null;
      if (b) slips.push({ name: o.id, blob: b }); else missingSlips.push(o.id);
    }
  } else {
    const b = await findCopy(jobs.slips, 'P:' + batchId, `${batchId}-P`);
    if (b) slips.push({ name: batchId, blob: b }); else missingSlips.push(`${batchId}-P.pdf`);
  }
  const problems = [];
  if (!labelBlob) {
    const why = lrow.status && lrow.status !== 'Downloaded' ? ` (${lrow.status})` : lrow.status ? ' (copy not readable)' : force ? ` (${batchId}-L.pdf not found)` : ' (not processed)';
    problems.push(`Label missing: ${batchId}${why}`);
  }
  if (missingSlips.length) {
    const shown = missingSlips.slice(0, 50).join(', ') + (missingSlips.length > 50 ? ` … (+${missingSlips.length - 50} more)` : '');
    problems.push(`Packing slip missing: ${shown}`);
  }
  if (problems.length) {
    const text = 'Not merged · ' + problems.join(' · ');
    await recordMerge(lrow, text);
    log(job, `Batch ${batchId}: ${text}`, 'warn');
    return;
  }

  job.stop = false;
  job.active = true;
  job.state = 'Running';
  job.dateFolder = job.dateFolder || localDate();
  job.currentId = batchId;
  setPhase(job, `Merging label + ${slips.length} slip(s)`);
  updateChrome();
  try {
    const label = { name: `${batchId}-L`, blob: labelBlob };
    const parts = settings.mergeOrder === 'slipsFirst' ? [...slips, label] : [label, ...slips];
    const res = await mergeInWorker(parts);
    await saveBytes(job, batchId, res.bytes.buffer);
    const text = `Merged · ${res.pages} pages · label + ${slips.length} slip(s)`;
    await recordMerge(lrow, text);
    log(job, `Batch ${batchId}: ${text}`, 'ok');
    await verifyBatch(lrow, res.bytes);
    await idbDel('L:' + batchId);
    for (const s of slips) await idbDel('P:' + s.name);
  } catch (e) {
    if (e instanceof Halt) return;
    await recordMerge(lrow, `Merge failed: ${e.message}`);
    throw e;
  } finally {
    job.active = false;
    job.currentId = '';
    job.state = 'Idle';
    renderStorage();
    renderAll();
    updateChrome();
  }
}

// ---- Cluster label + packing slip, per order ----
// Each order on the Cluster tab is merged with the packing slip of the same order (matched by
// Order ID, else by Order Number) into Merged/<Cluster Label>/<Order Number>.pdf.
const clusterMergeTargets = () => (settings.runMerge && jobs.cluster.sheet ? jobs.cluster.sheet.rows.filter((r) => !r.dup && !r.invalid) : []);
const allMergeRows = () => [...mergeTargets(), ...clusterMergeTargets()];
const slipBaseFor = (row) => `${settings.slipNaming === 'number' && row.num ? row.num : row.id}-P`;
function slipRowFor(crow) {
  const rows = jobs.slips.sheet ? jobs.slips.sheet.rows : [];
  return rows.find((r) => r.id === crow.id) || (crow.num ? rows.find((r) => r.num && r.num === crow.num) : null) || null;
}
function clusterRowsForSlip(srow) {
  const rows = jobs.cluster.sheet ? jobs.cluster.sheet.rows : [];
  return rows.filter((c) => c.id === srow.id || (srow.num && c.num === srow.num));
}

function scheduleClusterMerge(orderId, final = false, force = false) {
  if (!settings.runMerge && !force) return mergeChain;
  mergeChain = mergeChain.then(() => doClusterMerge(orderId, final, force)).catch((e) => log(jobs.merge, `Order ${orderId}: ${e.message}`, 'error'));
  return mergeChain;
}

async function doClusterMerge(orderId, final, force = false) {
  const job = jobs.merge;
  const sheet = jobs.cluster.sheet;
  const crow = sheet && sheet.rows.find((r) => r.id === orderId);
  if (!crow || (!force && /^Merged/.test(crow.merged || ''))) return;
  const srow = slipRowFor(crow);

  // Wait until both the cluster label and that order's packing slip are done.
  const clusterBusy = !!crow.busy;
  const slipBusy = !!(srow && srow.busy);
  if ((!crow.status || clusterBusy || (srow && !srow.status) || slipBusy || (!srow && jobs.slips.active)) && !final) return;

  const name = crow.num || crow.id;
  setPhase(job, `Checking cluster label + slip for ${name}`);
  const labelBlob = force || crow.status === 'Downloaded' || (final && !crow.status)
    ? await findCopy(jobs.cluster, 'CL:' + crow.id, clusterBase(crow)) : null;
  const slipBase = slipBaseFor(srow || crow);
  const slipKey = 'P:' + (srow ? srow.id : crow.id);
  const slipBlob = !srow || force || srow.status === 'Downloaded' || (final && !srow.status)
    ? await findCopy(jobs.slips, slipKey, slipBase) : null;

  const problems = [];
  if (!labelBlob) problems.push(`Label missing: ${clusterBase(crow)}.pdf${crow.status && crow.status !== 'Downloaded' ? ` (${crow.status})` : ''}`);
  if (!slipBlob) problems.push(`Packing slip missing: ${slipBase}.pdf${srow && srow.status && srow.status !== 'Downloaded' ? ` (${srow.status})` : ''}`);
  if (problems.length) {
    const text = 'Not merged · ' + problems.join(' · ');
    await recordMerge(crow, text, sheet);
    log(job, `Order ${name}: ${text}`, 'warn');
    return;
  }

  Object.assign(job, { stop: false, active: true, state: 'Running', currentId: name, subFolder: settings.clusterFolder });
  job.dateFolder = job.dateFolder || localDate();
  setPhase(job, 'Merging cluster label + packing slip');
  updateChrome();
  try {
    const label = { name: clusterBase(crow), blob: labelBlob };
    const slip = { name: slipBase, blob: slipBlob };
    const res = await mergeInWorker(settings.mergeOrder === 'slipsFirst' ? [slip, label] : [label, slip]);
    await saveBytes(job, name, res.bytes.buffer);
    const text = `Merged · ${res.pages} pages · label + slip`;
    await recordMerge(crow, text, sheet);
    log(job, `Order ${name}: ${text}`, 'ok');
    await idbDel('CL:' + crow.id);
  } catch (e) {
    if (e instanceof Halt) return;
    await recordMerge(crow, `Merge failed: ${e.message}`, sheet);
    throw e;
  } finally {
    Object.assign(job, { active: false, currentId: '', state: 'Idle', subFolder: '' });
    renderStorage();
    renderAll();
    updateChrome();
  }
}

// ---- Item verification (after merging) ----
// Compares the item details on the LAST label page ("SKU Barcode" + item name, e.g. page 27)
// with the packing slip's Item Description / Qty (e.g. page 28) inside the merged PDF.
async function verifyBatch(lrow, bytes) {
  if (!settings.runVerify || !window.LabelVerify || !window.pdfjsLib) return null;
  const job = jobs.merge;
  setPhase(job, `Verifying items for ${lrow.id}`);
  let r;
  try {
    r = await LabelVerify.verifyMergedPdf(new Uint8Array(bytes).slice().buffer, undefined, lrow.id);
  } catch (e) {
    r = { ok: false, verdict: 'Not verified', detail: `could not read the merged PDF (${e.message})` };
  }
  const text = `${r.verdict} · ${r.detail}`;
  lrow.verified = text;
  const L = (r.label && r.label.items) || [];
  const S = r.slips || [];
  const many = S.length > 1;
  const slipJoin = (f) => S.map((sl) => (many ? `${sl.order || 'slip p' + sl.page}: ` : '') + sl.items.map(f).join(' | ')).join('; ');
  const values = {
    'Verify Status': r.verdict,
    'Label SKU': L.map((it) => it.sku).join(' | '),
    'Label Item': L.map((it) => it.name).join(' | '),
    'Label Qty': L.map((it) => (it.perOrder ? `${it.perOrder} per order (${it.picked} for ${r.label.orders} orders)` : it.picked ? `${it.picked} picked` : '')).join(' | '),
    'Slip SKU': slipJoin((it) => it.sku),
    'Slip Item': slipJoin((it) => it.name),
    'Slip Qty': slipJoin((it) => String(it.qty)),
    'Verify Detail': r.detail,
  };
  for (const [col, v] of Object.entries(values)) writeCol(jobs.labels.sheet, lrow, col, v);
  log(job, `Batch ${lrow.id}: ${text}${r.pagesRead ? ` (read ${r.pagesRead} of ${r.pageCount} pages)` : ''}`, r.ok ? 'ok' : r.verdict === 'MISMATCH' ? 'error' : 'warn');
  renderAll();
  await saveWorkbook();
  return r;
}

// Reads Merged/<Batch Label>/<BatchID>.pdf from the chosen folder (for "Verify").
// Works whichever folder was chosen: Downloads, the main folder, or "Merged".
// Merged batch packs live in Merged/<Batch Label>/; older runs used Merged/<date>/ folders, still searched.
async function findMergedFolders() {
  const dir = await getMergeFolder(false);
  if (!dir) return { dir: null, mergedDir: null, folders: [] };
  const split = (p) => String(p || '').split(/[\\/]+/).map(safeFolder).filter(Boolean);
  const walk = async (segs) => { let d = dir; for (const s of segs) { d = d && (await d.getDirectoryHandle(s).catch(() => null)); } return d; };
  const isDate = (n) => /^\d{4}-\d{2}-\d{2}$/.test(n);
  const folders = [];
  const mergedDir = dir.name.toLowerCase() === split(settings.mergeFolder).join('/').toLowerCase()
    ? dir
    : (await walk([...split(settings.rootFolder), ...split(settings.mergeFolder)])) || (await walk(split(settings.mergeFolder)));
  if (mergedDir) {
    const packs = await mergedDir.getDirectoryHandle(safeFolder(settings.labelsFolder)).catch(() => null);
    if (packs) folders.push({ d: packs, label: `${mergedDir.name}/${packs.name}` });
    const old = [];
    try {
      for await (const [name, h] of mergedDir.entries()) if (h.kind === 'directory' && isDate(name)) old.push([name, h]);
    } catch (_) { /* folder gone */ }
    old.sort((a, b) => b[0].localeCompare(a[0]));
    for (const [name, h] of old) folders.push({ d: h, label: `${mergedDir.name}/${name}` });
    folders.push({ d: mergedDir, label: mergedDir.name });
  }
  if (isDate(dir.name)) folders.push({ d: dir, label: dir.name });
  folders.push({ d: dir, label: dir.name }); // files placed directly in the chosen folder
  return { dir, mergedDir, folders };
}

async function readMergedFromFolder(batchId, located) {
  for (const f of located.folders) {
    const fh = await f.d.getFileHandle(`${safeFilename(batchId)}.pdf`).catch(() => null);
    if (fh) return { buf: await (await fh.getFile()).arrayBuffer(), where: f.label };
  }
  return null;
}

async function verifyAllInFolder() {
  const rows = mergeTargets();
  let match = 0, bad = 0;
  const missing = [];
  const located = await findMergedFolders();
  if (!located.dir) { log(jobs.merge, 'Verify: no folder access. Click "Folder…" and choose the main folder (e.g. Downloads\\ShipHero Batch Labels).', 'warn'); return; }
  log(jobs.merge, `Verify: chosen folder "${located.dir.name}"; looking in ${located.folders.map((f) => f.label).join(', ') || '(no Merged folder found)'}.`);
  Object.assign(jobs.merge, { active: true, state: 'Running', stop: false });
  updateChrome();
  try {
    for (const row of rows) {
      jobs.merge.currentId = row.id;
      const got = await readMergedFromFolder(row.id, located);
      if (!got) { missing.push(row.id); continue; }
      const r = await verifyBatch(row, got.buf);
      if (r && r.ok) match++; else bad++;
    }
  } finally {
    Object.assign(jobs.merge, { active: false, state: 'Idle', currentId: '' });
    renderAll();
    updateChrome();
  }
  log(jobs.merge, `Verify finished: ${match} match, ${bad} mismatch / not verified${missing.length ? `, ${missing.length} batch(es) have no merged PDF (e.g. ${missing.slice(0, 3).join(', ')})` : ''}.`, bad || missing.length ? 'warn' : 'ok');
  if (missing.length === rows.length && rows.length) {
    log(jobs.merge, `None of the merged PDFs were found. Click "Folder…" on the Merged packs card and choose "${safeFolder(settings.rootFolder)}" (the folder that contains "${safeFolder(settings.mergeFolder)}").`, 'warn');
  }
}

// ---- "Merge all" for cluster packs (same idea as pdf_merger.py) ----
// Combines every per-order cluster pack in Merged/<Cluster Label> into ONE PDF, in natural name order,
// skipping files that can't be read, and saves it under the name you type in that same folder.
// Earlier "Merge all" results in that folder are never fed back in.
const natKey = (n) => n.toLowerCase().split(/(\d+)/).map((t) => (/^\d+$/.test(t) ? t.padStart(20, '0') : t)).join('');
const COMBINED_PREFIX = /^Cluster_All_/i;
let combinePlan = null;

const hasPdf = async (d) => {
  try { for await (const [n, h] of d.entries()) if (h.kind === 'file' && /\.pdf$/i.test(n)) return true; } catch (_) { /* folder gone */ }
  return false;
};

// Searches DOWN from a folder (any depth up to 5) for the merged cluster-pack folder that contains PDFs:
// Merged/<Cluster Label> (or an older Merged/<date>/Cluster). The top-level "Cluster Label" folder holds the
// separate -L labels, not packs, so only folders inside "Merged" count. Skips the extension's own code folder.
async function searchClusterFolders(root) {
  const found = [];
  const clusterNames = new Set(['cluster', safeFolder(settings.clusterFolder).toLowerCase()]);
  const mergedName = safeFolder(settings.mergeFolder).toLowerCase();
  const walk = async (d, segs, depth) => {
    const inMerged = segs.slice(0, -1).some((x) => x.toLowerCase() === mergedName);
    if (clusterNames.has(d.name.toLowerCase()) && (inMerged || depth === 0) && (await hasPdf(d))) found.push({ d, label: segs.join('/') });
    if (depth >= 5) return;
    const subs = [];
    try {
      for await (const [n, h] of d.entries()) {
        if (h.kind === 'directory' && !/^(shiphero-batch-labels|lib|icons|node_modules)$/i.test(n) && !n.startsWith('.')) subs.push([n, h]);
      }
    } catch (_) { return; } // folder gone or unreadable: skip it
    for (const [n, h] of subs) await walk(h, [...segs, n], depth + 1);
  };
  await walk(root, [root.name], 0);
  // Prefer the current layout (Merged/<Cluster Label>), then the newest older date folder.
  const dateOf = (f) => (f.label.match(/\d{4}-\d{2}-\d{2}/) || [''])[0];
  found.sort((a, b) => (dateOf(a) ? 1 : 0) - (dateOf(b) ? 1 : 0) || dateOf(b).localeCompare(dateOf(a)));
  return found[0] || null;
}

async function findClusterPackFolder() {
  // 1. the usual places relative to the remembered folder
  const located = await findMergedFolders();
  if (located.mergedDir) {
    const c = await located.mergedDir.getDirectoryHandle(safeFolder(settings.clusterFolder)).catch(() => null);
    if (c && (await hasPdf(c))) return { d: c, label: `${located.mergedDir.name}/${c.name}` };
  }
  // 2. anywhere below the remembered folder (also finds packs from older runs in Merged/<date>/Cluster)
  return located.dir ? searchClusterFolders(located.dir) : null;
}

async function combinedNames() {
  try { return ((await chrome.storage.local.get('combinedFiles')).combinedFiles || []).map((x) => String(x).toLowerCase()); } catch (_) { return []; }
}

async function openCombine() {
  if (anyActive()) { log(jobs.cluster, 'Merge all: wait until the current run has finished.', 'warn'); return; }
  log(jobs.cluster, 'Merge all: looking for cluster packs…');
  const dir = await getMergeFolder(true, 'readwrite');
  if (!dir) { log(jobs.cluster, 'Merge all needs permission to edit the folder: click "Folder…" on the Merged packs card, choose the main folder, and allow editing.', 'warn'); return; }
  const folder = await findClusterPackFolder();
  if (!folder) {
    // Let the user point at the folder directly (needs a fresh click for Chrome's folder picker).
    log(jobs.cluster, `Merge all: no cluster packs found inside the remembered folder "${dir.name}". Click "Choose folder…" and select ${safeFolder(settings.mergeFolder)}\\${safeFolder(settings.clusterFolder)} or any folder above it.`, 'warn');
    combinePlan = null;
    $('#combineInfo').textContent = `No cluster packs found inside "${dir.name}". Choose the folder that holds them (${safeFolder(settings.mergeFolder)}\\${safeFolder(settings.clusterFolder)}, or any folder above it).`;
    $('#combinePick').hidden = false;
    $('#combineGo').hidden = true;
    $('#combineName').parentElement.hidden = true;
    $('#combineForm').hidden = false;
    $('#combineForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  await showCombine(folder);
}

// Lets the user pick the Cluster folder (or a folder above it) for this Merge all.
async function pickClusterFolder() {
  if (!window.showDirectoryPicker) return;
  let picked;
  try {
    picked = await window.showDirectoryPicker({ id: 'label-desk-cluster', mode: 'readwrite' });
  } catch (e) {
    if (e.name !== 'AbortError') log(jobs.cluster, `Merge all: could not open that folder (${e.message}).`, 'warn');
    return;
  }
  const folder = (await hasPdf(picked)) && picked.name.toLowerCase() !== 'merged'
    ? ((await searchClusterFolders(picked)) || { d: picked, label: picked.name })
    : await searchClusterFolders(picked);
  if (!folder) { log(jobs.cluster, `Merge all: no PDFs or Cluster folder found inside "${picked.name}".`, 'warn'); $('#combineInfo').textContent = `No cluster packs found inside "${picked.name}". Try the Cluster folder itself.`; return; }
  await showCombine(folder);
}

async function showCombine(folder) {
  $('#combinePick').hidden = true;
  $('#combineGo').hidden = false;
  $('#combineName').parentElement.hidden = false;
  const done = await combinedNames();
  // Which files are per-order cluster packs? With the Cluster tab loaded: exactly the files named after its
  // orders (<Order Number>.pdf, or <Order ID>.pdf). Without it: everything except files that look like an
  // earlier combined PDF (made by Merge all or by hand / pdf_merger.py), so nothing is merged twice.
  const crows = jobs.cluster.sheet ? jobs.cluster.sheet.rows.filter((r) => !r.dup && !r.invalid) : [];
  const packCase = new Map(crows.map((r) => [`${safeFilename(r.num || r.id)}.pdf`.toLowerCase(), `${safeFilename(r.num || r.id)}.pdf`]));
  const packNames = new Set(packCase.keys());
  const files = [], ignored = [];
  for await (const [n, h] of folder.d.entries()) {
    if (h.kind !== 'file' || !/\.pdf$/i.test(n)) continue;
    const isPack = packNames.size
      ? packNames.has(n.toLowerCase())
      : !COMBINED_PREFIX.test(n) && !done.includes(n.toLowerCase()) && !/cluster|merged|combined|(^|[_\s-])all([_\s.-]|$)/i.test(n);
    (isPack ? files : ignored).push(n);
  }
  files.sort((a, b) => (natKey(a) < natKey(b) ? -1 : natKey(a) > natKey(b) ? 1 : 0));
  if (ignored.length) log(jobs.cluster, `Merge all: not included (not a per-order cluster pack${packNames.size ? ' from the Cluster tab' : ''}): ${ignored.join(', ')}.`);
  if (!files.length) { log(jobs.cluster, `Merge all: no cluster packs to combine in ${folder.label}${packNames.size ? ' for the orders on the Cluster tab' : ''}.`, 'warn'); return; }
  const missingPacks = packNames.size ? [...packNames].filter((n) => !files.some((f) => f.toLowerCase() === n)).map((n) => packCase.get(n)) : [];
  if (missingPacks.length) log(jobs.cluster, `Merge all: ${missingPacks.length} order(s) on the Cluster tab have no pack in ${folder.label}: ${missingPacks.slice(0, 20).join(', ')}${missingPacks.length > 20 ? '…' : ''}.`, 'warn');
  const date = (folder.label.match(/\d{4}-\d{2}-\d{2}/) || [localDate()])[0];
  combinePlan = { folder, files, replace: '' };
  $('#combineName').value = `Cluster_All_${date}_${files.length}_orders.pdf`;
  $('#combineInfo').textContent = `${files.length} PDF(s) in ${folder.label} will be combined in name order (${files[0]} … ${files[files.length - 1]}). The combined PDF is saved in the same folder.`;
  $('#combineGo').textContent = 'Combine';
  $('#combineForm').hidden = false;
  // Make the name box impossible to miss: scroll to it, highlight it, focus the name.
  $('#combineForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#combineForm').classList.remove('flash');
  void $('#combineForm').offsetWidth;
  $('#combineForm').classList.add('flash');
  $('#combineName').focus();
  $('#combineName').select();
  log(jobs.cluster, `Merge all: ${files.length} cluster pack(s) found in ${folder.label}. Type a name in the box on the Cluster labels card and click Combine.`);
}

async function runCombine() {
  if (!combinePlan || anyActive()) return;
  let name = $('#combineName').value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '');
  if (!name || /^\.?pdf$/i.test(name)) { $('#combineInfo').textContent = 'Type a name for the combined PDF.'; return; }
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  const { folder, files } = combinePlan;
  const exists = await folder.d.getFileHandle(name).then(() => true).catch(() => false);
  if (exists && combinePlan.replace !== name) {
    combinePlan.replace = name;
    $('#combineGo').textContent = 'Replace';
    $('#combineInfo').textContent = `A file named "${name}" already exists in ${folder.label}. Click Replace to overwrite it, or type another name.`;
    return;
  }
  const inputs = files.filter((f) => f.toLowerCase() !== name.toLowerCase());
  combineRunning = true;
  updateChrome();
  for (const b of ['#combineGo', '#combineCancel']) $(b).disabled = true;
  const t0 = Date.now();
  try {
    $('#combineInfo').textContent = `Reading ${inputs.length} PDF(s)…`;
    const parts = [];
    for (const f of inputs) parts.push({ name: f, blob: await (await folder.d.getFileHandle(f)).getFile() });
    const res = await mergeInWorker(parts, { skipBad: true, onProgress: (i, n) => { $('#combineInfo').textContent = `Combining ${i} / ${n}…`; } });
    $('#combineInfo').textContent = 'Saving…';
    const w = await (await folder.d.getFileHandle(name, { create: true })).createWritable();
    await w.write(res.bytes);
    await w.close();
    const done = await combinedNames();
    if (!done.includes(name.toLowerCase())) done.push(name.toLowerCase());
    await chrome.storage.local.set({ combinedFiles: done.slice(-200) }).catch(() => {});
    log(jobs.cluster, `Merge all: saved ${folder.label}/${name} · ${res.counts.length} PDF(s), ${res.pages} pages, ${fmtBytes(res.bytes.byteLength)}, ${fmtDur(Date.now() - t0)}.`, 'ok');
    if (res.skipped && res.skipped.length) {
      log(jobs.cluster, `Merge all: ${res.skipped.length} file(s) could not be read and were left out: ${res.skipped.map((x) => x.name).join(', ')}.`, 'warn');
    }
    $('#combineForm').hidden = true;
    combinePlan = null;
  } catch (e) {
    log(jobs.cluster, `Merge all failed: ${e.message}`, 'error');
    $('#combineInfo').textContent = `Failed: ${e.message}`;
  } finally {
    combineRunning = false;
    for (const b of ['#combineGo', '#combineCancel']) $(b).disabled = false;
    updateChrome();
  }
}

async function recordMerge(row, text, sheet = jobs.labels.sheet) {
  row.merged = text;
  writeCol(sheet, row, 'Merged', text);
  renderAll();
  await saveWorkbook();
}

// ===================== Excel =====================
const cellText = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
};

// Reads one sheet. Batches: A = Batch ID. Orders: A = Order ID, B = Order Number, optional Batch ID column.
function readSheet(ws, name, kind, batchIds) {
  const keyCount = kind === 'labels' ? 1 : 2;
  const extras = kind === 'slips' ? ['Status', 'Error'] : kind === 'labels' ? ['Status', 'Error', 'Merged', ...VERIFY_COLS] : ['Status', 'Error', 'Merged'];
  const sheet = { name, ws, rows: [], cols: {}, headerRow: -1, hasHeader: false, batchCol: -1 };
  if (!ws || !ws['!ref']) {
    extras.forEach((x, i) => { sheet.cols[x] = keyCount + i; });
    return sheet;
  }
  const range = XLSX.utils.decode_range(ws['!ref']);
  const get = (r, c) => { const cell = ws[XLSX.utils.encode_cell({ r, c })]; return cell ? cell.v : ''; };
  const idCol = range.s.c;
  const hasHeader = !/^\d+$/.test(cellText(get(range.s.r, idCol)));
  const first = hasHeader ? range.s.r + 1 : range.s.r;
  Object.assign(sheet, { hasHeader, headerRow: hasHeader ? range.s.r : -1 });

  if (hasHeader) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const h = cellText(get(range.s.r, c)).toLowerCase();
      for (const x of extras) if (h === x.toLowerCase() && sheet.cols[x] === undefined) sheet.cols[x] = c;
      if (kind === 'slips' && c >= idCol + 2 && /batch/.test(h) && sheet.batchCol < 0) sheet.batchCol = c;
    }
    let next = Math.max(range.e.c + 1, idCol + keyCount);
    for (const x of extras) if (sheet.cols[x] === undefined) sheet.cols[x] = next++;
  } else {
    if (kind === 'slips' && batchIds && batchIds.size) {
      // No header: column C is the Batch ID column when its values are Batch IDs from the first sheet.
      const vals = [];
      for (let r = first; r <= range.e.r; r++) { const v = cellText(get(r, idCol + 2)); if (v) vals.push(v); }
      if (vals.length && vals.every((v) => /^\d+$/.test(v)) && vals.filter((v) => batchIds.has(v)).length >= Math.ceil(vals.length / 2)) {
        sheet.batchCol = idCol + 2;
      }
    }
    let next = idCol + keyCount + (sheet.batchCol >= 0 ? 1 : 0);
    for (const x of extras) sheet.cols[x] = next++;
  }

  // No Batch ID column, but the Order Number column holds Batch IDs from the first sheet
  // (e.g. Order Number 8074649 = Batch 8074649): link orders to batches through it.
  if (kind === 'slips' && sheet.batchCol < 0 && batchIds && batchIds.size) {
    const vals = [];
    for (let r = first; r <= range.e.r; r++) { const v = cellText(get(r, idCol + 1)); if (v) vals.push(v); }
    if (vals.length && vals.filter((v) => batchIds.has(v)).length >= Math.ceil(vals.length / 2)) sheet.linkByNumber = true;
  }

  const seen = new Set();
  for (let r = first; r <= range.e.r; r++) {
    const id = cellText(get(r, idCol));
    if (!id) continue;
    const row = {
      r, id,
      num: keyCount > 1 ? cellText(get(r, idCol + 1)) : '',
      batch: sheet.batchCol >= 0 ? cellText(get(r, sheet.batchCol)) : sheet.linkByNumber ? cellText(get(r, idCol + 1)) : '',
      status: cellText(get(r, sheet.cols.Status)),
      error: cellText(get(r, sheet.cols.Error)),
      merged: sheet.cols.Merged !== undefined ? cellText(get(r, sheet.cols.Merged)) : '',
      verified: sheet.cols['Verify Status'] !== undefined && cellText(get(r, sheet.cols['Verify Status']))
        ? `${cellText(get(r, sheet.cols['Verify Status']))} · ${cellText(get(r, sheet.cols['Verify Detail']))}` : '',
      dup: seen.has(id),
      invalid: !/^[A-Za-z0-9_-]+$/.test(id),
    };
    seen.add(id);
    sheet.rows.push(row);
  }
  return sheet;
}

function setCell(sheet, r, c, v) {
  const ws = sheet.ws;
  const addr = XLSX.utils.encode_cell({ r, c });
  if (v === '' || v === null || v === undefined) {
    if (ws[addr]) ws[addr] = { t: 's', v: '' };
  } else ws[addr] = { t: 's', v: String(v) };
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r, c }, e: { r, c } };
  range.e.r = Math.max(range.e.r, r);
  range.e.c = Math.max(range.e.c, c);
  ws['!ref'] = XLSX.utils.encode_range(range);
}

// Writes a value into a named column; adds the column header the first time it is used.
function writeCol(sheet, row, col, value) {
  const c = sheet.cols[col];
  if (sheet.hasHeader && value) {
    const h = sheet.ws[XLSX.utils.encode_cell({ r: sheet.headerRow, c })];
    if (!h || !cellText(h.v)) setCell(sheet, sheet.headerRow, c, col);
  }
  if (value || sheet.ws[XLSX.utils.encode_cell({ r: row.r, c })]) setCell(sheet, row.r, c, value);
}

function assignSheets() {
  const lname = $('#sheet-labels').value, sname = $('#sheet-slips').value;
  jobs.labels.sheet = lname && book.wb.Sheets[lname] ? readSheet(book.wb.Sheets[lname], lname, 'labels') : null;
  const batchIds = new Set(jobs.labels.sheet ? jobs.labels.sheet.rows.map((r) => r.id) : []);
  jobs.slips.sheet = sname && book.wb.Sheets[sname] ? readSheet(book.wb.Sheets[sname], sname, 'slips', batchIds) : null;
  // Safety: packing slips are opened by Order ID. If that column holds the Batch IDs from the
  // first sheet, those pages would be the wrong orders, so the sheet is flagged and not run.
  if (jobs.slips.sheet) {
    const S = jobs.slips.sheet;
    S.idsAreBatches = batchIds.size > 0 && S.rows.length > 0 && S.rows.filter((r) => batchIds.has(r.id)).length >= Math.ceil(S.rows.length / 2);
  }
  const cname = $('#sheet-cluster').value;
  jobs.cluster.sheet = cname && book.wb.Sheets[cname] ? readSheet(book.wb.Sheets[cname], cname, 'cluster') : null;
  buildLinks();
  renderSheetNotes();
  renderAll();
  updateChrome();
}

function renderSheetNotes() {
  const notes = $('#sheetNotes');
  notes.textContent = '';
  const add = (text, cls = '') => notes.appendChild(el('div', cls, text));
  const L = jobs.labels.sheet, S = jobs.slips.sheet, C = jobs.cluster.sheet;
  $('#fileInfo').textContent = `${book.name} · ${L ? L.rows.length : 0} batches · ${S ? S.rows.length : 0} orders · ${C ? C.rows.length : 0} cluster orders`;
  for (const [job, sh] of [[jobs.labels, L], [jobs.slips, S], [jobs.cluster, C]]) {
    if (!sh) continue;
    const dups = sh.rows.filter((r) => r.dup).length;
    const bad = sh.rows.filter((r) => r.invalid).length;
    if (dups) add(`${job.title}: ${dups} duplicate ID(s) will be marked "Duplicate" and not downloaded twice.`, 'warn');
    if (bad) add(`${job.title}: ${bad} ID(s) contain spaces or symbols and will be marked "Invalid ID".`, 'warn');
  }
  if (S && L && S.idsAreBatches) {
    add('The orders sheet lists Batch IDs, not Order IDs, so packing slips are not downloaded from it (Order IDs open the order pages). Merging still works: each batch is paired with <BatchID>-P.pdf from the Packing Slip folder.', 'warn');
  } else if (S && L) {
    if (S.batchCol < 0 && !S.linkByNumber) {
      add('Merging needs to know which batch each order belongs to: put the Batch ID in column C, or in the Order Number column. Without it, labels and slips are still downloaded but not merged.', 'warn');
    } else {
      const linkedOrders = [...linked.values()].reduce((n, a) => n + a.length, 0);
      const unknown = S.rows.filter((r) => r.batch && !linked.has(r.batch)).length;
      add(`${S.linkByNumber ? 'Order Number column matches the Batch IDs' : 'Batch ID column found'}: ${linkedOrders} order(s) linked to ${linked.size} batch(es) for merging.`, 'ok');
      if (unknown) add(`${unknown} order(s) name a Batch ID that is not on the batch sheet; they won't be merged.`, 'warn');
    }
  }
  if (book.wb && book.wb.SheetNames.length < 2) add('This file has one sheet only. Add a second sheet with Order ID and Order Number for packing slips.', 'warn');
  if (book.wb && !C) add('No Cluster sheet selected. Add a "Cluster" tab (A = Order ID, B = Order Number) to download cluster labels.', settings.runCluster ? 'warn' : '');
}

function workbookBytes() {
  return XLSX.write(book.wb, { bookType: book.bookType, type: 'array' });
}

// Jobs write into the same file, so saves are queued one after another.
let saveChain = Promise.resolve();
function saveWorkbook() {
  saveChain = saveChain.then(async () => {
    book.unsaved = true;
    if (!book.handle) return;
    try {
      const w = await book.handle.createWritable();
      await w.write(workbookBytes());
      await w.close();
      book.unsaved = false;
    } catch (e) {
      log(null, `Could not save "${book.name}" (${e.message}). Close it in Excel if it is open — it retries on the next update. "Download updated Excel" also works.`, 'warn');
    }
  });
  return saveChain;
}

async function recordResult(job, row, status, error = '') {
  const sheet = job.sheet;
  row.status = status;
  row.error = error;
  writeCol(sheet, row, 'Status', status);
  writeCol(sheet, row, 'Error', error);
  renderAll();
  await saveWorkbook();
}

// ===================== UI =====================
let rowsView = 'labels';

// Verification results written next to each batch in the batch sheet.
const VERIFY_COLS = ['Verify Status', 'Label SKU', 'Label Item', 'Label Qty', 'Slip SKU', 'Slip Item', 'Slip Qty', 'Verify Detail'];
const verifyClass = (v) => (/^Match/.test(v || '') ? 's-downloaded' : /^MISMATCH/.test(v || '') ? 's-failed' : v ? 's-other' : '');

function statusClass(s) {
  const l = (s || '').toLowerCase();
  if (!l) return '';
  if (l === 'downloaded') return 's-downloaded';
  if (l.startsWith('merged')) return 's-merged';
  if (l === 'shipped') return 's-shipped';
  if (l === 'failed' || l.startsWith('merge failed')) return 's-failed';
  return 's-other';
}

const jobEl = (job, sel) => document.querySelector(`#job-${job.kind} ${sel}`);

// Don't redraw while the user is selecting/hovering the line (so text can be copied); click an ID to copy it.
function setNow(job, parts) {
  const now = jobEl(job, '.now');
  if (!now.dataset.copyWired) {
    now.dataset.copyWired = '1';
    now.addEventListener('mouseenter', () => (now.dataset.hold = '1'));
    now.addEventListener('mouseleave', () => { if (!String(window.getSelection() || '')) delete now.dataset.hold; });
    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && now.contains(sel.anchorNode)) now.dataset.hold = '1';
      else if (!now.matches(':hover')) delete now.dataset.hold;
    });
    now.addEventListener('click', async (e) => {
      const b = e.target.closest('b');
      if (!b || String(window.getSelection() || '')) return;
      const id = b.textContent.trim();
      try { await navigator.clipboard.writeText(id); b.dataset.copied = '1'; b.title = 'Copied ✓'; setTimeout(() => { delete b.dataset.copied; b.title = 'Click to copy'; }, 1200); } catch (_) {}
    });
  }
  if (now.dataset.hold) return;
  now.textContent = '';
  for (const [text, cls] of parts) {
    const n = cls === 'br' ? el('br') : cls ? el(cls === 'b' ? 'b' : 'span', cls === 'b' ? '' : cls, text) : document.createTextNode(text);
    if (cls === 'b') n.title = 'Click to copy';
    now.appendChild(n);
  }
}

function renderJob(job) {
  if (job.kind === 'merge') return renderMerge();
  const rows = job.sheet ? job.sheet.rows : [];
  const total = rows.length;
  const done = rows.filter((r) => r.status).length;
  jobEl(job, '.fill').style.width = total ? `${(done / total) * 100}%` : '0';
  jobEl(job, '.done').textContent = done;
  jobEl(job, '.total').textContent = total;
  const chip = jobEl(job, '.chip');
  chip.textContent = job.state;
  chip.className = 'chip ' + job.state.toLowerCase();

  let txt = '';
  if (job.active && job.startedAt) {
    const elapsed = Date.now() - job.startedAt;
    const remaining = isOrderJob(job) || (job.kind === 'labels' && !reprintRun) ? rows.filter((r) => !r.status || r.busy).length
      : rows.slice(Math.max(job.idx, 0)).filter((r) => !(resumeMode() && job.skipRe.test(r.status))).length;
    txt = fmtDur(elapsed) + (job.processed > 0 && remaining > 0 ? ` · ~${fmtDur((elapsed / job.processed) * remaining)} left` : '');
  } else if (job.endedAt) txt = `took ${fmtDur(job.endedAt - job.startedAt)}`;
  else if (!job.sheet) txt = 'no sheet';
  jobEl(job, '.ptext').textContent = txt;

  const row = rows[job.idx];
  if (job.active && (isOrderJob(job) || job.kind === 'labels')) {
    // one line per tab (order tabs, or batch tabs)
    const parts = [];
    const tabs = job.kind === 'labels' ? batchWorkers : orderWorkers;
    for (const wk of tabs) {
      if (!wk.currentId) continue;
      if (parts.length) parts.push(['', 'br']);
      parts.push([`Tab ${wk.n}: `], [wk.currentId, 'b'], [` · ${wk.phase.label} `], [fmtDur(Date.now() - wk.phase.since), 't'], [wk.phase.detail ? ` · ${wk.phase.detail}` : '']);
    }
    setNow(job, parts);
  } else if (job.active && row) {
    setNow(job, [[row.id, 'b'], [` · ${job.phase.label} `], [fmtDur(Date.now() - job.phase.since), 't'], [job.phase.detail ? ` · ${job.phase.detail}` : '']]);
  } else setNow(job, []);
  jobEl(job, '.skip').disabled = !job.active;
  jobEl(job, '.showtab').disabled = job.tabId === null;
}

function renderMerge() {
  const job = jobs.merge;
  const rows = allMergeRows();
  const total = rows.length;
  const done = rows.filter((r) => /^Merged/.test(r.merged || '')).length;
  jobEl(job, '.fill').style.width = total ? `${(done / total) * 100}%` : '0';
  jobEl(job, '.done').textContent = done;
  jobEl(job, '.total').textContent = total;
  const chip = jobEl(job, '.chip');
  const state = !settings.runMerge ? 'Off' : job.active ? 'Running' : total ? 'Waiting' : 'Idle';
  chip.textContent = state;
  chip.className = 'chip ' + state.toLowerCase();
  jobEl(job, '.ptext').textContent = settings.runMerge
    ? `${mergeDir ? `reads "${mergeDir.name}" · ` : ''}→ ${safeFolder(settings.mergeFolder)}/${safeFolder(settings.labelsFolder)}${settings.runCluster ? ` + ${safeFolder(settings.clusterFolder)}` : ''}` : '';
  if (job.active) setNow(job, [[job.currentId || '', 'b'], [` · ${job.phase.label} `], [fmtDur(Date.now() - job.phase.since), 't'], [job.phase.detail ? ` · ${job.phase.detail}` : '']]);
  else setNow(job, total ? [] : [[mergeBlockReason() || 'Nothing to merge yet.']]);
  $('#mergeNow').disabled = !settings.runMerge || !total || anyActive();
  $('#mergeFolderBtn').disabled = anyActive();
  $('#mergeNow').title = total ? 'Merge every batch whose label is ready, using the packing slips available now' : (mergeBlockReason() || 'Nothing to merge yet.');
}

setInterval(() => { for (const j of Object.values(jobs)) if (j.active) renderJob(j); }, 1000);

function renderRows() {
  const job = jobs[rowsView];
  for (const b of document.querySelectorAll('.segbtn')) b.classList.toggle('active', b.dataset.view === rowsView);
  for (const j of workJobs()) $('#cnt-' + j.kind).textContent = j.sheet ? j.sheet.rows.length : '';

  const heads = job.kind === 'labels' ? ['#', 'Batch ID', 'Status', 'Merged', 'Verified', 'Error']
    : job.kind === 'slips' ? ['#', 'Order ID', 'Order #', 'Batch', 'Status', 'Error']
    : ['#', 'Order ID', 'Order #', 'Status', 'Merged', 'Error'];
  $('#rowsHead').textContent = '';
  const htr = el('tr');
  for (const h of heads) htr.appendChild(el('th', '', h));
  $('#rowsHead').appendChild(htr);

  const tb = $('#rows');
  tb.textContent = '';
  const frag = document.createDocumentFragment();
  (job.sheet ? job.sheet.rows : []).forEach((row, i) => {
    const tr = el('tr');
    const current = !!row.busy || (job.kind === 'labels' && job.active && i === job.idx);
    if (current) tr.className = 'active';
    const cells = [[i + 1, ''], [row.id, 'id']];
    if (job.kind === 'slips') cells.push([row.num, 'id'], [row.batch, 'id']);
    if (job.kind === 'cluster') cells.push([row.num, 'id']);
    cells.push([row.status || (current ? 'working…' : '—'), statusClass(row.status)]);
    if (job.kind === 'labels' || job.kind === 'cluster') cells.push([row.merged || '', statusClass(row.merged)]);
    if (job.kind === 'labels') cells.push([row.verified || '', verifyClass(row.verified)]);
    cells.push([row.error || '', 'err']);
    for (const [txt, cls] of cells) {
      const td = el('td', cls, txt);
      if (cls === 'err' && txt) td.title = txt;
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  });
  tb.appendChild(frag);
  const active = tb.querySelector('tr.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

const REPORT_OK = new Set(['Downloaded', 'Merged', 'Pending', 'Waiting']);
// Plain-language list of every row that did not succeed, with a Copy button.
function problemDesc(job, r) {
  if (job.kind === 'merge') return r.merged || 'Not merged';
  if (job.kind === 'verify') return r.verified || '';
  const st = r.status || 'Failed';
  const why = r.error && r.error !== st ? r.error : st === 'No shipment' ? 'no label found on ShipHero (order not shipped yet, or label voided)' : '';
  return why ? `${st} — ${why}` : st;
}
function problemName(job, r) {
  if (job.kind === 'cluster') return `Order #${r.num || '?'} (ID ${r.id})`;
  if (job.kind === 'slips') return `Order #${r.num || '?'} (ID ${r.id})${r.batch ? ' · Batch ' + r.batch : ''}`;
  if (job.kind === 'merge' || job.kind === 'verify') return String(r.num ? `#${r.num} (${r.id})` : r.id);
  return `Batch ${r.id}`;
}
function problemList(job, rows) {
  const wrap = el('div', 'fails');
  const head = el('div', 'fails-head');
  head.append(el('span', '', `⚠ ${rows.length} need${rows.length === 1 ? 's' : ''} attention`));
  const lines = rows.map((r) => `${problemName(job, r)}: ${problemDesc(job, r)}`);
  const btn = el('button', 'ghost xs', 'Copy list');
  btn.onclick = async () => {
    try { await navigator.clipboard.writeText(lines.join('\n')); btn.textContent = 'Copied ✓'; } catch { btn.textContent = 'Copy failed'; }
    setTimeout(() => (btn.textContent = 'Copy list'), 1500);
  };
  head.appendChild(btn);
  if ((job.kind === 'cluster' || job.kind === 'slips') && !anyActive()) {
    const rb = el('button', 'primary xs', `Retry ${rows.length === 1 ? 'it' : 'all ' + rows.length}`);
    rb.title = 'Download these orders again';
    rb.onclick = () => retryRows(job.kind, rows.map((r) => r.id));
    head.appendChild(rb);
  }
  wrap.appendChild(head);
  rows.forEach((r, i) => {
    const d = el('div', 'fail-row');
    d.append(el('b', '', problemName(job, r)), el('span', '', problemDesc(job, r)));
    d.title = lines[i];
    wrap.appendChild(d);
  });
  return wrap;
}

// Retry failed: reuse the Re-download run for just these Order IDs.
function retryRows(kind, ids) {
  if (anyActive() || !ids.length) return;
  $('#redlSlips').checked = kind === 'slips';
  $('#redlCluster').checked = kind === 'cluster';
  $('#redlSlips').disabled = kind !== 'slips';
  $('#redlCluster').disabled = kind !== 'cluster';
  document.querySelector('input[name="redlWhich"][value="ids"]').checked = true;
  $('#redlIds').value = ids.join(', ');
  log(jobs[kind], `Retrying ${ids.length} order(s): ${ids.join(', ')}`);
  $('#redlGo').click();
}

function renderReport() {
  const box = $('#report');
  box.textContent = '';
  const groups = [];
  for (const job of workJobs()) {
    if (job.sheet && job.sheet.rows.some((r) => r.status)) groups.push([job, job.sheet.rows.map((r) => r.status || 'Pending'), job.sheet.rows.filter((r) => r.status && !REPORT_OK.has(r.status))]);
  }
  if (allMergeRows().length) {
    const mrows = allMergeRows();
    if (mrows.some((r) => r.merged)) {
      groups.push([jobs.merge, mrows.map((r) => (r.merged || 'Waiting').split(':')[0].split(' · ')[0]), mrows.filter((r) => /^(Merge failed|Not merged)/.test(r.merged || ''))]);
    }
  }
  for (const [job, statuses, fails] of groups) {
    const counts = new Map();
    for (const s of statuses) counts.set(s, (counts.get(s) || 0) + 1);
    const order = ['Downloaded', 'Merged', 'Shipped', 'Failed'];
    const keys = [...counts.keys()].sort((a, b) => {
      if (a === 'Pending' || a === 'Waiting') return 1;
      if (b === 'Pending' || b === 'Waiting') return -1;
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib) || a.localeCompare(b);
    });
    const rep = el('div', 'rep k-' + job.kind);
    rep.appendChild(el('h3', '', job.title));
    const stats = el('div', 'stats');
    for (const k of keys) {
      const d = el('div', 'stat ' + (k === 'Pending' || k === 'Waiting' ? '' : statusClass(k)));
      d.append(el('b', '', counts.get(k)), el('span', '', k));
      stats.appendChild(d);
    }
    rep.appendChild(stats);
    if (fails.length) rep.appendChild(problemList(job, fails));
    box.appendChild(rep);
  }
  // Item verification summary
  const vrows = jobs.labels.sheet ? jobs.labels.sheet.rows.filter((r) => r.verified) : [];
  if (vrows.length) {
    const vjob = { kind: 'verify', title: 'Item verification' };
    const counts = new Map();
    for (const r of vrows) { const k = r.verified.split(' · ')[0]; counts.set(k, (counts.get(k) || 0) + 1); }
    const rep = el('div', 'rep k-verify');
    rep.appendChild(el('h3', '', vjob.title));
    const stats = el('div', 'stats');
    for (const [k, n] of counts) { const d = el('div', 'stat ' + verifyClass(k)); d.append(el('b', '', n), el('span', '', k)); stats.appendChild(d); }
    rep.appendChild(stats);
    const fails = vrows.filter((r) => !/^Match/.test(r.verified));
    if (fails.length) {
      const f = el('div', 'fails');
      for (const r of fails) { const d = el('div'); d.append(el('b', '', r.id + ' '), document.createTextNode(r.verified)); f.appendChild(d); }
      rep.appendChild(f);
    }
    box.appendChild(rep);
  }
  $('#reportCard').hidden = !groups.length && !vrows.length;
  $('#reportWhen').textContent = anyActive() ? 'live' : '';
}

function renderPathPreview() {
  const lines = [];
  // Build with a dummy name, then show a readable placeholder (placeholders would be sanitized).
  const show = (job, label) => 'Downloads/' + targetName(job, 'X', 'pdf').replace(/X\.pdf$/, label);
  if (settings.runLabels) lines.push(show(jobs.labels, '<Batch ID>-L.pdf'));
  if (settings.runSlips) lines.push(show(jobs.slips, settings.slipNaming === 'number' ? '<Order #>-P.pdf' : '<Order ID>-P.pdf'));
  if (settings.runCluster) lines.push(show(jobs.cluster, settings.clusterNaming === 'hash' ? '#<Order #>-L.pdf' : '<Order #>-L.pdf'));
  if (settings.runMerge) lines.push(show({ ...jobs.merge, subFolder: '' }, '<Batch ID>.pdf'));
  if (settings.runMerge && settings.runCluster) lines.push(show({ ...jobs.merge, subFolder: settings.clusterFolder }, '<Order #>.pdf'));
  $('#pathPreview').textContent = lines.join('\n') || 'Nothing selected.';
}

function renderAll() {
  for (const j of Object.values(jobs)) renderJob(j);
  renderRows();
  renderReport();
  renderPathPreview();
}

function updateChrome() {
  const active = anyActive();
  const runnable = workJobs().some((j) => settings[j.runKey] && j.sheet && j.sheet.rows.length);
  $('#startBtn').disabled = active || !runnable;
  $('#stopBtn').disabled = !active;
  $('#drop').classList.toggle('loaded', !!book.wb);
  $('#drop').style.pointerEvents = active ? 'none' : '';
  for (const j of workJobs()) $('#sheet-' + j.kind).disabled = active;
  $('#exportBtn').disabled = !book.wb;
  $('#clusterMergeAll').disabled = active;
  $('#reprintBtn').disabled = active || !(jobs.labels.sheet && jobs.labels.sheet.rows.length);
  $('#reprintGo').disabled = active;
  $('#redlSlipsBtn').disabled = active || !(jobs.slips.sheet && jobs.slips.sheet.rows.length);
  $('#redlClusterBtn').disabled = active || !(jobs.cluster.sheet && jobs.cluster.sheet.rows.length);
  $('#redlGo').disabled = active;
  $('#remergeBtn').disabled = active || !((jobs.labels.sheet && jobs.labels.sheet.rows.length) || (jobs.cluster.sheet && jobs.cluster.sheet.rows.length));
  $('#remergeGo').disabled = active;
  $('#mergeNow').disabled = !settings.runMerge || !allMergeRows().length || active;
  const stopped = !active && workJobs().some((j) => j.state === 'Stopped');
  $('#pulse').className = 'pulse' + (active ? ' on' : stopped ? ' stopped' : '');
  $('#pulseText').textContent = active ? 'Running' : stopped ? 'Stopped' : book.wb ? 'Ready' : 'Idle';
  $('#dropTitle').textContent = book.wb
    ? (book.handle ? 'Statuses are written back into this file' : 'Loaded read-only — use "Download updated Excel" afterwards')
    : 'Choose or drop the master Excel file';
}

// ---- file loading ----
async function onFileChosen(file, handle) {
  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    Object.assign(book, { wb, name: file.name, handle, bookType: ext === 'xls' ? 'biff8' : 'xlsx', original: buf.slice(0), unsaved: false });
    const clusterName = wb.SheetNames.find((n) => /cluster/i.test(n)) || '';
    const others = wb.SheetNames.filter((n) => n !== clusterName);
    for (const [kind, pick] of [['labels', others[0]], ['slips', others[1]], ['cluster', clusterName || wb.SheetNames[2]]]) {
      const sel = $('#sheet-' + kind);
      sel.textContent = '';
      sel.appendChild(new Option('(none)', ''));
      for (const n of wb.SheetNames) sel.appendChild(new Option(n, n));
      sel.value = pick || '';
    }
    $('#sheetPickers').hidden = false;
    for (const j of Object.values(jobs)) Object.assign(j, { endedAt: 0, state: 'Idle' });
    assignSheets();
    log(null, `Loaded ${file.name}.`);
  } catch (e) {
    $('#fileInfo').textContent = 'Could not read that file.';
    log(null, `Could not read file: ${e.message}`, 'error');
  }
}

async function useHandle(h) {
  let perm = 'denied';
  try { perm = await h.requestPermission({ mode: 'readwrite' }); } catch (_) {}
  await onFileChosen(await h.getFile(), perm === 'granted' ? h : null);
}

async function pickFile() {
  if (anyActive()) return;
  if (window.showOpenFilePicker) {
    try {
      const [h] = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: 'Excel workbook', accept: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
          'application/vnd.ms-excel': ['.xls'],
        } }],
      });
      await useHandle(h);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
      log(null, `File picker unavailable (${e.message}); using basic upload.`, 'warn');
    }
  }
  $('#fileInput').click();
}

const drop = $('#drop');
drop.addEventListener('click', pickFile);
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFile(); } });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (anyActive()) return;
  const item = e.dataTransfer.items && e.dataTransfer.items[0];
  if (item && item.getAsFileSystemHandle) {
    try {
      const h = await item.getAsFileSystemHandle();
      if (h && h.kind === 'file') { await useHandle(h); return; }
    } catch (_) {}
  }
  const f = e.dataTransfer.files[0];
  if (f) onFileChosen(f, null);
});
$('#fileInput').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) onFileChosen(f, null);
  e.target.value = '';
});
for (const kind of ['labels', 'slips', 'cluster']) $('#sheet-' + kind).addEventListener('change', assignSheets);

$('#exportBtn').addEventListener('click', async () => {
  const type = book.bookType === 'biff8' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const name = safeFolder(book.name) || 'master.xlsx';
  try {
    await saveFile(new Blob([workbookBytes()], { type }), name);
    log(null, `Updated sheet saved to Downloads (as ${name}, or with a number added if that name exists).`);
  } catch (e) {
    log(null, `Could not save the updated sheet (${e.message}).`, 'error');
  }
});

$('#openFolderBtn').addEventListener('click', () => {
  const id = [jobs.merge, jobs.labels, jobs.slips, jobs.cluster].map((j) => j.lastDownloadId).find((x) => x !== null);
  if (id !== undefined) chrome.downloads.show(id);
  else chrome.downloads.showDefaultFolder();
});

for (const b of document.querySelectorAll('.segbtn')) {
  b.addEventListener('click', () => { rowsView = b.dataset.view; renderRows(); });
}
for (const job of workJobs()) {
  jobEl(job, '.skip').addEventListener('click', () => { job.skip = true; job.skipGen = (job.skipGen || 0) + 1; });
  jobEl(job, '.showtab').addEventListener('click', () => {
    if (job.tabId !== null) chrome.tabs.update(job.tabId, { active: true }).catch(() => {});
  });
}
$('#stopBtn').addEventListener('click', () => {
  for (const j of Object.values(jobs)) if (j.active) j.stop = true;
  stopRequested = true;
  log(null, 'Stopping…', 'warn');
});
$('#clearLog').addEventListener('click', () => { $('#log').textContent = ''; });
$('#clearStore').addEventListener('click', async () => {
  if (anyActive()) return;
  await idbClear();
  renderStorage();
  log(null, 'Cleared stored PDFs that were waiting to be merged.');
});
$('#mergeNow').addEventListener('click', async () => {
  if (anyActive()) return;
  const dir = await getMergeFolder(true); // asks once for the main folder, then remembers it
  if (!dir) log(jobs.merge, 'No folder chosen, so only files this browser downloaded can be used.', 'warn');
  jobs.merge.dateFolder = localDate();
  const n = allMergeRows().length;
  log(jobs.merge, `Merge now: ${mergeTargets().length} batch(es) (<BatchID>-L + -P) and ${clusterMergeTargets().length} cluster order(s) (<Order #>-L + its packing slip)${dir ? ` from "${dir.name}"` : ''}…`);
  await mergeAllReady(true);
  const rows = allMergeRows();
  const ok = rows.filter((r) => /^Merged/.test(r.merged || '')).length;
  log(jobs.merge, `Merge now finished: ${ok} of ${n} merged${n - ok ? `, ${n - ok} not merged (see the Merged column)` : ''}.`, ok ? 'ok' : 'warn');
  updateChrome();
});
// ---- Re-merge: merge chosen packs again (e.g. after adding missing label / packing slip files) ----
const remergeRows = (kind) => {
  const sh = kind === 'batch' ? jobs.labels.sheet : jobs.cluster.sheet;
  return sh ? sh.rows.filter((r) => !r.dup && !r.invalid) : [];
};
// Path of the merged PDF: Merged/<Batch Label>/<BatchID>.pdf or Merged/<Cluster Label>/<Order #>.pdf
const mergedPath = (kind, row) => (kind === 'batch'
  ? targetName({ ...jobs.merge, subFolder: '' }, row.id, 'pdf')
  : targetName({ ...jobs.merge, subFolder: settings.clusterFolder }, row.num || row.id, 'pdf'));
async function missingMerged(kind) {
  const out = [];
  for (const r of remergeRows(kind)) if ((await folderFileSize(mergedPath(kind, r))) <= 0) out.push(r);
  return out;
}

$('#remergeBtn').addEventListener('click', async () => {
  const form = $('#remergeForm');
  if (!form.hidden) { form.hidden = true; return; }
  readSettings();
  const dir = await getMergeFolder(true, 'readwrite');
  for (const [kind, box, text, name] of [['batch', '#remergeBatch', '#remergeBatchText', 'Batch packs'], ['cluster', '#remergeCluster', '#remergeClusterText', 'Cluster packs']]) {
    const n = remergeRows(kind).length;
    const miss = dir && n ? (await missingMerged(kind)).length : null;
    $(text).textContent = `${name} (${n} in sheet${miss === null ? '' : `, ${miss} merged PDF(s) missing`})`;
    $(box).disabled = !n;
    $(box).checked = n > 0 && (kind === 'batch' || !remergeRows('batch').length);
  }
  const missingRadio = document.querySelector('input[name="remergeWhich"][value="missing"]');
  missingRadio.disabled = !dir;
  if (!dir) document.querySelector('input[name="remergeWhich"][value="ids"]').checked = true;
  if (!remergeRows('batch').length && !remergeRows('cluster').length) { log(jobs.merge, 'Re-merge: load the master sheet first.', 'error'); return; }
  form.hidden = false;
  $('#remergeIds').focus();
});
$('#remergeCancel').addEventListener('click', () => { $('#remergeForm').hidden = true; });
$('#remergeIds').addEventListener('input', () => { document.querySelector('input[name="remergeWhich"][value="ids"]').checked = true; });
$('#remergeIds').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#remergeGo').click(); });

$('#remergeGo').addEventListener('click', async () => {
  if (anyActive()) return;
  readSettings();
  const kinds = [['batch', '#remergeBatch'], ['cluster', '#remergeCluster']].filter(([, b]) => $(b).checked && !$(b).disabled).map(([k]) => k);
  if (!kinds.length) { log(jobs.merge, 'Re-merge: tick Batch packs and/or Cluster packs.', 'warn'); return; }
  const which = (document.querySelector('input[name="remergeWhich"]:checked') || {}).value || 'ids';
  const dir = await getMergeFolder(true, 'readwrite');
  if (!dir) log(jobs.merge, 'Re-merge: no folder chosen, so only files this browser downloaded can be used.', 'warn');
  const plan = { batch: [], cluster: [] };
  if (which === 'missing') {
    if (!dir) { log(jobs.merge, 'Re-merge: folder access is needed to see which merged PDFs are missing.', 'error'); return; }
    for (const k of kinds) plan[k] = await missingMerged(k);
  } else {
    const typed = [...new Set($('#remergeIds').value.match(/[A-Za-z0-9#_-]+/g) || [])];
    if (!typed.length) { log(jobs.merge, 'Re-merge: type the Batch IDs (or cluster Order IDs / Numbers) to merge.', 'warn'); $('#remergeIds').focus(); return; }
    const found = new Set();
    for (const k of kinds) {
      plan[k] = remergeRows(k).filter((r) => typed.includes(r.id) || (k === 'cluster' && r.num && typed.includes(String(r.num))));
      for (const r of plan[k]) { found.add(r.id); if (r.num) found.add(String(r.num)); }
    }
    const unknown = typed.filter((t) => !found.has(t));
    if (unknown.length) log(jobs.merge, `Re-merge: not in the ${kinds.map((k) => (k === 'batch' ? 'batch sheet' : 'Cluster tab')).join(' or ')}, skipped: ${unknown.join(', ')}`, 'warn');
  }
  const total = plan.batch.length + plan.cluster.length;
  if (!total) { log(jobs.merge, which === 'missing' ? 'Re-merge: every merged PDF is already in the folder.' : 'Re-merge: nothing to merge.', 'warn'); return; }
  $('#remergeForm').hidden = true;

  combineRunning = true; // locks the other buttons while merging
  updateChrome();
  try {
    buildLinks();
    // With folder access, drop the copies kept during the run so the files now in the folder are used
    // (e.g. a packing slip you just added or replaced).
    if (dir) {
      const keys = [];
      for (const r of plan.batch) { keys.push('L:' + r.id, 'P:' + r.id); for (const o of linked.get(r.id) || []) keys.push('P:' + o.id); }
      for (const r of plan.cluster) { const s = slipRowFor(r); keys.push('CL:' + r.id, 'P:' + (s ? s.id : r.id)); }
      for (const k of keys) await idbDel(k).catch(() => {});
    }
    log(jobs.merge, `Re-merge: ${plan.batch.length} batch pack(s)${plan.cluster.length ? ` + ${plan.cluster.length} cluster pack(s)` : ''}…`);
    for (const r of plan.batch) scheduleMerge(r.id, true, true);
    for (const r of plan.cluster) scheduleClusterMerge(r.id, true, true);
    await mergeChain;
    const all = [...plan.batch, ...plan.cluster];
    const ok = all.filter((r) => /^Merged/.test(r.merged || '')).length;
    const bad = all.filter((r) => !/^Merged/.test(r.merged || '')).map((r) => r.num || r.id);
    log(jobs.merge, `Re-merge finished: ${ok} of ${total} merged${bad.length ? `; not merged: ${bad.slice(0, 20).join(', ')}${bad.length > 20 ? ', …' : ''} (see the Merged column for what is missing)` : ''}.`, ok === total ? 'ok' : 'warn');
  } finally {
    combineRunning = false;
    renderAll();
    updateChrome();
    renderStorage();
  }
});

// Any unexpected error in Merge all is shown in the log instead of failing silently.
const combineSafely = (fn, what) => () => fn().catch((e) => {
  combineRunning = false;
  updateChrome();
  for (const b of ['#combineGo', '#combineCancel']) $(b).disabled = false;
  log(jobs.cluster, `Merge all ${what}: ${e && e.message ? e.message : e}`, 'error');
  $('#combineInfo').textContent = `Error: ${e && e.message ? e.message : e}`;
});
$('#clusterMergeAll').addEventListener('click', combineSafely(openCombine, 'could not start'));
$('#combineGo').addEventListener('click', combineSafely(runCombine, 'failed'));
$('#combinePick').addEventListener('click', combineSafely(pickClusterFolder, 'could not open the folder'));
$('#combineCancel').addEventListener('click', () => { $('#combineForm').hidden = true; combinePlan = null; });
$('#combineName').addEventListener('input', () => { if (combinePlan) { combinePlan.replace = ''; $('#combineGo').textContent = 'Combine'; } });
$('#combineName').addEventListener('keydown', (e) => { if (e.key === 'Enter') combineSafely(runCombine, 'failed')(); });
$('#verifyNow').addEventListener('click', async () => {
  if (anyActive()) return;
  const dir = await getMergeFolder(true);
  if (!dir) { log(jobs.merge, 'Choose the main folder first, so the merged PDFs can be read.', 'warn'); return; }
  log(jobs.merge, `Verify: checking label item page vs packing slip in each merged PDF in ${safeFolder(settings.mergeFolder)}/${safeFolder(settings.labelsFolder)}…`);
  await verifyAllInFolder();
});
$('#mergeFolderBtn').addEventListener('click', async () => {
  if (anyActive()) return;
  mergeDir = null;
  await handleStore('readwrite', (s) => s.delete('mergeDir')).catch(() => {});
  await getMergeFolder(true);
  renderMerge();
});

// ---- settings ----
const fields = ['runLabels', 'runSlips', 'runCluster', 'runMerge', 'rootFolder', 'labelsFolder', 'slipsFolder', 'clusterFolder', 'mergeFolder', 'slipNaming', 'clusterNaming', 'mergeOrder', 'directBatch', 'batchUrl', 'listUrl', 'orderBaseUrl', 'runMode', 'orderTabs', 'batchTabs', 'stallSec', 'runVerify', 'deleteOld', 'closeTabs', 'maxLoadMin', 'maxStartMin'];
async function loadSettings() {
  const saved = await chrome.storage.local.get('settings');
  settings = { ...DEFAULTS, ...(saved.settings || {}) };
  for (const f of fields) {
    const e = $('#' + f);
    if (e.type === 'checkbox') e.checked = !!settings[f];
    else e.value = settings[f];
  }
}
function readSettings() {
  for (const f of fields) {
    const e = $('#' + f);
    settings[f] = e.type === 'checkbox' ? e.checked : e.type === 'number' ? Math.max(0, Number(e.value) || 0) : e.value.trim();
  }
  if (!settings.listUrl) settings.listUrl = DEFAULTS.listUrl;
  if (!settings.batchUrl || !settings.batchUrl.includes('{id}')) settings.batchUrl = DEFAULTS.batchUrl;
  if (!settings.orderBaseUrl) settings.orderBaseUrl = DEFAULTS.orderBaseUrl;
  if (!/\/$/.test(settings.orderBaseUrl)) settings.orderBaseUrl += '/';
  for (const f of ['rootFolder', 'labelsFolder', 'slipsFolder', 'clusterFolder', 'mergeFolder']) if (!safeFolder(settings[f])) settings[f] = DEFAULTS[f];
  chrome.storage.local.set({ settings });
  renderAll();
  updateChrome();
}
for (const f of fields) $('#' + f).addEventListener('change', readSettings);
for (const f of ['rootFolder', 'labelsFolder', 'slipsFolder', 'clusterFolder', 'mergeFolder']) $('#' + f).addEventListener('input', readSettings);

// ---- XPath editor ----
function buildXpEditor() {
  const box = $('#xpFields');
  box.textContent = '';
  const cur = xp();
  for (const f of XP_FIELDS) {
    if (f.group) { box.appendChild(el('div', 'xpgroup', f.group)); continue; }
    const label = el('label', 'field', f.label);
    const ta = el('textarea');
    ta.id = 'xp-' + f.key;
    ta.spellcheck = false;
    const lines = f.css ? busySelectors() : cur[f.key];
    ta.value = lines.join('\n');
    ta.rows = Math.min(Math.max(lines.length, 1), f.css ? 6 : 4);
    label.appendChild(ta);
    const res = el('div', 'xptest');
    res.id = 'xpt-' + f.key;
    label.appendChild(res);
    box.appendChild(label);
  }
}

function readXpEditor() {
  const out = { xp: {}, busy: null, errors: [] };
  for (const f of XP_FIELDS) {
    if (f.group) continue;
    const ta = $('#xp-' + f.key);
    const lines = ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
    let bad = lines.length === 0 ? 'empty' : '';
    for (const line of lines) {
      try {
        if (f.css) document.querySelector(line);
        else document.evaluate(line, document, null, XPathResult.ANY_TYPE, null);
      } catch (_) { bad = line; break; }
    }
    ta.classList.toggle('bad', !!bad);
    if (bad) { out.errors.push(`${f.label}: ${bad === 'empty' ? 'needs at least one line' : 'invalid → ' + bad}`); continue; }
    if (f.css) out.busy = lines; else out.xp[f.key] = lines;
  }
  return out;
}

$('#xpSave').addEventListener('click', () => {
  const r = readXpEditor();
  if (r.errors.length) { $('#xpMsg').textContent = 'Not saved. ' + r.errors.join(' | '); return; }
  settings.xp = r.xp;
  settings.busy = r.busy;
  chrome.storage.local.set({ settings });
  $('#xpMsg').textContent = anyActive() ? 'Saved. Running jobs use the new XPaths from their next check.' : 'Saved.';
  log(null, 'XPaths updated.');
});

$('#xpTest').addEventListener('click', async () => {
  const r = readXpEditor();
  if (r.errors.length) { $('#xpMsg').textContent = 'Fix these first: ' + r.errors.join(' | '); return; }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https:\/\/([^/]+\.)?shiphero\.com\//i.test(tab.url || '')) {
    $('#xpMsg').textContent = 'Open a ShipHero batch page or order page in this window first.';
    return;
  }
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: 'MAIN', func: pageXpTest, args: [r.xp, [...RELATIVE_XP], r.busy || DEFAULT_BUSY],
    });
    const { out, url } = res.result;
    for (const [k, counts] of Object.entries(out)) {
      const box = $('#xpt-' + k);
      if (!box) continue;
      box.textContent = '';
      counts.forEach((n, i) => {
        if (i) box.appendChild(document.createTextNode(' · '));
        const s = el('span', n > 0 ? (k === 'busy' ? 'miss' : 'hit') : n === 0 ? (k === 'busy' ? 'hit' : 'miss') : 'miss',
          n === null ? `${i + 1}: no shipment here` : n < 0 ? `${i + 1}: invalid` : `${i + 1}: ${n}`);
        box.appendChild(s);
      });
    }
    $('#xpMsg').textContent = `Tested on ${url.slice(0, 80)}. Numbers are matches per line. For loading indicators, 0 is good once the page has loaded.`;
  } catch (e) {
    $('#xpMsg').textContent = `Could not test this tab: ${e.message}`;
  }
});

$('#xpReset').addEventListener('click', () => {
  settings.xp = null;
  settings.busy = null;
  chrome.storage.local.set({ settings });
  buildXpEditor();
  $('#xpMsg').textContent = 'Reset to the default XPaths.';
});

// ===================== Running =====================
let stopRequested = false;

// "Start fresh": wipe Status / Error (and Merged) from the previous run in the sheets about to run,
// and drop leftover merge copies, so every row is processed again from a clean sheet.
async function clearPreviousResults(toRun) {
  let cleared = 0;
  for (const job of toRun) {
    for (const row of job.sheet.rows) {
      if (row.status || row.error || row.merged) cleared++;
      row.prevStatus = row.status || ''; row.prevError = row.error || ''; // failed on the network last time: may need "Reprint labels"
      for (const col of Object.keys(job.sheet.cols)) writeCol(job.sheet, row, col, '');
      row.status = ''; row.error = ''; row.merged = ''; row.verified = '';
    }
  }
  await idbClear().catch(() => {});
  renderStorage();
  renderAll();
  await saveWorkbook();
  log(null, cleared ? `Cleared old results from ${cleared} row(s) (fresh run).` : 'Fresh run: no old results to clear.');
}

// ---- batch tabs ----
// Batch labels run in 1-3 tabs at the same time ("Batch tabs at the same time" in Setup). Each tab takes the
// next Batch ID from one shared queue and has its own download slot, so labels never get mixed up: a tab
// only takes the PDF link captured in its own page, and a download ShipHero starts itself is matched to
// the tab whose Batch ID is in its link (e.g. .../bulk-ship-batch/<date>/<BatchID>/x.pdf).
const batchWorkers = []; // tabs working through the batch queue right now

function makeBatchWorker(n) {
  const wk = Object.create(jobs.labels); // kind, title, tag, sheet, folder names come from the batch job
  Object.assign(wk, {
    n, parent: jobs.labels, tabId: null, note: '', errorPage: false, currentId: '', taskGen: 0, tm: null, lastDownloadId: null,
    phase: { label: '', since: 0, detail: '' },
    dl: { armed: false, base: '', kind: '', claimedId: null, own: new Set(), urls: new Set(), newTabs: new Set() },
  });
  Object.defineProperty(wk, 'stop', { get: () => jobs.labels.stop });
  // "Skip" skips the batches being worked on at that moment (in every tab).
  Object.defineProperty(wk, 'skip', { get: () => (jobs.labels.skipGen || 0) > wk.taskGen });
  return wk;
}

async function runJob(job, windowId, makeActive) { // batch labels
  Object.assign(job, {
    tabId: null, extraTabs: [], active: true, stop: false, skip: false, skipGen: 0, state: 'Running',
    idx: -1, processed: 0, startedAt: Date.now(), endedAt: 0,
    listPath: new URL(settings.listUrl).pathname.replace(/\/+$/, ''),
  });
  // Rows to process, in sheet order. Duplicates / invalid IDs are recorded straight away.
  const queue = [];
  for (const row of job.sheet.rows) {
    if (reprintRun && !reprintRun.has(row.id)) continue; // Reprint: only the chosen batches, other rows untouched
    if (!reprintRun && resumeMode() && job.skipRe.test(row.status)) continue;
    if (row.dup) { await recordResult(job, row, 'Duplicate', 'Same ID appears earlier in the sheet'); continue; }
    if (row.invalid) { await recordResult(job, row, 'Failed', 'Invalid ID'); continue; }
    queue.push(row);
  }
  // Several tabs only with folder access: then every tab fetches its own label link itself, which can't
  // collide. Without it, labels go through Chrome downloads, so one tab is used.
  let n = Math.max(1, Math.min(Number(settings.batchTabs) || 1, 3, queue.length || 1));
  if (n > 1 && !(await getMergeFolder(false, 'readwrite'))) {
    log(job, `Batch tabs: ${n} were chosen, but there is no folder access, so 1 tab is used (Chrome downloads can't be told apart safely). Allow folder access at Start to use ${n} tabs.`, 'warn');
    n = 1;
  }
  log(job, `Started: ${queue.length} batch(es) in ${n} tab(s).`);
  renderAll();

  let next = 0, fatal = false, ended = 'Finished';
  batchWorkers.length = 0;
  for (let i = 0; i < n; i++) batchWorkers.push(makeBatchWorker(i + 1));
  const work = async (wk, i) => {
    if (i) await sleep(i * 1500); // stagger the tabs a little
    if (job.stop || fatal) return;
    const tab = await chrome.tabs.create({ windowId, url: settings.listUrl, active: makeActive && i === 0 });
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    wk.tabId = tab.id;
    if (job.tabId === null) job.tabId = tab.id;
    job.extraTabs.push(tab.id);
    while (!job.stop && !fatal) {
      const row = queue[next++];
      if (!row) break;
      wk.taskGen = job.skipGen || 0;
      wk.currentId = row.id;
      row.busy = true;
      renderAll();
      const t0 = Date.now();
      const where = n > 1 ? `, tab ${wk.n}` : '';
      try {
        let res;
        try {
          res = await processBatchWithRetry(wk, row);
        } catch (e) {
          if (!(e instanceof StallFail) || row.stallRetried || job.stop) throw e;
          // Stuck: try it once more at the end of the queue, so the other batches don't wait on it.
          row.stallRetried = true;
          row.stallPrinted = !!e.printed;
          queue.push(row);
          log(job, `${rowLabel(job, row)}: ${e.message} Moved to the end of the queue to try once more${e.printed ? ' (with Reprint labels, Print was already clicked)' : ''}${where ? ` (${where.slice(2)})` : ''}.`, 'warn');
          await ensureTabAlive(wk).catch(() => {});
          continue;
        }
        job.processed++;
        row.busy = false;
        await recordResult(job, row, res.status);
        log(job, `${rowLabel(job, row)} → ${res.status} (${fmtDur(Date.now() - t0)}${where}${res.timing ? `: ${res.timing}` : ''})`, res.status === 'Downloaded' ? 'ok' : '');
        scheduleMerge(row.id);
      } catch (e) {
        row.busy = false;
        if (e instanceof Halt && e.kind === 'stop') break;
        if (e instanceof Fatal) { log(job, e.message, 'error'); fatal = true; break; }
        job.processed++;
        const msg = e instanceof Halt ? 'Skipped manually' : e instanceof StallFail ? `Stuck twice: ${e.message}` : e.message;
        log(job, `${rowLabel(job, row)} → Failed: ${msg}${where ? ` (${where.slice(2)})` : ''}`, 'error');
        await recordResult(job, row, 'Failed', msg);
      } finally {
        row.busy = false;
        wk.currentId = '';
        renderAll();
      }
    }
  };
  try {
    await Promise.all(batchWorkers.map((wk, i) => work(wk, i).catch((e) => {
      fatal = true;
      log(job, `Batch tab ${wk.n} stopped: ${e.message}`, 'error');
    })));
    if (job.stop || fatal) ended = 'Stopped';
  } finally {
    // Any label PDF tab still open for this run's batches (e.g. opened very late) is closed too.
    const left = await closeLabelPdfTabs(job, job.sheet.rows.map((r) => r.id)).catch(() => 0);
    if (left) log(job, `Closed ${left} leftover label PDF tab(s).`);
    for (const wk of batchWorkers) for (const id of wk.dl.newTabs) job.extraTabs.push(id);
    batchWorkers.length = 0;
    Object.assign(job, { active: false, idx: -1, endedAt: Date.now(), state: ended });
    log(job, `${ended} after ${fmtDur(job.endedAt - job.startedAt)}.`, ended === 'Finished' ? 'ok' : 'warn');
    renderAll();
    updateChrome();
  }
}

// After a run that finished completely, close the tabs this run opened (the batches tab,
// the orders tab, and any label tabs). Tabs are kept open after a stop or an error so
// you can see where it ended.
async function closeRunTabs(ran) {
  if (!settings.closeTabs) return;
  if (stopRequested || ran.some((j) => j.state !== 'Finished')) {
    log(null, 'Tabs were left open because the run did not finish completely.', 'warn');
    return;
  }
  let closed = 0;
  const ids = new Set();
  for (const j of ran) for (const id of [j.tabId, ...(j.extraTabs || []), ...j.dl.newTabs]) if (id !== null && id !== undefined) ids.add(id);
  for (const id of ids) {
    try { await chrome.tabs.remove(id); closed++; } catch (_) { /* already closed */ }
  }
  for (const j of ran) { j.dl.newTabs.clear(); j.tabId = null; j.extraTabs = []; }
  if (closed) log(null, `Closed ${closed} tab(s) opened during the run.`);
  renderAll();
}

function plannedJobs() {
  return workJobs().filter((j) => settings[j.runKey] && j.sheet && j.sheet.rows.length && !(j.kind === 'slips' && j.sheet.idsAreBatches));
}

const BATCH_IDS_IN_ORDER_COL = "The orders sheet has Batch IDs in the Order Id column (A). Put the real Order IDs in column A and each order's Batch ID in column B (Order Number) or C.";

// Why merging can't happen with the loaded sheets ('' when it can).
function mergeBlockReason() {
  const L = jobs.labels.sheet, S = jobs.slips.sheet;
  if (!settings.runMerge) return 'Merging is turned off in Setup.';
  if ((!L || !L.rows.length) && !clusterMergeTargets().length) return 'No Batch IDs or cluster orders loaded.';
  return '';
}

// Saves a copy of the master sheet (as it was loaded) into Backups/ before a run changes it.
async function saveSheetBackup() {
  if (book.handle && book.original) {
    const stamp = new Date();
    const base = book.name.replace(/\.[^.]+$/, '');
    const xls = book.bookType === 'biff8';
    const blob = new Blob([book.original], { type: xls ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const fname = `${[settings.rootFolder, 'Backups'].map(safeFolder).filter(Boolean).join('/')}/${safeFilename(base)}_${localDate(stamp)}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}.${xls ? 'xls' : 'xlsx'}`;
    try {
      await saveFile(blob, fname);
      log(null, `Backup of the master sheet saved: Downloads/${fname}`);
    } catch (e) {
      log(null, `Could not save a backup of the master sheet (${e.message}).`, 'warn');
    }
  }
}

// Safety: show exactly what will happen before anything is opened or downloaded.
$('#startBtn').addEventListener('click', async () => {
  readSettings();
  pendingDelete = null;
  let deleteNote = '';
  // Files are written straight into the main folder; Chrome asks once for edit access.
  const dir = await getMergeFolder(true, 'readwrite');
  // The chosen folder must be the main folder (or Downloads), not one of its subfolders.
  const subNames = [settings.labelsFolder, settings.slipsFolder, settings.clusterFolder, settings.mergeFolder, 'Backups', 'Cluster'].map((n) => safeFolder(n).toLowerCase());
  const wrongFolder = dir && (subNames.includes(dir.name.toLowerCase()) || /^\d{4}-\d{2}-\d{2}$/.test(dir.name));
  if (wrongFolder) {
    log(null, `The chosen folder is "${dir.name}", a subfolder. Click "Folder…" on the Merged packs card and choose "${safeFolder(settings.rootFolder)}" instead.`, 'error');
    return;
  }
  const saveNote = dir
    ? `Files are saved straight into "${dir.name}" (Batch Label, Packing Slip, Cluster Label, Merged), so no other extension can rename them.`
    : 'No folder access: files go through Chrome downloads, where another download extension (e.g. "Shiphero 4 in 1 Bot") can rename them. Turn it off while running, or press Start again and allow folder access.';
  if (!resumeMode() && settings.deleteOld) {
    if (dir) {
      pendingDelete = await listOldPdfs(dir).catch(() => []);
      const by = {};
      for (const f of pendingDelete) by[f.what] = (by[f.what] || 0) + 1;
      deleteNote = pendingDelete.length
        ? `Old PDFs: ${pendingDelete.length} will be permanently deleted from "${dir.name}" before starting (${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ')}).`
        : `Old PDFs: none found in "${dir.name}", nothing to delete.`;
    } else {
      deleteNote = 'Old PDFs: NOT deleted (no edit access to the main folder was given). New files still replace old ones with the same name.';
    }
  }
  try { new URL(settings.listUrl); new URL(settings.orderBaseUrl); } catch (_) {
    log(null, 'One of the URLs in Settings is not valid.', 'error');
    return;
  }
  const toRun = plannedJobs();
  if (!toRun.length) { log(null, 'Nothing to run: load the master sheet and turn on labels and/or packing slips.', 'error'); return; }
  const list = $('#confirmList');
  list.textContent = '';
  for (const j of toRun) {
    const todo = j.sheet.rows.filter((r) => !(resumeMode() && j.skipRe.test(r.status))).length;
    const skipped = j.sheet.rows.length - todo;
    list.appendChild(el('li', '', `${j.title} (sheet "${j.sheet.name}"): ${todo} to process${skipped ? `, ${skipped} already done (skipped)` : ''} → Downloads/${targetName(j, 'x', 'pdf').replace(/\/[^/]+$/, '/')}`));
  }
  if (settings.runSlips && jobs.slips.sheet && jobs.slips.sheet.idsAreBatches) {
    list.appendChild(el('li', '', `Packing slips: NOT run. ${BATCH_IDS_IN_ORDER_COL}`));
  }
  if (settings.runMerge) {
    if (clusterMergeTargets().length) {
      list.appendChild(el('li', '', `Cluster packs: ${clusterMergeTargets().length} order(s), each <Order #>-L.pdf + its packing slip → Downloads/${targetName({ ...jobs.merge, subFolder: settings.clusterFolder }, 'x', 'pdf').replace(/\/[^/]+$/, '/')}`));
    }
    list.appendChild(el('li', '', mergeTargets().length
      ? `Merged packs: ${mergeTargets().length} batch(es), each <BatchID>-L.pdf + its packing slip(s) → Downloads/${targetName({ ...jobs.merge, subFolder: '' }, '<id>', 'pdf').replace(/\/[^/]+$/, '/')}`
      : `Merged packs: none. ${mergeBlockReason()}`));
  }
  list.appendChild(el('li', '', book.handle
    ? `Statuses are written into "${book.name}". A backup copy is saved first to Downloads/${safeFolder(settings.rootFolder)}/Backups/.`
    : 'The sheet is read-only here; use "Download updated Excel" when finished.'));
  if (!resumeMode()) list.appendChild(el('li', '', 'Fresh run: old Status / Error / Merged results in these sheets are cleared first (after the backup), and every row is processed again.'));
  list.appendChild(el('li', dir ? '' : 'danger-note', saveNote));
  if (deleteNote) list.appendChild(el('li', pendingDelete && pendingDelete.length ? 'danger-note' : '', deleteNote));
  const orderPlanned = toRun.filter(isOrderJob);
  const batchTabs = Math.max(1, Math.min(Number(settings.batchTabs) || 1, 3));
  if (toRun.some((j) => j.kind === 'labels')) list.appendChild(el('li', '', `Batch labels: ${batchTabs} batch tab(s) at a time${batchTabs > 1 ? ' (1 if folder access is not allowed)' : ''}. A batch stuck for ${Number(settings.stallSec) ? fmtDur(Number(settings.stallSec) * 1000) : 'ever (limit off)'} is tried once more at the end.`));
  const tabCount = (toRun.some((j) => j.kind === 'labels') ? batchTabs : 0) + (orderPlanned.length ? Math.max(1, Math.min(Number(settings.orderTabs) || 2, 4)) : 0);
  if (orderPlanned.length) list.appendChild(el('li', '', `Orders: each order page is opened once for its packing slip and cluster label, ${Math.max(1, Math.min(Number(settings.orderTabs) || 2, 4))} order tab(s) at a time.`));
  list.appendChild(el('li', '', `${tabCount} tab(s) open in this window. Stay logged in to ShipHero and keep this panel open.`));
  $('#confirm').hidden = false;
  $('#confirmGo').focus();
});
$('#confirmCancel').addEventListener('click', () => { $('#confirm').hidden = true; pendingDelete = null; });

$('#confirmGo').addEventListener('click', async () => {
  $('#confirm').hidden = true;
  const toRun = plannedJobs();
  if (!toRun.length || anyActive()) return;
  stopRequested = false;
  const win = await chrome.windows.getCurrent();
  jobs.merge.dateFolder = localDate();
  for (const j of toRun) j.active = true; // lock the UI right away
  updateChrome();

  await saveSheetBackup();

  if (!resumeMode()) await clearPreviousResults(toRun);
  if (!resumeMode() && settings.deleteOld && pendingDelete && pendingDelete.length) await deleteOldPdfs(pendingDelete);
  pendingDelete = null;

  try { chrome.power && chrome.power.requestKeepAwake('system'); } catch (_) {}
  log(null, `Starting ${toRun.map((j) => j.title.toLowerCase()).join(', ')} side by side.`);

  try {
    const labelJobs = toRun.filter((j) => j.kind === 'labels');
    const orderJobs = toRun.filter(isOrderJob);
    await Promise.all([
      ...labelJobs.map((j) => runJob(j, win.id, true).catch((e) => {
        Object.assign(j, { active: false, state: 'Stopped', endedAt: Date.now() });
        log(j, `Could not run: ${e.message}`, 'error');
      })),
      orderJobs.length ? runOrderJobs(orderJobs, win.id, !labelJobs.length).catch((e) => {
        for (const j of orderJobs) Object.assign(j, { active: false, state: 'Stopped', endedAt: Date.now() });
        log(null, `Orders could not run: ${e.message}`, 'error');
      }) : null,
    ]);
    await mergeChain;
    if (settings.runMerge && allMergeRows().length && !stopRequested) {
      log(jobs.merge, 'Final merge pass…');
      await mergeAllReady();
    }
    await closeRunTabs(toRun);
  } finally {
    try { chrome.power && chrome.power.releaseKeepAwake(); } catch (_) {}
    await saveChain;
    log(null, stopRequested ? 'Stopped.' : 'All done.', stopRequested ? 'warn' : 'ok');
    if (book.unsaved) log(null, 'Some status updates are not saved to the file yet — use "Download updated Excel".', 'warn');
    renderAll();
    updateChrome();
    renderStorage();
  }
});

// ===================== Reprint batch labels =====================
// Downloads labels again for batches that were already printed (status Shipped, button "Re-print labels"),
// e.g. after label files were deleted by mistake. Only the chosen batches are opened; nothing is deleted
// and the other rows keep their results.
let reprintRun = null; // Set of Batch IDs while a reprint is running

async function missingLabelIds(rows) {
  const out = [];
  for (const r of rows) if ((await folderFileSize(targetName(jobs.labels, `${r.id}-L`, 'pdf'))) <= 0) out.push(r.id);
  return out;
}
const reprintRows = () => (jobs.labels.sheet ? jobs.labels.sheet.rows.filter((r) => !r.dup && !r.invalid) : []);

$('#reprintBtn').addEventListener('click', async () => {
  const form = $('#reprintForm');
  if (!form.hidden) { form.hidden = true; return; }
  readSettings();
  const rows = reprintRows();
  if (!rows.length) { log(jobs.labels, 'Reprint: load the master sheet with Batch IDs first.', 'error'); return; }
  const dir = await getMergeFolder(true, 'readwrite');
  const missing = dir ? await missingLabelIds(rows) : null;
  $('#reprintMissingText').textContent = missing
    ? `Batches whose label file is missing from "${settings.labelsFolder}" (${missing.length} of ${rows.length})`
    : 'Batches whose label file is missing (needs folder access)';
  $('#reprintAllText').textContent = `All batches in the sheet (${rows.length})`;
  const radios = [...document.querySelectorAll('input[name="reprintWhich"]')];
  radios[0].disabled = !missing;
  if (!missing && radios[0].checked) radios[1].checked = true;
  form.hidden = false;
});
$('#reprintCancel').addEventListener('click', () => { $('#reprintForm').hidden = true; });
$('#reprintIds').addEventListener('input', () => { document.querySelector('input[name="reprintWhich"][value="ids"]').checked = true; });

$('#reprintGo').addEventListener('click', async () => {
  if (anyActive()) return;
  readSettings();
  const rows = reprintRows();
  const which = (document.querySelector('input[name="reprintWhich"]:checked') || {}).value || 'missing';
  let ids;
  if (which === 'all') ids = rows.map((r) => r.id);
  else if (which === 'ids') {
    const typed = [...new Set(($('#reprintIds').value.match(/[A-Za-z0-9_-]+/g) || []))];
    const known = new Set(rows.map((r) => r.id));
    const notInSheet = typed.filter((id) => !known.has(id));
    if (notInSheet.length) log(jobs.labels, `Reprint: not in the batch sheet, skipped: ${notInSheet.join(', ')}`, 'warn');
    ids = typed.filter((id) => known.has(id));
  } else {
    if (!(await getMergeFolder(true, 'readwrite'))) { log(jobs.labels, 'Reprint: folder access is needed to see which label files are missing.', 'error'); return; }
    ids = await missingLabelIds(rows);
  }
  if (!ids.length) { log(jobs.labels, which === 'missing' ? 'Reprint: every batch already has its label file, nothing to reprint.' : 'Reprint: no Batch IDs chosen.', 'warn'); return; }
  $('#reprintForm').hidden = true;

  stopRequested = false;
  reprintRun = new Set(ids);
  const job = jobs.labels;
  job.active = true; // lock the UI right away
  updateChrome();
  log(job, `Reprint: ${ids.length} batch(es): ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ', …' : ''}`);
  try { chrome.power && chrome.power.requestKeepAwake('system'); } catch (_) {}
  try {
    const win = await chrome.windows.getCurrent();
    await runJob(job, win.id, true).catch((e) => {
      Object.assign(job, { active: false, state: 'Stopped', endedAt: Date.now() });
      log(job, `Reprint could not run: ${e.message}`, 'error');
    });
    await mergeChain;
    await closeRunTabs([job]);
  } finally {
    reprintRun = null;
    try { chrome.power && chrome.power.releaseKeepAwake(); } catch (_) {}
    await saveChain;
    const ok = ids.filter((id) => (job.sheet.rows.find((r) => r.id === id) || {}).status === 'Downloaded').length;
    log(job, `Reprint finished: ${ok} of ${ids.length} label(s) saved.`, ok === ids.length ? 'ok' : 'warn');
    renderAll();
    updateChrome();
    renderStorage();
  }
});

// ===================== Re-download packing slips / cluster labels =====================
// Their links stay on the order page, so getting a missing file again only means opening the order and
// downloading the link once more. Only the chosen rows run; nothing is deleted, other rows keep their results.
let redownloadRun = null; // { slips: Set(Order ID), cluster: Set(Order ID) } while running

const redlRows = (kind) => {
  const sh = jobs[kind].sheet;
  if (!sh || (kind === 'slips' && sh.idsAreBatches)) return []; // Batch IDs in the Order ID column: can't open orders
  return sh.rows.filter((r) => !r.dup && !r.invalid);
};
async function missingOrderIds(kind) {
  const out = [];
  for (const r of redlRows(kind)) if ((await folderFileSize(targetName(jobs[kind], orderDocBase(kind, r), 'pdf'))) <= 0) out.push(r.id);
  return out;
}

async function openRedownload(kind) {
  const form = $('#redlForm');
  readSettings();
  const counts = {};
  const dir = await getMergeFolder(true, 'readwrite');
  for (const k of ['slips', 'cluster']) {
    const n = redlRows(k).length;
    const miss = dir && n ? (await missingOrderIds(k)).length : null;
    counts[k] = n;
    $(k === 'slips' ? '#redlSlipsText' : '#redlClusterText').textContent =
      `${k === 'slips' ? 'Packing slips' : 'Cluster labels'} (${n} in sheet${miss === null ? '' : `, ${miss} missing`})`;
    $(k === 'slips' ? '#redlSlips' : '#redlCluster').disabled = !n;
  }
  $('#redlSlips').checked = kind === 'slips' && counts.slips > 0;
  $('#redlCluster').checked = kind === 'cluster' && counts.cluster > 0;
  const missingRadio = document.querySelector('input[name="redlWhich"][value="missing"]');
  missingRadio.disabled = !dir;
  if (!dir && missingRadio.checked) document.querySelector('input[name="redlWhich"][value="all"]').checked = true;
  if (!counts.slips && !counts.cluster) { log(null, 'Re-download: load the master sheet with the Packing Slip / Cluster tabs first.', 'error'); return; }
  form.hidden = false;
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('#redlSlipsBtn').addEventListener('click', () => ($('#redlForm').hidden ? openRedownload('slips') : ($('#redlForm').hidden = true)));
$('#redlClusterBtn').addEventListener('click', () => openRedownload('cluster'));
$('#redlCancel').addEventListener('click', () => { $('#redlForm').hidden = true; });
$('#redlIds').addEventListener('input', () => { document.querySelector('input[name="redlWhich"][value="ids"]').checked = true; });

// "By Order ID" on the Cluster labels card: paste orders (Order ID, optional Order Number per line) and download
// their cluster labels. Orders not yet in the Cluster tab are added to it (so their status is written back),
// then the normal Re-download run takes only those orders.
function parseClusterInput(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split(/[\r\n]+/)) {
    const tok = line.split(/[\s,;|]+/).map((t) => t.trim()).filter(Boolean);
    if (!tok.length) continue;
    const num = (tok[1] || '').replace(/^#+/, '');
    if (!/^[A-Za-z0-9_-]+$/.test(tok[0]) || (num && !/^[A-Za-z0-9_-]+$/.test(num)) || tok.length > 2) { out.skipped = (out.skipped || 0) + 1; continue; }
    if (seen.has(tok[0])) continue;
    seen.add(tok[0]);
    out.push({ id: tok[0], num });
  }
  return out;
}

function ensureClusterSheet() {
  if (!book.wb) {
    // No master file loaded: start a new in-memory workbook so By Order ID still works.
    // Statuses are kept in it; use "Download updated Excel" to save them.
    Object.assign(book, { wb: XLSX.utils.book_new(), name: `Cluster ${localDate()}.xlsx`, bookType: 'xlsx', handle: null, original: null, unsaved: true });
    jobs.cluster.sheet = null;
    log(jobs.cluster, 'No master file loaded: started a new workbook. Use "Download updated Excel" to keep the statuses.');
  }
  if (jobs.cluster.sheet && jobs.cluster.sheet.ws) return jobs.cluster.sheet;
  let name = 'Cluster';
  for (let i = 2; book.wb.Sheets[name]; i++) name = `Cluster ${i}`;
  XLSX.utils.book_append_sheet(book.wb, XLSX.utils.aoa_to_sheet([['Order Id', 'Order Number', 'Status', '', 'Merged', 'Error']]), name);
  const sel = $('#sheet-cluster');
  sel.appendChild(new Option(name, name));
  sel.value = name;
  assignSheets();
  log(jobs.cluster, `Added a "${name}" tab to the workbook for these orders.`);
  return jobs.cluster.sheet;
}

function addClusterOrders(orders) {
  const sh = ensureClusterSheet();
  if (!sh) return null;
  const range = XLSX.utils.decode_range(sh.ws['!ref']);
  const c0 = range.s.c;
  let r = range.e.r;
  let added = 0;
  for (const o of orders) {
    const row = sh.rows.find((x) => x.id === o.id && !x.dup);
    if (row) {
      if (o.num && !row.num) { row.num = o.num; setCell(sh, row.r, c0 + 1, o.num); }
      continue;
    }
    r += 1;
    setCell(sh, r, c0, o.id);
    if (o.num) setCell(sh, r, c0 + 1, o.num);
    sh.rows.push({ r, id: o.id, num: o.num, batch: '', status: '', error: '', merged: '', verified: '', dup: false, invalid: false });
    added++;
  }
  return added;
}

$('#clInBtn').addEventListener('click', () => {
  const f = $('#clInForm');
  f.hidden = !f.hidden;
  if (!f.hidden) { $('#clInNaming').value = settings.clusterNaming || 'plain'; $('#clInIds').focus(); }
});
$('#clInCancel').addEventListener('click', () => { $('#clInForm').hidden = true; });
$('#clInNaming').addEventListener('change', () => { $('#clusterNaming').value = $('#clInNaming').value; readSettings(); });
$('#clInGo').addEventListener('click', async () => {
  if (anyActive()) return;
  const orders = parseClusterInput($('#clInIds').value);
  if (!orders.length) { log(jobs.cluster, 'By Order ID: paste at least one Order ID (one order per line, Order Number after it is optional).', 'warn'); return; }
  $('#clusterNaming').value = $('#clInNaming').value;
  readSettings();
  const added = addClusterOrders(orders);
  if (added === null) { log(jobs.cluster, 'By Order ID: could not add the orders to the workbook.', 'error'); return; }
  const noNum = orders.filter((o) => !o.num && !(jobs.cluster.sheet.rows.find((x) => x.id === o.id) || {}).num).length;
  log(jobs.cluster, `By Order ID: ${orders.length} order(s)${added ? `, ${added} added to the "${jobs.cluster.sheet.name}" tab` : ''}. Saved as ${settings.clusterNaming === 'hash' ? '#<Order #>-L.pdf' : '<Order #>-L.pdf'}.${orders.skipped ? ` Skipped ${orders.skipped} line(s) that are not "Order ID [Order Number]".` : ''}${noNum ? ` ${noNum} without an Order Number are named by Order ID.` : ''}`);
  renderAll();
  let runIds = orders.map((o) => o.id);
  if ($('#clInSkip').checked) {
    if (!(await getMergeFolder(true, 'readwrite'))) { log(jobs.cluster, 'By Order ID: pick the downloads folder so it can see which files already exist.', 'error'); return; }
    const missing = [];
    for (const id of runIds) {
      const row = jobs.cluster.sheet.rows.find((x) => x.id === id && !x.dup);
      if (!row) continue;
      if ((await folderFileSize(targetName(jobs.cluster, orderDocBase('cluster', row), 'pdf'))) > 0) { row.status = row.status || 'Downloaded'; continue; }
      missing.push(row);
    }
    renderAll();
    if (missing.length === runIds.length && runIds.length > 5) {
      log(jobs.cluster, `By Order ID: none of the ${runIds.length} files were found in folder "${(await getMergeFolder(false)).name}" — probably the wrong folder. Click "Folder…" on Merged packs and pick the folder that contains "${targetName(jobs.cluster, 'X', 'pdf').split('/').slice(0, -1).join('/')}". Or untick "Skip orders already downloaded" to download all.`, 'error');
      return;
    }
    if (!missing.length) { log(jobs.cluster, `By Order ID: all ${runIds.length} files are already in the folder. Nothing missing.`, 'ok'); $('#clInForm').hidden = true; return; }
    log(jobs.cluster, `By Order ID: ${runIds.length - missing.length} already downloaded, ${missing.length} missing → ${missing.map((r) => `#${r.num || r.id} (${r.id})`).join(', ')}`, 'warn');
    runIds = missing.map((r) => r.id);
  }
  $('#clInForm').hidden = true;
  // Run them through Re-download (cluster labels only, these Order IDs).
  $('#redlSlips').checked = false;
  $('#redlCluster').disabled = false;
  $('#redlCluster').checked = true;
  document.querySelector('input[name="redlWhich"][value="ids"]').checked = true;
  $('#redlIds').value = runIds.join(', ');
  $('#redlGo').click();
});

$('#redlGo').addEventListener('click', async () => {
  if (anyActive()) return;
  readSettings();
  const kinds = [['slips', '#redlSlips'], ['cluster', '#redlCluster']].filter(([, sel]) => $(sel).checked && !$(sel).disabled).map(([k]) => k);
  if (!kinds.length) { log(null, 'Re-download: tick Packing slips and/or Cluster labels.', 'warn'); return; }
  const which = (document.querySelector('input[name="redlWhich"]:checked') || {}).value || 'missing';
  if (which === 'missing' && !(await getMergeFolder(true, 'readwrite'))) { log(null, 'Re-download: folder access is needed to see which files are missing.', 'error'); return; }
  const typed = which === 'ids' ? new Set($('#redlIds').value.match(/[A-Za-z0-9#_-]+/g) || []) : null;
  const plan = {};
  for (const k of kinds) {
    let ids;
    if (which === 'all') ids = redlRows(k).map((r) => r.id);
    else if (which === 'ids') ids = redlRows(k).filter((r) => typed.has(r.id) || (r.num && typed.has(String(r.num)))).map((r) => r.id);
    else ids = await missingOrderIds(k);
    if (ids.length) plan[k] = new Set(ids);
  }
  const total = Object.values(plan).reduce((n, set) => n + set.size, 0);
  if (!total) {
    log(null, which === 'missing' ? 'Re-download: every chosen file is already in the folder, nothing to do.' : 'Re-download: none of those orders are in the chosen tab(s).', 'warn');
    return;
  }
  $('#redlForm').hidden = true;

  stopRequested = false;
  redownloadRun = plan;
  const oj = Object.keys(plan).map((k) => jobs[k]);
  for (const j of oj) j.active = true; // lock the UI right away
  updateChrome();
  log(null, `Re-download: ${Object.entries(plan).map(([k, set]) => `${set.size} ${k === 'slips' ? 'packing slip(s)' : 'cluster label(s)'}`).join(' + ')}.`);
  try { chrome.power && chrome.power.requestKeepAwake('system'); } catch (_) {}
  try {
    const win = await chrome.windows.getCurrent();
    await runOrderJobs(oj, win.id, true).catch((e) => {
      for (const j of oj) Object.assign(j, { active: false, state: 'Stopped', endedAt: Date.now() });
      log(null, `Re-download could not run: ${e.message}`, 'error');
    });
    await mergeChain; // packs are merged as each file arrives
    await closeRunTabs(oj);
  } finally {
    redownloadRun = null;
    try { chrome.power && chrome.power.releaseKeepAwake(); } catch (_) {}
    await saveChain;
    for (const [k, set] of Object.entries(plan)) {
      const ok = jobs[k].sheet.rows.filter((r) => set.has(r.id) && r.status === 'Downloaded').length;
      log(jobs[k], `Re-download finished: ${ok} of ${set.size} saved.`, ok === set.size ? 'ok' : 'warn');
    }
    renderAll();
    updateChrome();
    renderStorage();
  }
});

// ---- init ----
(async () => {
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
  await loadSettings();
  buildXpEditor();
  mergeDir = (await handleStore('readonly', (s) => s.get('mergeDir')).catch(() => null)) || null;
  renderAll();
  updateChrome();
  renderStorage();
  try {
    const ok = await chrome.extension.isAllowedFileSchemeAccess();
    $('#fileAccessHint').textContent = ok
      ? 'File access is on: saved labels can always be read back for merging.'
      : 'Tip: in chrome://extensions → this extension → Details, turn on "Allow access to file URLs". It lets saved labels always be read back for merging.';
  } catch (_) {}
})();
window.addEventListener('beforeunload', (e) => { if (anyActive()) { e.preventDefault(); e.returnValue = ''; } });
