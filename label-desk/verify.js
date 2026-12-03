/* global pdfjsLib */
'use strict';
// Item verification for a merged batch PDF:
//   label part  -> its LAST item page ("SKU Barcode:" with the item name above it, e.g. page 27)
//   packing slip -> "Item Description / Qty" rows (SKU, description, xN)
// The SKUs (and item names) on both must match. Quantity is checked too when the label gives
// "Pick Qty" and "Successful orders" for a single-SKU batch (24 picked / 24 orders = 1 per order).
(function (root) {
  // ---------- text extraction (PDF.js) ----------
  // Turns one page's PDF.js text items into trimmed lines (in reading order).
  function itemsToLines(items) {
    const lines = [];
    let cur = '', lastY = null;
    for (const it of items) {
      const y = it.transform ? it.transform[5] : null;
      if (cur && lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(cur); cur = ''; }
      cur += it.str;
      lastY = y;
      if (it.hasEOL) { lines.push(cur); cur = ''; lastY = null; }
    }
    if (cur) lines.push(cur);
    return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  async function pdfPagesText(data, lib) {
    const pdfjs = lib || root.pdfjsLib;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      pages.push(itemsToLines(tc.items));
    }
    await doc.destroy();
    return pages;
  }

  // ---------- parsing ----------
  const norm = (s) => String(s || '').replace(/[…]|\.{3}$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

  // Item pages of the label part: "SKU Barcode:" followed by the SKU; the item name is the line above.
  function parseLabelItemPage(lines) {
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      if (!/^SKU Barcode:?$/i.test(lines[i])) continue;
      const sku = lines[i + 1] && !/^Location:?$/i.test(lines[i + 1]) ? lines[i + 1] : '';
      let name = '';
      for (let j = i - 1; j >= 0; j--) {
        if (/^(Successful|Failed) orders|^Batch ID|^Created at|^Location|^Pick Qty|^Box:|^Dimensions|^Picker|^Packer/i.test(lines[j])) break;
        name = lines[j].replace(/\s*Pick Qty:?\s*x?\s*\d+\s*$/i, '').trim();
        break;
      }
      if (sku) items.push({ sku, name });
    }
    return items;
  }

  // Packing slip / invoice rows: after the "Item Description ..." header, until "Notes" / "Subtotal".
  // Each row is: SKU line, description line(s), then "xN" (optionally followed by price and total).
  const HEADER_BITS = /^(Item|Total|Qty|Quantity|Price|Item Total|Unit Price|Amount)$/i;
  // Item table header, whatever the document is called ("Packing Slip", "Invoice", ...).
  const TABLE_HEADER = /^(Item Description|Description\s+(Qty|Quantity)|Items?\s+(Qty|Quantity)|Product\s+(Qty|Quantity))\b/i;
  // "Page 2 of 3" -> { k: 2, n: 3 } (packing slips that run over several pages)
  const pageOf = (lines) => {
    for (const l of lines) { const m = /^Page\s+(\d+)\s+of\s+(\d+)$/i.exec(l); if (m) return { k: Number(m[1]), n: Number(m[2]) }; }
    return null;
  };
  // allowNoHeader: a continuation page of a slip may start straight with item rows
  function parseSlipPage(lines, allowNoHeader = false) {
    let start = lines.findIndex((l) => TABLE_HEADER.test(l));
    if (start < 0) { if (!allowNoHeader) return null; start = -1; }
    let end = lines.findIndex((l, i) => i > start && /^(Notes|Subtotal)\b/i.test(l));
    if (end < 0) end = lines.length;
    const rows = lines.slice(start + 1, end).filter((l) => !HEADER_BITS.test(l));
    const items = [];
    let buf = [];
    for (const l of rows) {
      const m = /^x\s*(\d+)\b/i.exec(l);
      if (m) {
        if (buf.length) items.push({ sku: buf[0], name: buf.slice(1).join(' '), qty: Number(m[1]) });
        buf = [];
      } else buf.push(l);
    }
    const order = (lines.find((l) => /^Order No\.?/i.test(l)) || '').replace(/^Order No\.?\s*/i, '');
    return { order, items, pageOf: pageOf(lines) };
  }

  // ---------- verification of one merged PDF (pages = array of line arrays) ----------
  // A packing slip / invoice page: an item table plus an order number or item rows ("x4 ..."). The title is ignored.
  const isSlipStart = (p) => p.some((l) => TABLE_HEADER.test(l))
    && (p.some((l) => /^Order (No|Number)\b/i.test(l)) || p.some((l) => /^x\s*\d+\b/i.test(l)));
  // page 2+ of a multi-page slip: "Page k of n" with k > 1 and item rows
  const isSlipContinuation = (p) => { const po = pageOf(p); return !!po && po.k > 1 && p.some((l) => /^x\s*\d+\b/i.test(l)); };
  const isSlipPage = (p) => isSlipStart(p) || isSlipContinuation(p);
  const isSummaryStart = (p) => p.some((l) => /^Successful orders/i.test(l));
  const isPickPage = (p) => p.some((l) => /Pick Qty/i.test(l));
  // names are compared on their first two words ("Daily Multivitamin - Kingdom" ~ "Daily Multivitamin Discount 15%")
  const nameKey = (s) => String(s || '').toLowerCase().replace(/\.{3}|…/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 2).join(' ');
  const hasSkuBarcode = (p) => p.some((l) => /^SKU Barcode:?$/i.test(l));

  // "Batch ID: 8345565" lines on the label pages (cover, pick list, item summary).
  function labelBatchIds(pages, slipIdx) {
    const ids = new Set();
    pages.forEach((p, i) => {
      if (!p || slipIdx.includes(i)) return;
      for (const l of p) { const m = /\bBatch ID:?\s*([A-Za-z0-9_-]+)/i.exec(l); if (m) ids.add(m[1]); }
    });
    return [...ids];
  }

  // Wraps the item check with the Batch ID check: every "Batch ID" printed on the label pages must equal
  // the batch this pack belongs to (its file name / sheet row). Another ID -> MISMATCH.
  function verifyMergedPages(pages, expectBatch) {
    const r = verifyItems(pages);
    if (expectBatch === undefined || expectBatch === null || expectBatch === '') return r;
    const slipIdx = pages.map((p, i) => (p && isSlipPage(p) ? i : -1)).filter((i) => i >= 0);
    const ids = labelBatchIds(pages, slipIdx);
    r.batchIds = ids;
    const want = String(expectBatch);
    const wrong = ids.filter((x) => x !== want);
    if (wrong.length) {
      return { ...r, ok: false, verdict: 'MISMATCH', detail: `label shows Batch ID ${wrong.join(', ')}, but this is batch ${want}${r.detail ? ` · ${r.detail}` : ''}` };
    }
    const tag = ids.length ? `Batch ID ${want} ✓` : 'Batch ID not found on label';
    return { ...r, detail: r.detail ? `${tag} · ${r.detail}` : tag };
  }

  // pages: array of line arrays; pages that were not read are null (fast mode).
  function verifyItems(pages) {
    const got = (i) => pages[i] || [];
    const slipIdx = pages.map((p, i) => (p && isSlipPage(p) ? i : -1)).filter((i) => i >= 0);
    // Label item page = the LAST non-slip page with item details under "SKU Barcode" (e.g. page 27).
    // Works whether the slips come after the label (default) or before it.
    let labelPage = -1;
    for (let i = pages.length - 1; i >= 0; i--) if (pages[i] && !slipIdx.includes(i) && hasSkuBarcode(pages[i])) { labelPage = i; break; }

    const result = { ok: false, verdict: 'Not verified', detail: '', label: { items: [], picked: {}, orders: null }, slips: [] };
    if (!slipIdx.length) return { ...result, detail: 'no packing slip page found' };
    if (labelPage < 0) return { ...result, detail: 'no item details (SKU Barcode) found in the label pages' };

    // The item summary can continue over several pages: walk back to the page with "Successful orders".
    let summaryStart = labelPage;
    while (summaryStart > 0 && !isSummaryStart(got(summaryStart)) && pages[summaryStart - 1] && hasSkuBarcode(got(summaryStart - 1))
      && !isPickPage(got(summaryStart - 1)) && !slipIdx.includes(summaryStart - 1)) summaryStart--;
    const labelItems = [];
    for (let i = summaryStart; i <= labelPage; i++) {
      for (const it of parseLabelItemPage(got(i))) if (!labelItems.some((x) => norm(x.sku) === norm(it.sku))) labelItems.push(it);
    }
    const pickQty = new Map(); // normalized SKU -> units picked for the whole batch (pick list pages)
    for (let pi = 0; pi < summaryStart; pi++) {
      const p = pages[pi];
      if (!p || slipIdx.includes(pi)) continue;
      for (let i = 0; i < p.length; i++) {
        if (!/^SKU Barcode:?$/i.test(p[i]) || !p[i + 1]) continue;
        for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
          const m = /Pick Qty:?\s*x?\s*(\d+)/i.exec(p[j]);
          if (m) { const k = norm(p[i + 1]); pickQty.set(k, (pickQty.get(k) || 0) + Number(m[1])); break; }
        }
      }
    }
    const orders = (() => { for (let i = summaryStart; i <= labelPage; i++) for (const l of got(i)) { const m = /^Successful orders:?\s*(\d+)/i.exec(l); if (m) return Number(m[1]); } return null; })();
    const labelSkus = new Map(labelItems.map((it) => [norm(it.sku), it]));
    result.label = {
      items: labelItems.map((it) => {
        const picked = pickQty.get(norm(it.sku)) || null;
        return { ...it, picked, perOrder: picked && orders ? picked / orders : null };
      }),
      orders,
    };

    // A packing slip can run over several pages ("Page 1 of 2", "Page 2 of 2"): join consecutive pages
    // of the same slip into ONE document, so all its SKUs are compared together with the label's SKUs.
    const docs = [];
    for (const i of slipIdx) {
      const s = parseSlipPage(got(i), true) || { order: '', items: [], pageOf: null };
      const prev = docs[docs.length - 1];
      const continues = prev && prev.lastIdx === i - 1 && (
        (s.pageOf && s.pageOf.k > 1) || !s.order || s.order === prev.order);
      if (continues) {
        prev.items.push(...s.items);
        prev.pages.push(i + 1);
        prev.lastIdx = i;
        if (!prev.order) prev.order = s.order;
      } else {
        docs.push({ order: s.order, items: [...s.items], pages: [i + 1], lastIdx: i });
      }
    }

    const problems = [];
    for (const doc of docs) {
      const s = doc;
      const where1 = `page${doc.pages.length > 1 ? 's' : ''} ${doc.pages.join('-')}`;
      if (!s.items.length) { problems.push(`${where1}: no items read from the packing slip`); continue; }
      result.slips.push({ order: s.order, items: s.items, page: doc.pages[0], pages: doc.pages });
      const slipSkus = new Set(s.items.map((it) => norm(it.sku)));
      const qtyBySku = new Map();
      for (const it of s.items) qtyBySku.set(norm(it.sku), (qtyBySku.get(norm(it.sku)) || 0) + it.qty);
      const checked = new Set();
      for (const it of s.items) {
        const k = norm(it.sku);
        const lab = labelSkus.get(k);
        if (!lab) { problems.push(`SKU ${it.sku} is on the packing slip${s.order ? ` (order ${s.order})` : ''} but not on the label`); continue; }
        const a = nameKey(lab.name), b = nameKey(it.name);
        const c = nameKey(it.sku);
        if (a && b && a !== b && a !== c) problems.push(`SKU ${it.sku}: label item "${lab.name}" ≠ slip item "${it.name}"`);
        if (checked.has(k)) continue;
        checked.add(k);
        const picked = pickQty.get(k), qty = qtyBySku.get(k);
        if (picked && orders && picked % orders === 0 && picked / orders !== qty) {
          problems.push(`SKU ${it.sku}: label ${picked} units / ${orders} orders = ${picked / orders} each, slip says x${qty}`);
        }
      }
      for (const [k, lab] of labelSkus) if (!slipSkus.has(k)) problems.push(`SKU ${lab.sku} is on the label but not on the packing slip${s.order ? ` (order ${s.order})` : ''}`);
    }
    const where = `label page ${labelPage + 1} vs slip page${slipIdx.length > 1 ? 's' : ''} ${slipIdx.map((i) => i + 1).join(', ')}`;
    if (problems.length) return { ...result, verdict: 'MISMATCH', detail: `${problems.join(' · ')} · ${where}`, labelPage: labelPage + 1, slipPages: slipIdx.map((i) => i + 1) };
    const items = result.label.items;
    const one = items.length === 1 ? items[0] : null;
    const qtyText = one
      ? (one.perOrder ? ` · ${one.perOrder} per order (${one.picked} for ${orders} orders)` : '')
      : items.some((it) => it.perOrder) ? ` · per order: ${items.map((it) => `${it.sku} ${it.perOrder ?? '?'}`).join(', ')} (${orders} orders)` : '';
    const skuText = one ? `SKU ${one.sku}` : `all ${items.length} SKUs match (${items.map((it) => it.sku).join(', ')})`;
    return { ...result, ok: true, verdict: 'Match', detail: `${skuText}${qtyText} · ${where}`, labelPage: labelPage + 1, slipPages: slipIdx.map((i) => i + 1) };
  }

  // Fast mode: reads only the pages that matter instead of all of them (a 2000-order batch has
  // 2000+ label pages). From the end: packing slips, then the label item page. From the start:
  // the pick list pages ("Pick Qty"). If slips come first (slips-then-label order), from the start.
  async function verifyMergedPdf(data, lib, expectBatch) {
    const pdfjs = lib || root.pdfjsLib;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true }).promise;
    const n = doc.numPages;
    const pages = new Array(n).fill(null);
    const read = async (i) => {
      if (pages[i] === null) pages[i] = itemsToLines((await (await doc.getPage(i + 1)).getTextContent()).items);
      return pages[i];
    };
    try {
      let i = n - 1;
      // 1. trailing packing slips, then the page right before them should be the label item page
      while (i >= 0 && isSlipPage(await read(i))) i--;
      const trailingSlips = i < n - 1;
      // 2. no trailing slips -> slips-first layout: leading packing slips
      let j = 0;
      if (!trailingSlips) while (j < n && isSlipPage(await read(j))) j++;
      // 3. find the label item page going backwards (normally the first page tried)
      let k = trailingSlips ? i : n - 1;
      for (let tries = 0; k >= j && tries < 25; k--, tries++) { if (hasSkuBarcode(await read(k))) break; }
      // item summary continued over several pages: read back to the page with "Successful orders"
      for (let b = k, tries = 0; b > j && tries < 20 && !isSummaryStart(await read(b)); b--, tries++) {
        if (!hasSkuBarcode(await read(b - 1))) break;
      }
      // 4. pick list pages after the batch cover (stop at the first carrier label page)
      for (let m = j; m < Math.min(n, j + 12) && m < k; m++) {
        const p = await read(m);
        if (m > j + 1 && !p.some((l) => /Pick Qty/i.test(l)) && !hasSkuBarcode(p)) break;
      }
      if (pages[0] === null) await read(0); // cover page: carries the Batch ID
      const r = verifyMergedPages(pages, expectBatch);
      r.pagesRead = pages.filter((p) => p !== null).length;
      r.pageCount = n;
      return r;
    } finally {
      await doc.destroy();
    }
  }

  root.LabelVerify = { itemsToLines, pdfPagesText, parseLabelItemPage, parseSlipPage, verifyMergedPages, verifyMergedPdf };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.LabelVerify;
})(typeof globalThis !== 'undefined' ? globalThis : this);
