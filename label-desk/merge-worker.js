/* global PDFLib */
// Merges PDFs off the main thread so the side panel stays responsive (label PDFs can be thousands of pages).
importScripts('lib/pdf-lib.min.js');

self.onmessage = async (e) => {
  // parts: [{ name, bytes: ArrayBuffer }]
  // skipBad: leave out files that can't be read instead of failing (like the Python merger), and report them
  const { id, parts, skipBad } = e.data;
  try {
    const out = await PDFLib.PDFDocument.create();
    const counts = [];
    const skipped = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      try {
        const src = await PDFLib.PDFDocument.load(p.bytes, { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((pg) => out.addPage(pg));
        counts.push({ name: p.name, pages: pages.length });
      } catch (err) {
        if (!skipBad) throw err;
        skipped.push({ name: p.name, error: String((err && err.message) || err) });
      }
      p.bytes = null; // free memory as we go (large batches of files)
      if (skipBad && (i % 10 === 9 || i === parts.length - 1)) self.postMessage({ id, progress: i + 1, total: parts.length });
    }
    if (!counts.length) throw new Error('none of the PDFs could be read');
    const bytes = await out.save();
    self.postMessage({ id, ok: true, bytes, pages: out.getPageCount(), counts, skipped }, [bytes.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
