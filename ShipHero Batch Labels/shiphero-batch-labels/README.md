# Label Desk for ShipHero (Chrome extension)

Downloads **batch labels** and **packing slips** from ShipHero for everything in one master Excel file,
runs both at the same time in their own tabs, and **merges** each batch's label with its packing slips.

## Install / update
1. `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → select this `shiphero-batch-labels` folder.
   (Updating: click ↻ on the extension card, then close and reopen the side panel.)
2. On the extension card, open **Details** and turn on **Allow access to file URLs**.
   Merging can then always re-read saved labels from disk.
3. `chrome://settings/downloads` → turn **off** "Ask where to save each file before downloading".
4. If Chrome asks to allow multiple downloads or pop-ups for ShipHero, choose **Allow**.

## Master Excel file
| Sheet | A | B | C | Written by the extension |
|---|---|---|---|---|
| 1st (batches) | Batch ID | | | Status, Error, Merged |
| 2nd (orders) | Order ID | Order Number | Batch ID (needed for merging) | Status, Error |
| "Cluster" tab | Order ID | Order Number | | Status, Error |

Header rows are optional. Without headers, column C counts as the Batch ID column when its values are batch IDs
from the first sheet.

## Run
1. Log in to ShipHero, click the extension icon, then drop or choose the master file and allow editing.
2. Check Setup (folders, names, merge order) and press **Start**. A summary appears; press **Start now**.
3. One tab per job opens (batches, orders, cluster) and they run side by side. Merges happen as soon as a batch's label and all its linked orders are done,
   and a final merge pass runs at the end. **Merge now** re-runs merging later if needed.

## Merge now (Batch ID is enough)
**Merge now** reads every Batch ID from the batch sheet and, for each one, looks in your folder for
`Batch Label\<BatchID>-L.pdf` and `Packing Slip\<BatchID>-P.pdf` and merges them into
`Merged\Batch Label\<BatchID>.pdf`. No Order IDs are needed. The first time, it asks you to choose the main folder
(e.g. `Downloads\ShipHero Batch Labels`); **Folder…** on the merge card changes it. If the orders sheet does link
orders to a batch (Batch ID in column B or C), those orders' slips are used for that batch instead.
A batch is only merged when both files exist; otherwise the Merged column says which file is missing.

## Re-merge (chosen packs only)
After adding missing label or packing slip files, click **Re-merge** on the Merged packs card. Tick **Batch packs**
and/or **Cluster packs** (the counts in the sheet and of missing merged PDFs are shown), then either:
- type the **Batch IDs** (or cluster Order IDs / Order Numbers) to merge, separated by commas, or
- choose **Every pack whose merged PDF is missing** from `Merged\Batch Label` / `Merged\Cluster Label`.

Press **Merge**. Each chosen pack is merged again from the files now in the folder (copies kept during the run are
dropped first, so a file you just added or replaced is used), saved to the usual Merged folder and verified. The
Merged column says what is still missing for any pack that can't be merged yet. Other packs are not touched.

## Item verification (after merging)
Right after a batch is merged, its merged PDF is checked:
- **Label side:** the last label page with item details, e.g. page 27 with `Successful orders: 24`, the item name and
  `SKU Barcode: 1135No ColorOS`. Units come from the pick page (`Pick Qty: x24`).
- **Packing slip side:** the `Item Description / Qty` rows, e.g. `1135No ColorOS · Ceramic Thermal Rollers Variety 8pc Set · x1`.

Batches with many SKUs are compared as complete lists: every SKU on the label item page(s) must be on the
packing slip and vice versa. A packing slip that runs over several pages ("Page 1 of 2", "Page 2 of 2") is read
as one slip. The SKUs must match, the item names must match (the label's name may be cut off with "..."), and picked units ÷
orders must equal the slip quantity. It runs during the run, right after each batch is merged, and reads only the
few pages it needs (about 5 pages, well under a second even for a 2,000-order batch).

Results are written next to each batch in the batch sheet:

| Column | Example |
|---|---|
| Verify Status | `Match` / `MISMATCH` / `Not verified` |
| Label SKU / Label Item / Label Qty | `1135No ColorOS` / `Ceramic Thermal Rollers V...` / `1 per order (24 for 24 orders)` |
| Slip SKU / Slip Item / Slip Qty | `1135No ColorOS` / `Ceramic Thermal Rollers Variety 8pc Set` / `1` |
| Verify Detail | what matched, or exactly what differs, with page numbers |

The Report and the log show the same results.
**Verify** on the merged-packs card re-checks every merged PDF in `Merged\<today>`. Turn it off under Setup.
Cluster packs are not verified, because carrier labels carry no item details.

## Merge all (cluster packs)
After cluster labels are downloaded and merged per order, click **Merge all** on the Cluster labels card. It works
like `pdf_merger.py`: every per-order pack in `Merged\Cluster Label` is combined into one PDF in natural name
order (MAUS2 before MAUS10), and files that can't be read are skipped and listed in the log. Type a name for the
combined PDF (a default like `Cluster_All_<date>_<N>_orders.pdf` is filled in); it is saved in the same folder.
- Earlier combined files are never included again.
- If the name already exists, it asks before replacing it.

## Faster order processing
Packing slips and cluster labels share one queue of orders:
- **One visit per order:** when an order is on both the Packing Slip and Cluster tabs, its page is opened once and both
  the packing slip and the label are taken from the same first non-voided shipment.
- **Several tabs at once:** "Order tabs at the same time" in Setup (default 2, up to 4). Each tab takes the next order.
  The progress cards show one line per tab. **Skip** skips the orders being worked on at that moment.

If one document of an order fails, the other is still saved and recorded.

## Cluster labels
Same logic as the cluster Python script: for each row of the Cluster tab it opens
`app.shiphero.com/dashboard/orders/details/<Order ID>`, waits for the Shipments section, takes the first shipment that
isn't "- Voided", and downloads its Label link (`./div[6]/a[1]`; the packing slip is `./div[6]/a[3]`) as `<Order Number>-L.pdf`.
Statuses: `Downloaded`, `No shipment`, `All shipments voided`, `Failed`. It runs in its own tab at the same time as
batch labels and packing slips.

Each cluster label is merged with the packing slip of the same order (matched by Order ID, else Order Number) into
`Merged/Cluster Label/<Order Number>.pdf`, label page first. Only when both files exist; otherwise the Cluster tab's
Merged column names the missing file. **Merge now** does the same from the files already in the folders.

## Fresh run every time
By default every Start first saves a backup, then clears the old Status / Error / Merged results in the sheets that
will run, so every row is processed again.

It also deletes the previous run's PDFs: only `.pdf` files inside the Batch Label, Packing Slip, Cluster Label and
Merged folders (Merged\Batch Label and Merged\Cluster Label). The Excel file, Backups, other files and the extension folder
are never touched. The Start summary shows how many PDFs will be deleted before you confirm; nothing is deleted if you
cancel. The first time, Chrome asks to let the extension edit the main folder (e.g. `Downloads\ShipHero Batch Labels`).
Turn this off with "On a fresh run, delete the old … PDFs first" under Setup.
Choose "Continue" under Setup to keep old results and skip rows already done instead.

## Fast batch opening
Each batch is opened straight from `https://shipping.shiphero.com/bulk-ship/batch/?batchId=<Batch ID>`, so there's no
list reload or search for every batch. The page must show that exact Batch ID before its status is trusted. If the
direct link doesn't open the batch, it automatically falls back to searching the Bulk Ship Batches list. You can
turn this off or change the URL under Setup → "Page URLs, limits and storage".

## Cluster labels by Order ID

Cluster labels card → "By Order ID". Paste one order per line: Order ID, then the Order Number (optional, used for the file name), e.g. `928568560 4227141666`. Orders not in the Cluster tab are added to it (a "Cluster" tab is created if the workbook has none), then only those cluster labels are downloaded and merged with their packing slips as usual. Without an Order Number the file is named by Order ID.

## Cluster label file name

Setup → "Cluster label name" (also in the By Order ID box): `<Order Number>-L.pdf` (default, e.g. 4227141666-L.pdf) or `#<Order Number>-L.pdf` (e.g. #4227141666-L.pdf). A "#" already in the sheet is not doubled. Merged cluster packs keep the name `<Order Number>.pdf`.

## Batch tabs at the same time

Setup → "Batch tabs at the same time" (1, 2 or 3; default 2). Each tab takes the next Batch ID from one shared queue, so two or three batches load and print at once. Every tab only saves the label PDF from its own page, so files never get mixed up. Several tabs need folder access (allowed at Start); without it, 1 tab is used. Start with 2 tabs; try 3 only if ShipHero stays fast.

## Stuck batches

Setup → "Stuck batch limit" (default 2 minutes). A batch counts as stuck only when NOTHING is happening for that long: no spinner, the page finished loading, the button not "still preparing", no PDF request running. While ShipHero is visibly working the clock restarts, so a big batch (400+ labels) that loads or builds its PDF slowly is never cut off (absolute cap: 15 minutes for one step). A stuck batch moves to the end of the queue and is tried once more there (with "Reprint labels" if Print was already clicked). Stuck twice → Failed with "Stuck twice"; use Reprint later. "Off" waits forever.

## Batch ID safety check

- Before a label is saved, its PDF is opened and the "Batch ID: …" printed on its first page must equal the batch being processed. A PDF for another batch is never saved (the batch is marked Failed with "Safety check: … is for Batch X, not Y"). If no Batch ID can be read (ShipHero changed the layout), it is saved with a warning in the log. The log line ends with "Batch ID ✓" when the check passed.
- Item verification also checks it: every "Batch ID" on the label pages of Merged/Batch Label/<BatchID>.pdf must equal the pack's Batch ID (file name / sheet row). Another ID → MISMATCH. "Verify Detail" starts with "Batch ID <id> ✓".

## Retrying a failed label (Reprint labels)
A batch label is retried **only when it failed because of the network**: the computer went offline, the batch page
showed Chrome's "can't reach this page" screen, or Chrome stopped the download with a network error (NETWORK_FAILED,
NETWORK_TIMEOUT, …). Any other failure (Print button missing, not a PDF, …) is recorded as Failed straight away.
A network failure is tried again, up to 3 times in total:
- If the computer is offline, it first waits for the network to come back, then reopens the batch page.
- If Print was already clicked, ShipHero shows **Reprint labels** instead of Print, often with the batch now marked
  Shipped. The retry clicks **Reprint labels** and saves the PDF as `<BatchID>-L.pdf` like any other label. If a
  confirmation box about reprinting appears, its Reprint / Confirm button is clicked.
- A batch that **failed with a network error in the previous run** and now shows Reprint labels is reprinted the same way.
- Batches that were already Shipped before, or that failed for another reason, are never reprinted.

The log shows each retry, and the Error column says `(tried 3 times)` if every try failed. The Reprint button's
XPath can be changed under **XPaths** ("Reprint labels button").

## Reprint button (download batch labels again)
After a label is downloaded, ShipHero marks the batch **Shipped** and the Print button becomes **Re-print labels**.
A normal run only records such batches as `Shipped`. To get their labels again (for example after the files were
deleted by mistake), click **Reprint** on the Batch labels card and choose:
- **Batches whose label file is missing** from the Batch Label folder (the count is shown), or
- **All batches in the sheet**, or
- **Only these Batch IDs** (type them, separated by commas).

Press **Start reprint**. Each chosen batch is opened, **Re-print labels** is clicked (or Print, if the batch is still
Ready to Print), and the PDF is saved as `Batch Label\<BatchID>-L.pdf`. The row's Status becomes `Downloaded` and the
batch is merged again if its packing slips are there. Nothing is deleted, the sheet is not cleared, and other rows
are not touched. Network failures are retried like in a normal run.

## Re-download button (packing slips and cluster labels)
Packing slip and cluster label links stay on the order page, so a missing file can simply be downloaded again
(no Re-print needed). Click **Re-download** on the Packing slips card or the Cluster labels card, tick
**Packing slips** and/or **Cluster labels** (the counts in the sheet and missing from the folder are shown), and choose:
- **Only orders whose file is missing** from the Packing Slip / Cluster Label folder, or
- **All orders in the sheet**, or
- **Only these Order IDs or Order Numbers** (separated by commas).

Press **Start re-download**. Each chosen order is opened once (shared when both documents are ticked), the first
non-voided shipment's link is downloaded again under the usual name (`<Order ID or Number>-P.pdf`,
`<Order Number>-L.pdf`), and the packs are merged again as the files arrive. Nothing is deleted, the sheet is not
cleared, and other rows are not touched.

## Saving straight into the folder
At **Start**, Chrome asks once to let Label Desk edit your main folder (choose `Downloads\ShipHero Batch Labels`).
With that access every PDF and the sheet backup are written directly into the right subfolder with the right name,
without going through Chrome's download list. Other extensions that rename downloads (for example "Shiphero 4 in 1
Bot") can't change these files. Without folder access it falls back to Chrome downloads, and the log warns if another
extension renamed a file.

## Where files go
```
Downloads/ShipHero/Batch Label/<Batch ID>-L.pdf
Downloads/ShipHero/Packing Slip/<Order ID>-P.pdf
Downloads/ShipHero/Cluster Label/<Order Number>-L.pdf
Downloads/ShipHero/Merged/Batch Label/<Batch ID>.pdf        (batch label + its packing slips)
Downloads/ShipHero/Merged/Cluster Label/<Order Number>.pdf  (cluster label + its packing slip)
Downloads/ShipHero/Backups/<master>_<date>_<time>.xlsx   (copy of the sheet before each run)
```

## Statuses
- Batches: `Downloaded`, `Shipped`, the batch's own status (e.g. `Unknown`), `Duplicate`, or `Failed`.
- Orders: `Downloaded`, `No shipment`, `All shipments voided`, `Duplicate`, or `Failed`.
- Merged column: a batch is merged **only when its label and every linked packing slip exist**.
  - Success: `Merged · N pages · label + N slip(s)`
  - Otherwise nothing is merged and the missing IDs are recorded, e.g.
    `Not merged · Packing slip missing: 123456, 123457` or
    `Not merged · Label missing: 8074639 (Shipped) · Packing slip missing: 123458`
  - `Merge failed: …` if the PDFs could not be combined.

## Safety and accuracy
- A summary of exactly what will happen is shown before anything starts, and the master sheet is backed up first.
- A batch row is only opened when its text matches the Batch ID; it never just takes the first row.
- Every saved file must be a complete PDF (`%PDF` … `%%EOF`). Web pages such as an expired-login page are rejected.
- Duplicate and malformed IDs are flagged, not downloaded twice.
- Merging only uses the Batch ID column, never guesses.

## XPaths
Open **XPaths** in the panel to edit them (one per line, tried top to bottom).
**Test on open tab** shows how many elements each line matches on the page you have open.
**Reset to defaults** restores the XPaths from the original Python scripts.

## Waiting behaviour
- Order count is never checked. 500, 1000 and 2000+ order batches are processed like any other.
- Pages count as loaded only when the content is shown, no spinners are visible, and network + page updates
  have settled. There is no time limit by default (optional limits are under Setup).
