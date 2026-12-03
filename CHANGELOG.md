# ShipCube Bot (ShipHero) — changes

Every change bumps the version in `manifest.json`. The side panel shows the version under the bot's name.

| Version | What changed |
|---|---|
| 3.1.4 | No more false "fulfilled" errors: once the bot has clicked Complete order on an order, the tab is never reloaded by the watchdog (it waits up to 3 min). If the order has to be opened again and ShipHero then says "The order is fulfilled" / no Complete button, the bot writes "Completed" (it was its own click), not an error. An order that was already fulfilled before the bot touched it is written as "Already Fulfilled", not red. |
| 3.1.3 | Everything at once: an order that hits a problem (box dropdown not found, page stuck, page slow, locked by another user) is tried again RIGHT AWAY by the same tab (locked: after 20 s, up to 3x) instead of being left for the end of the run. Fixed a start-up race: a new tab asked for its order before the bot had registered it, found nothing and sat idle on the packing page - it now keeps asking until the order arrives. The tab heartbeat runs on the extension clock so a hidden tab is no longer slowed down by Chrome. |
| 3.1.2 | Stuck tabs: a tab that stays on one step (searching / packing / box / complete) for 90 s now hands the order back at once (it is tried again at the end) instead of sitting there; the watchdog also reloads a tab that is alive but has made no progress for 2.5 min; the tab asks the extension for its order again if the extension was busy at the start. The log shows "slow — took N s (last step: …)" for orders over 60 s and the step a tab was stuck on. The log warns when a SKU error was written but the Sheet script is older than v16 (then no SKU list is made). |
| 3.1.1 | Kitsch boxes with ShipHero's exact names: 1–5 = 12X6X4, 6–10 = 10x9x4 Box, 11–18 = 12x9x4 Box, 19+ = 13x10x8_BOX (shampoo/conditioner/brush 1–3 also 12X6X4). |
| 3.1.0 | SKU list: every SKU error is also added to one shared SKU list in the Status column (below the last row: one empty row, a bold "SKU" heading, then the SKUs). All PCs add to it at the same time without overwriting; a SKU already in the list is not added again. The Status cell itself keeps "error sku - …". Needs Sheet script v16. Faster box choosing: when the box is not in ShipHero's list the bot gives up after ~5 s instead of ~25 s, and a size written in another order (12x6x4 / 12x4x6) is recognised. |
| 3.0.2 | Kitsch 1–5 units box corrected to 12x6x4 Box (6–10 stays 10x9x4 Box). |
| 3.0.1 | Kitsch box rules: 1–5 units = 12x6x4 Box, 6–10 = 10x9x4 Box (11–19 = 12x9x4 Box and 20+ = 13x10x8_BOX unchanged). Team setting updated. |
| 3.0.0 | Friendlier panel: settings grouped in 3 cards (Sheet & client · Rows to do · Options); the ▶ Start / ⏸ Pause / ■ Stop bar stays pinned at the top while you scroll; a status pill (Ready / Running · N tabs / Paused / Done) and a progress bar (done / total · %). |
| 2.9.11 | ▶ Start (and ▶ Generate all) are green, ■ Stop is red, so they are easy to find. |
| 2.9.10 | Colour my rows: now a Google-Sheets-style colour palette (greys, vivid colours, light/dark shades, Standard, Custom, Reset) placed directly under the row selection. |
| 2.9.9 | 🎨 Colour my rows: tick it, pick a colour (picker or quick swatches) and when a run starts the Order Number cells of the chosen rows are coloured, so the team can see who works where. Needs Sheet script v15 (without it the run just goes on and the log says so). |
| 2.9.8 | Several PCs can now write to the sheet at the same time: Sheet script v14 no longer locks Single-orders reads/writes (each PC writes its own rows). Paste the new script and deploy a New version; Test connection should say v14. |
| 2.9.7 | The "need a look" list shows only the SKU(s) for SKU errors (no "error sku -"; the sheet Status keeps it), and Copy list copies the same. The list no longer jumps back to the left / top while a run is going - it is only redrawn when it changes and keeps its scroll position. |
| 2.9.6 | Allocation errors: "We can't seem to allocate 505954" is now written in Status as just "error sku - 505954" (several SKUs joined with commas). New "Copy SKUs" button in the "need a look" list copies only the SKUs, one per line. |
| 2.9.5 | “The order is locked by another user”: the order is no longer marked as failed at once - it goes to the end of the queue and is tried again after 45 s, up to 3 times; only then it is written as an error.
| 2.9.4 | The “run finished” notification always shows (no option); ⚙ Settings › Sound only has the Play the sound tick, Test and Stop sound.
| 2.9.3 | ▶ Continue / Resume now also retry the waiting results at once, and a run that gave up writing retries every minute by itself (it no longer stays blocked until “Write now”).
| 2.9.2 | Sheet writes are much faster: sheet script v13 writes 66 rows with ~9 calls instead of ~270 (it was timing out at 60 s and piling up). A busy script answers “busy” instead of Google's error page; the bot sends smaller batches (60). Update the Apps Script (paste + New version).
| 2.9.1 | ⚙ Settings › Notification & sound: tick Show notification / Play the sound separately, 🔔 Test notification and ■ Stop sound buttons.
| 2.9.0 | Notification + sound (done.mp3) when a Single orders or Bulk Ship run finishes; tick box “🔔 Notification + sound when a run finishes” (on by default). Needs the new notifications + offscreen permissions.
| 2.8.4 | An unfinished run saved by an older version now offers ▶ Start (new run) instead of ▶ Continue, so it can no longer carry on with old columns.
| 2.8.3 | Changed rows / columns / sheet / subsheet / client / check while paused or stopped → the button says ▶ Start (a NEW run with the new settings; the old run ends and its results are written first) instead of Resume / Continue. Changing only the speed keeps Resume.
| 2.8.2 | Red banner “Error printing … [Details]”: the bot clicks Details, copies the “Error details” text (e.g. Variable $data … shipping_carrier), closes it and writes that text in Status (red).
| 2.8.1 | Kitsch product rules are built in (no tick box, not editable) and always apply to the Kitsch client.
| 2.8.0 | Kitsch product rules (tick “Apply product rules” under Client): shampoo / conditioner / brush → 1–3 units 12x6x4 Box, above 3 → 14x10x6 Box; SKU 504261 and “Glazey” → 14x10x6 Box always. Edit them in ⚙ Settings › Clients. The bigger box wins when several rules (or the quantity rule) apply.
| 2.7.6 | Only the Status cell turns red on an error (not the Order Number); the red is removed when the order is fixed. Sheet script v12 (paste + New version); old red Order Number cells get their neighbours' colour back when fixed.
| 2.7.5 | The run stops by itself when the rows are done (like the Tracking Bot): bot tabs and window close, a stale “opening” tab can no longer hold it open, and the watchdog finishes a run that has nothing left.
| 2.7.4 | Test run removed completely (button, first-5 mode and its banner). ▶ Start always really completes orders.
| 2.7.3 | Error run is now a tick box (like “Bot tabs in their own window”) and ▶ Start does the work. It now catches every error row - also the ones with ShipHero's own message (e.g. “We can't seem to allocate…”), not only “Error (…)”.
| 2.7.2 | Fixed the Chrome “inline script blocked” error in the side panel (dark-theme start-up code moved to theme.js).
| 2.7.1 | Sheet script v12. Needs the new sheet script v12 (paste + New version); v11 still works as before.
| 2.7.0 | ⚠ Error run replaces Test run: runs only the rows whose Status says Error (in the From / To range).
| 2.6.5 | When Google answers with a web page (busy / too many requests) the bot retries 3 more times (3 s, 8 s, 15 s) and the message now shows what the page says; sheet writes go out every ~4 s instead of 2.5 s (fewer calls).
| 2.6.4 | Rows already Completed / Already Fulfilled are always skipped (tick box removed; use Check › Only Error / Only blank to redo others). Clearer message when the Google link needs “Anyone” access.
| 2.6.3 | “Writing…” can no longer hang: the panel shows why a write failed, retries with smaller batches, and after 10 tries stops with “Write now” and “Copy results” buttons (the run still finishes).
| 2.6.2 | Results reach the sheet quickly: the write timer no longer restarts with every finished order (that kept postponing the write while tabs kept finishing); a write goes out every ~2.5 s, the rest right after.
| 2.6.1 | Click “row N” (in the tab list or the need-a-look list) → the sheet jumps to that row; click a tab entry → that ShipHero tab comes to the front. Greyed column boxes are darker; “Set them myself” moved to the left.
| 2.6.0 | One Resume button (Start hides while running). Change the speed any time: while paused then ▶ Resume opens that many tabs; while running more tabs open at once, fewer as tabs finish. ■ Stop closes the bot tabs and window. New: Check (All rows / Only blank / Only Error) and ⇅ Reverse, like the Tracking Bot.
| 2.5.2 | Dark theme: 🌙 / ☀️ button in the side panel header (remembered; first time follows your computer).
| 2.5.1 | Columns moved out of Settings onto the main view (above Sheet rows): found automatically, or tick “Set them myself”. |
| 2.5.0 | Completed orders always reach the sheet (no endless wait on Google, pending rows written even after a run). Box chosen patiently (no false “not in box list”, works in small/minimised windows). “##” order-number mismatch fixed; search uses one # (none for 577…). Already-shipped orders opened by Order Id → checked on Single Orders → Already Fulfilled. ↻ Retry failed button. Speed = exactly what the panel shows. No more “not a Kitsch order” check (sheets are already sorted by client). |
| 2.4.2 | Dry run tick box replaced by a 🧪 Test run button (first 5 orders, no Complete, nothing written). Duplicate Back button in Settings removed. |
| 2.4.1 | Bulk Ship has its own sheet link (⚙ Settings › Bulk Ship sheet), separate from Single orders; it is also given to the Bulk Ship pages, so new PCs need no in-page setup. |
| 2.4.0 | Already-fulfilled orders → “Already Fulfilled”. Kitsch: 11–19 → 12x9x4 Box, 20+ → 13x10x8_BOX. ShipHero pop-ups (order on hold, SKU error…) → bot clicks Show details, writes the details in Status (red), clicks Exit Order. Sheet script v11. |
| 2.3.0 | Bulk Ship kept separate: it only runs when **Bulk Ship automation** is ON on that PC (default OFF) or inside ▶ Generate all / ▶ Download all. Generate labels is clicked ONLY by ▶ 1. Generate all. Old auto-generate switch reset; never shared via team-config. |
| 2.2.0 | Git updates: the bot reloads itself after `git pull` (UPDATE.bat). Shared team settings in `team-config.json` (Settings › Team & updates › Export). |
| 2.1.4 | Bulk-ship orders → `Error (bulk ship)`. Error rows get a red Order Number + Status cell (sheet script v10). |
| 2.1.3 | "Tab" renamed **Subsheet**. Speed up to 10×. |
| 2.1.2 | New logo (ShipHero blue + "SHIPHERO BOT" tag). |
| 2.1.1 | Old Apps Script shows a clear message + update steps; "Sts" accepted as Status column (script v9). |
| 2.1.0 | ShipHero colour theme. |
| 2.0.x | Side panel, Single orders (multi-tab), clients & box rules, auto sheet/subsheet/column detection, already-fulfilled → Completed, `Error (reason)`, Bulk Ship queue in parallel tabs, old in-page panel removed. |
