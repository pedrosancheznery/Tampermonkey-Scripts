// ==UserScript==
// @name         superTALLY
// @namespace    mclajust
// @author       mclajust
// @version      5.9
// @homepageURL  https://tamarin.aces.amazon.dev/scripts/supertally
// @updateURL     https://tamarin.aces.amazon.dev/scripts/supertally/install.user.js
// @downloadURL   https://tamarin.aces.amazon.dev/scripts/supertally/install.user.js
// @description  Counts how many items are in each tote, plus a grand total.
// @match        https://wd-repair-portal-na.aka.amazon.com/resources/ReCommerceFCWebToolsUI/html/listTote.html
// @grant        GM_xmlhttpRequest
// @connect      fcresearch-na.aka.amazon.com
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  // ------------ CONFIG ------------
  const API_BASE = 'https://wd-repair-portal-na.aka.amazon.com/api/v1/list-tote/';
  const DEFAULT_CONCURRENCY = 30;  // parallel tote lookups (adjustable in the popup, remembered)
  const MAX_CONCURRENCY = 50;      // hard cap: above this the portal throttles and counts go wrong
  const VERIFY_CONCURRENCY = 5;    // gentle second pass for failed + zero-count totes
  const MAX_RETRIES = 3;           // retries for timeouts / 429 / 5xx / bad replies
  const TIMEOUT_MS = 20000;
  const DEFAULT_FC = 'HOU3';       // default FC for FCResearch (changeable in the popup, remembered)
  let FC_CODE = (localStorage.getItem('tcFc') || DEFAULT_FC).toUpperCase();
  const recentFcs = () => { try { return JSON.parse(localStorage.getItem('tcFcRecent')) || []; } catch { return []; } };
  const FCR_CONCURRENCY = 10;      // parallel FCResearch lookups per tote
  const STORE_KEY = 'tcRunState';  // saved progress so a run survives page changes/reloads

  // ------------ Keyboard fix ------------
  // Registered at document-start so it runs before the page's own key handlers.
  // Stops the page from hijacking keys/clipboard inside our dialog (native paste still works).
  ['keydown', 'keypress', 'keyup', 'paste', 'copy', 'cut', 'beforeinput', 'input'].forEach(type =>
    window.addEventListener(type, e => {
      if (e.target?.closest?.('.tc-modal, .tc-items')) e.stopImmediatePropagation();
    }, true));

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // ------------ Saved state ------------
  const loadState = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch { return null; } };
  const saveState = st => { try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { console.warn('Could not save progress', e); } };
  const clearState = () => localStorage.removeItem(STORE_KEY);

  // Item lists per tote, kept in memory only (too big to save between page loads)
  const ITEMS = new Map(); // tote -> [{ lpn, disposition, subDestination, qty, title }]

  // ------------ FCResearch (ASIN + List Price), only for totes you open ------------
  const FCR_CACHE = new Map(); // LPN -> Promise<{ asin, price }>
  const PARSER = new DOMParser();

  function fcrLookup(lpn) {
    if (!lpn) return Promise.resolve({ asin: null, price: null });
    const key = `${FC_CODE}|${lpn}`;
    if (FCR_CACHE.has(key)) return FCR_CACHE.get(key);
    const p = new Promise(resolve => {
      const fail = () => { FCR_CACHE.delete(key); resolve({ asin: null, price: null }); }; // allow retry later
      GM_xmlhttpRequest({
        method: 'POST',
        url: `http://fcresearch-na.aka.amazon.com/${FC_CODE}/results/product`,
        data: `s=${encodeURIComponent(lpn)}`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: TIMEOUT_MS,
        onload: r => {
          if (r.status !== 200) return fail();
          const doc = PARSER.parseFromString(r.responseText, 'text/html');
          let asin = null, price = null;
          for (const th of doc.querySelectorAll('th')) {
            const label = th.textContent.trim(), td = th.nextElementSibling;
            if (!td) continue;
            if (label === 'ASIN') asin = (td.querySelector('a') || td).textContent.trim() || null;
            if (label === 'List Price') {
              const m = td.textContent.replace(/,/g, '').match(/\d+(\.\d+)?/);
              if (m) price = parseFloat(m[0]);
            }
          }
          resolve({ asin, price });
        },
        onerror: fail,
        ontimeout: fail
      });
    });
    FCR_CACHE.set(key, p);
    return p;
  }

  // Link to the FCResearch search page for an LPN
  const fcrUrl = lpn => `http://fcresearch-na.aka.amazon.com/${FC_CODE}/results?s=${encodeURIComponent(lpn)}`;

  // ------------ Helpers ------------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Run fn over items with at most `limit` running at once
  async function pool(items, limit, fn) {
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  }

  // Make a window draggable by its handle; remembers position/size if storeKey is given
  function makeMovable(box, handle, storeKey) {
    handle.classList.add('tc-drag');
    handle.title = 'Drag to move • drag the bottom-right corner to resize';
    const place = (left, top) => {
      const r = box.getBoundingClientRect();
      left = Math.min(Math.max(0, left), Math.max(0, innerWidth - 60));    // keep it on screen
      top = Math.min(Math.max(0, top), Math.max(0, innerHeight - 40));
      Object.assign(box.style, { left: left + 'px', top: top + 'px', transform: 'none' });
    };
    const save = () => {
      if (!storeKey) return;
      const r = box.getBoundingClientRect();
      localStorage.setItem(storeKey, JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height }));
    };
    // Restore saved size/position
    if (storeKey) {
      try {
        const st = JSON.parse(localStorage.getItem(storeKey));
        if (st) {
          box.style.width = st.width + 'px';
          box.style.height = st.height + 'px';
          box.style.maxHeight = 'none';
          place(st.left, st.top);
        }
      } catch {}
    }
    handle.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button, input, a, label')) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      place(r.left, r.top); // switch from centered to absolute position
      const move = ev => place(ev.clientX - dx, ev.clientY - dy);
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); save(); };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    });
    // Save size after the user resizes with the corner grip
    box.addEventListener('mouseup', () => { box.style.maxHeight = 'none'; save(); });
  }

  // ------------ Counting ------------
  async function fetchCount(tote) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(API_BASE + encodeURIComponent(tote), {
        signal: ctrl.signal, credentials: 'same-origin', headers: { Accept: 'application/json' }
      });
      if (!res.ok) return { tote, items: null, status: `HTTP ${res.status}` };

      const data = await res.json().catch(() => null);
      const summary = data?.itemReloSummaryList;
      const info = data?.itemReloInfoList;
      // A throttled/partial reply can be a 200 without the lists — never count that as 0
      if (!Array.isArray(summary) && !Array.isArray(info)) return { tote, items: null, status: 'Bad response' };

      if (Array.isArray(info)) {
        ITEMS.set(tote, info.map(r => ({
          lpn: r.itemIdentity,
          disposition: r.disposition,
          subDestination: [r.destination, r.subDestination].filter(v => v != null && v !== '').join('-'),
          qty: r.quantity,
          title: r.title
        })));
      }

      const items = summary?.length
        ? summary.reduce((s, r) => s + (Number(r.itemCount) || 0), 0)
        : (info || []).reduce((s, r) => s + (Number(r.quantity) || 1), 0);
      return { tote, items, status: 'OK' };
    } catch (e) {
      return { tote, items: null, status: e.name === 'AbortError' ? 'Timeout' : 'Error' };
    } finally {
      clearTimeout(timer);
    }
  }

  const isRetryable = s => ['Timeout', 'Error', 'Bad response', 'HTTP 429'].includes(s) || /^HTTP 5/.test(s);

  async function countTote(tote) {
    for (let attempt = 0; ; attempt++) {
      const r = await fetchCount(tote);
      if (!isRetryable(r.status) || attempt >= MAX_RETRIES) return r;
      await sleep(500 * 2 ** attempt + Math.random() * 300); // back off, only if retrying
    }
  }

  // ------------ UI ------------
  function init() {
    const style = document.createElement('style');
    style.textContent = `
      .tc-launch{position:fixed;right:24px;bottom:24px;z-index:2147483646;padding:16px 28px;border-radius:999px;
        border:2px solid #4338ca;background:#4f46e5;color:#fff;font:700 20px system-ui,sans-serif;letter-spacing:.5px;
        cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.25);transition:transform .1s,filter .1s}
      .tc-launch:hover{filter:brightness(1.1);transform:scale(1.04)}
      .tc-back{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:2147483645;display:none}
      .tc-modal{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483646;display:none;
        width:min(640px,92vw);max-height:86vh;overflow:auto;background:#fff;border-radius:12px;padding:14px;
        box-shadow:0 18px 50px rgba(0,0,0,.25);font:13px system-ui,sans-serif;color:#111}
      .tc-open .tc-modal,.tc-open .tc-back{display:block}
      .tc-modal,.tc-items{resize:both;min-width:380px;min-height:220px}
      .tc-drag{cursor:move;user-select:none}
      .tc-drag button,.tc-drag input{cursor:pointer}
      .tc-modal textarea{width:100%;min-height:150px;box-sizing:border-box;border:1px solid #d1d5db;border-radius:8px;padding:8px}
      .tc-row{display:flex;gap:8px;align-items:center;margin:8px 0;flex-wrap:wrap}
      .tc-btn{border:1px solid #d1d5db;background:#f9fafb;border-radius:8px;padding:7px 12px;cursor:pointer}
      .tc-btn.p{background:#4f46e5;color:#fff;border-color:#4338ca}
      .tc-btn:disabled{opacity:.5;cursor:default}
      .tc-total{font-size:18px;font-weight:700;margin:10px 0}
      .tc-table{width:100%;border-collapse:collapse}
      .tc-table th,.tc-table td{padding:6px 8px;border-bottom:1px solid #f3f4f6;text-align:left}
      .tc-table th{background:#f9fafb;position:sticky;top:0}
      .tc-err{color:#b91c1c}
      .tc-muted{color:#6b7280}
      .tc-btn.xs{padding:3px 8px;font-size:12px}
      .tc-items a{color:#4338ca;text-decoration:underline}
      .tc-items th[data-sort]{cursor:pointer;user-select:none;white-space:nowrap}
      .tc-items th[data-sort]:hover{background:#eef2ff}
      .tc-items-back{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:2147483646}
      .tc-items{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483647;
        width:min(960px,94vw);max-height:86vh;overflow:auto;background:#fff;border-radius:12px;padding:14px;
        box-shadow:0 18px 50px rgba(0,0,0,.3);font:13px system-ui,sans-serif;color:#111}
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.innerHTML = `
      <div class="tc-back"></div>
      <div class="tc-modal">
        <div class="tc-row" style="justify-content:space-between">
          <strong>superTALLY</strong>
          <button class="tc-btn" data-a="close">Close</button>
        </div>
        <div class="tc-muted">Paste tote IDs (one per line; commas/spaces/semicolons OK). Ctrl+Enter to run, Esc to close. Drag the title bar to move, the corner to resize.</div>
        <textarea placeholder="tsSCRU674249&#10;tsSCRU347050&#10;..."></textarea>
        <div class="tc-row">
          <button class="tc-btn p" data-a="run">Run</button>
          <button class="tc-btn" data-a="csv">Export CSV</button>
          <button class="tc-btn" data-a="paste">Paste</button>
          <button class="tc-btn" data-a="clear">Clear</button>
          <label class="tc-muted">FC <input data-a="fc" list="tc-fc-list" maxlength="6" style="width:64px;text-transform:uppercase"></label>
          <datalist id="tc-fc-list"></datalist>
          <label class="tc-muted">Parallel <input data-a="conc" type="number" min="1" max="${MAX_CONCURRENCY}" style="width:56px"></label>
          <span class="tc-muted" data-a="prog"></span>
        </div>
        <div data-a="out"></div>
      </div>
      <button class="tc-launch">superTALLY</button>`;
    document.body.appendChild(root);

    const mainModal = root.querySelector('.tc-modal');
    makeMovable(mainModal, mainModal.querySelector('.tc-row'), 'tcWinMain');

    const $ = a => root.querySelector(`[data-a="${a}"]`);
    const ta = root.querySelector('textarea');
    const prog = $('prog'), out = $('out'), runBtn = $('run'), concIn = $('conc');
    let results = [];
    let running = false;
    const baseTitle = document.title;

    // Warn before leaving mid-run (progress is saved either way, and resumes on return)
    window.addEventListener('beforeunload', e => { if (running) { e.preventDefault(); e.returnValue = ''; } });

    const clampConc = () => {
      const n = Math.min(MAX_CONCURRENCY, Math.max(1, parseInt(concIn.value, 10) || DEFAULT_CONCURRENCY));
      concIn.value = n;
      localStorage.setItem('tcConcurrency', n);
      return n;
    };
    concIn.value = localStorage.getItem('tcConcurrency') || DEFAULT_CONCURRENCY;
    clampConc();
    concIn.onchange = clampConc;

    // FC selector: free text with a dropdown of recently used FCs
    const fcIn = $('fc');
    const fillFcList = () => {
      const list = [...new Set([FC_CODE, ...recentFcs(), DEFAULT_FC])];
      root.querySelector('#tc-fc-list').innerHTML = list.map(f => `<option value="${escapeHtml(f)}">`).join('');
    };
    fcIn.value = FC_CODE;
    fillFcList();
    fcIn.onchange = () => {
      const v = fcIn.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!v) { fcIn.value = FC_CODE; return; }
      FC_CODE = v;
      fcIn.value = v;
      localStorage.setItem('tcFc', v);
      localStorage.setItem('tcFcRecent', JSON.stringify([v, ...recentFcs().filter(f => f !== v)].slice(0, 10)));
      fillFcList();
    };

    const close = () => root.classList.remove('tc-open');
    root.querySelector('.tc-launch').onclick = () => { root.classList.add('tc-open'); ta.focus(); };
    root.querySelector('.tc-back').onclick = close;
    $('close').onclick = close;
    $('clear').onclick = () => {
      if (running) return;
      ta.value = ''; out.innerHTML = ''; prog.textContent = ''; results = []; ITEMS.clear(); clearState();
    };
    $('csv').onclick = exportCsv;
    runBtn.onclick = () => run();
    $('paste').onclick = async () => {
      try {
        const text = await navigator.clipboard.readText();
        ta.value = ta.value.trim() ? ta.value.trimEnd() + '\n' + text : text;
        ta.focus();
      } catch {
        prog.textContent = 'Clipboard blocked by browser — allow clipboard access or use Ctrl+V.';
      }
    };
    root.querySelector('.tc-modal').addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && e.ctrlKey && !running) run();
    });

    // resume = saved state from a run that was interrupted by a page change/reload
    async function run(resume = null) {
      const ids = resume ? resume.ids : [...new Set(ta.value.split(/[\s,;]+/).filter(Boolean))];
      if (!ids.length) { prog.textContent = 'No IDs found.'; return; }
      if (running) return;

      running = true;
      runBtn.disabled = true;
      out.innerHTML = '';
      const t0 = performance.now();
      const res = resume ? resume.res : new Array(ids.length).fill(null);
      const state = { ids, res, done: false };
      let lastSave = 0;
      const persist = (force) => {
        const now = performance.now();
        if (force || now - lastSave > 1000) { lastSave = now; saveState(state); }
      };
      const setProg = (text, pct) => {
        prog.textContent = text;
        document.title = pct != null ? `(${pct}%) ${baseTitle}` : baseTitle; // visible from other tabs
      };
      persist(true);

      try {
        // Pass 1: fast parallel count (skips totes already counted before an interruption)
        const todo = ids.map((_, i) => i).filter(i => res[i] == null);
        let done = ids.length - todo.length, lastPaint = 0;
        await pool(todo, clampConc(), async (i) => {
          res[i] = await countTote(ids[i]);
          done++;
          persist();
          const now = performance.now();
          if (now - lastPaint > 150 || done === ids.length) {
            lastPaint = now;
            setProg(`Counting ${done}/${ids.length} totes...`, Math.floor(done / ids.length * 100));
          }
        });

        // Pass 2: slowly re-check failed and zero-count totes so throttling can't skew the total
        const recheck = res.map((r, i) => i).filter(i => !res[i].items);
        let vDone = 0;
        await pool(recheck, VERIFY_CONCURRENCY, async (i) => {
          const r = await countTote(ids[i]);
          if (res[i].items == null || (r.items ?? 0) > res[i].items) res[i] = r;
          persist();
          setProg(`Verifying ${++vDone}/${recheck.length} failed/empty totes...`, 99);
        });

        state.done = true;
        persist(true);
        results = res;
        render();
        setProg(`Done in ${((performance.now() - t0) / 1000).toFixed(1)}s${resume ? ' (resumed)' : ''}.`);
      } catch (e) {
        console.error(e);
        setProg('Something went wrong — check the console.');
      } finally {
        running = false;
        runBtn.disabled = false; // never leave the button stuck
      }
    }

    // On page load: resume an interrupted run, or show the last finished results
    const saved = loadState();
    if (saved && Array.isArray(saved.ids) && Array.isArray(saved.res) && saved.ids.length === saved.res.length) {
      ta.value = saved.ids.join('\n');
      root.classList.add('tc-open');
      if (saved.done) {
        results = saved.res;
        render();
        prog.textContent = 'Showing last results.';
      } else {
        prog.textContent = 'Resuming previous run...';
        run(saved);
      }
    }

    // Show button: open a popup listing the items in that tote
    out.addEventListener('click', e => {
      if (e.target.closest('[data-showall]')) return showAll();
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) return copyResults(copyBtn);
      const btn = e.target.closest('[data-show]');
      if (btn) showContents(btn.getAttribute('data-show'));
    });

    // Make sure item lists are loaded (they're lost on page reload) — re-fetch only missing totes
    async function ensureItems(totes, onProgress) {
      const missing = totes.filter(t => !ITEMS.has(t));
      let done = 0;
      await pool(missing, clampConc(), async t => { await countTote(t); onProgress?.(++done, missing.length); });
    }

    function showContents(tote) { openItemsPopup(`Items in ${tote}`, [tote], true); }
    function showAll() {
      const totes = results.map(r => r.tote);
      // Big batches: don't auto-run thousands of FCResearch lookups; offer a button instead
      openItemsPopup(`All items (${totes.length.toLocaleString()} totes)`, totes, totes.length <= 20);
    }

    async function openItemsPopup(titleText, totes, autoLookup) {
      const multi = totes.length > 1;
      const back = document.createElement('div');
      back.className = 'tc-items-back';
      const box = document.createElement('div');
      box.className = 'tc-items';
      box.innerHTML = `
        <div class="tc-row" style="justify-content:space-between">
          <strong>${escapeHtml(titleText)}</strong>
          <span class="tc-row" style="margin:0">
            <button class="tc-btn" data-lookup style="display:none">Look up ASIN &amp; Price</button>
            <button class="tc-btn" data-export style="display:none">Export CSV</button>
            <button class="tc-btn" data-x>Close</button>
          </span>
        </div>
        <div data-status class="tc-muted">Loading...</div>
        <div data-body></div>`;
      const closeBox = () => { back.remove(); box.remove(); };
      back.onclick = closeBox;
      box.querySelector('[data-x]').onclick = closeBox;
      box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeBox(); } });
      document.body.append(back, box);
      makeMovable(box, box.querySelector('.tc-row'), 'tcWinItems');
      box.querySelector('[data-x]').focus();

      const status = box.querySelector('[data-status]');
      const body = box.querySelector('[data-body]');
      await ensureItems(totes, (d, t) => { status.textContent = `Loading tote contents ${d}/${t}...`; });
      if (!box.isConnected) return;

      // Flatten into one list of rows
      const rows = [];
      let failed = 0;
      for (const t of totes) {
        const list = ITEMS.get(t);
        if (!list) { failed++; continue; }
        for (const it of list) rows.push({ tote: t, ...it, asin: null, price: null });
      }
      if (!rows.length) {
        status.innerHTML = failed ? '<span class="tc-err">Could not load contents.</span>' : 'No items.';
        return;
      }

      const units = rows.reduce((s, it) => s + (Number(it.qty) || 1), 0);
      const baseStatus = `${rows.length.toLocaleString()} line(s) • ${units.toLocaleString()} unit(s)` +
        (failed ? ` • <span class="tc-err">${failed} tote(s) failed to load</span>` : '');
      status.innerHTML = baseStatus;

      // ---- Table with sortable headers ----
      rows.forEach((it, i) => { it.rid = i; it.lk = 'none'; }); // lk: none | pending | done
      const cols = [
        ...(multi ? [['tote', 'Tote']] : []),
        ['lpn', 'LPN'], ['disposition', 'Disposition'], ['subDestination', 'SubDestination'],
        ['qty', 'Qty'], ['title', 'Title'], ['asin', 'ASIN'], ['price', 'Price']
      ];
      const NUMERIC = new Set(['qty', 'price']);
      let sortKey = null, sortDir = 1;
      let cells = []; // rid -> { a, pc }

      const asinText = it => it.lk === 'none' ? '' : it.lk === 'pending' ? '…' : (it.asin ?? '—');
      const priceText = it => it.lk === 'none' ? '' : it.lk === 'pending' ? '…' : (it.price != null ? it.price.toFixed(2) : '—');

      body.innerHTML = `
        <div class="tc-row">
          <input data-filter type="search" placeholder="Filter (any column, e.g. sellable, an LPN, part of a title)..." style="flex:1;min-width:220px;padding:6px 8px;border:1px solid #d1d5db;border-radius:8px">
          <span data-shown class="tc-muted"></span>
        </div>
        <div class="tc-muted" style="margin:4px 0">Click a column header to sort.</div>
        <table class="tc-table">
          <thead><tr>${cols.map(([k, l]) => `<th data-sort="${k}">${l}<span data-arrow></span></th>`).join('')}</tr></thead>
          <tbody></tbody>
          <tfoot><tr><td colspan="${cols.length - 2}"></td><td><strong>Total</strong></td><td data-total></td></tr></tfoot>
        </table>`;
      const tbody = body.querySelector('tbody');

      // Filter: every word must appear somewhere in the row (case-insensitive)
      let terms = [];
      const rowText = it => [it.tote, it.lpn, it.disposition, it.subDestination, it.qty, it.title, it.asin,
        it.price != null ? it.price.toFixed(2) : ''].map(v => String(v ?? '')).join(' ').toLowerCase();
      const visible = () => terms.length ? rows.filter(it => { const t = rowText(it); return terms.every(w => t.includes(w)); }) : rows;
      const shownEl = body.querySelector('[data-shown]');

      const renderBody = () => {
        const vis = visible();
        const visUnits = vis.reduce((s, it) => s + (Number(it.qty) || 1), 0);
        shownEl.textContent = terms.length
          ? `Showing ${vis.length.toLocaleString()} of ${rows.length.toLocaleString()} lines (${visUnits.toLocaleString()} units)`
          : '';
        tbody.innerHTML = vis.length ? vis.map(it => `<tr>
          ${multi ? `<td>${escapeHtml(it.tote)}</td>` : ''}
          <td>${it.lpn ? `<a href="${fcrUrl(it.lpn)}" target="_blank" rel="noopener">${escapeHtml(it.lpn)}</a>` : ''}</td>
          <td>${escapeHtml(it.disposition ?? '')}</td>
          <td>${escapeHtml(it.subDestination ?? '')}</td>
          <td>${escapeHtml(it.qty ?? '')}</td>
          <td>${escapeHtml(it.title ?? '')}</td>
          <td data-asin class="${it.lk === 'done' ? '' : 'tc-muted'}">${escapeHtml(asinText(it))}</td>
          <td data-price class="${it.lk === 'done' ? '' : 'tc-muted'}">${priceText(it)}</td>
        </tr>`).join('') : `<tr><td colspan="${cols.length}" class="tc-muted">No lines match the filter.</td></tr>`;
        cells = [];
        if (vis.length) tbody.querySelectorAll('tr').forEach((tr, i) => {
          cells[vis[i].rid] = { a: tr.querySelector('[data-asin]'), pc: tr.querySelector('[data-price]') };
        });
      };

      const compare = (k) => (x, y) => {
        const a = x[k], b = y[k];
        const aEmpty = a == null || a === '', bEmpty = b == null || b === '';
        if (aEmpty || bEmpty) return aEmpty === bEmpty ? x.rid - y.rid : (aEmpty ? 1 : -1); // blanks always last
        const c = NUMERIC.has(k)
          ? (Number(a) || 0) - (Number(b) || 0)
          : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
        return c * sortDir || x.rid - y.rid; // stable
      };

      body.querySelector('thead').addEventListener('click', e => {
        const th = e.target.closest('[data-sort]');
        if (!th) return;
        const k = th.getAttribute('data-sort');
        sortDir = sortKey === k ? -sortDir : 1;
        sortKey = k;
        rows.sort(compare(k));
        body.querySelectorAll('[data-arrow]').forEach(s => s.textContent = '');
        th.querySelector('[data-arrow]').textContent = sortDir === 1 ? ' ▲' : ' ▼';
        renderBody();
      });

      let filterTimer;
      body.querySelector('[data-filter]').addEventListener('input', e => {
        clearTimeout(filterTimer);
        filterTimer = setTimeout(() => {
          terms = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
          renderBody();
        }, 150);
      });

      renderBody();

      const exportBtn = box.querySelector('[data-export]');
      exportBtn.style.display = '';
      exportBtn.onclick = () => {
        const lines = ['Tote,LPN,Disposition,SubDestination,Quantity,Title,ASIN,Price',
          ...visible().map(it => [it.tote, it.lpn, it.disposition, it.subDestination, it.qty, it.title, it.asin ?? '', it.price ?? ''].map(csvCell).join(','))];
        downloadCsv(lines, multi ? 'superTALLY_items' : `superTALLY_${tote0(totes)}`);
      };

      const lookupBtn = box.querySelector('[data-lookup]');
      const lookup = async () => {
        lookupBtn.disabled = true;
        rows.forEach(it => { if (it.lk !== 'done') it.lk = 'pending'; });
        renderBody();
        const queue = rows.slice(); // fixed order, so sorting mid-lookup can't skip rows
        let done = 0, total = 0, priced = 0, lastPaint = 0;
        await pool(queue, FCR_CONCURRENCY, async (it) => {
          if (!box.isConnected) return; // popup closed: stop working
          const { asin, price } = await fcrLookup(it.lpn);
          it.asin = asin; it.price = price; it.lk = 'done';
          const c = cells[it.rid];
          if (c) {
            c.a.className = c.pc.className = '';
            c.a.textContent = asinText(it);
            c.pc.textContent = priceText(it);
          }
          if (price != null) { total += price * (Number(it.qty) || 1); priced++; }
          done++;
          const now = performance.now();
          if (now - lastPaint > 150 || done === queue.length) {
            lastPaint = now;
            status.innerHTML = `${baseStatus} • looking up ASIN/price ${done.toLocaleString()}/${queue.length.toLocaleString()}`;
          }
        });
        if (!box.isConnected) return;
        body.querySelector('[data-total]').innerHTML = `<strong>${total.toFixed(2)}</strong>`;
        status.innerHTML = `${baseStatus} • ${priced.toLocaleString()}/${rows.length.toLocaleString()} priced` +
          (priced < rows.length ? ' (— = not found in FCResearch)' : '');
        lookupBtn.style.display = 'none';
        if (sortKey === 'asin' || sortKey === 'price') { rows.sort(compare(sortKey)); renderBody(); } // re-sort with real values
      };
      lookupBtn.onclick = lookup;

      if (autoLookup) lookup();
      else {
        lookupBtn.style.display = '';
        lookupBtn.title = `Runs ${rows.length.toLocaleString()} FCResearch lookups`;
      }
    }

    const tote0 = totes => String(totes[0]).replace(/[^\w-]/g, '');

    function downloadCsv(lines, base) {
      const a = document.createElement('a');
      const d = new Date(), p = n => String(n).padStart(2, '0');
      a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' }));
      a.download = `${base}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    }

    // Copy as tab-separated text: pastes into Excel as columns, and into email as a readable list
    async function copyResults(btn) {
      const ok = results.filter(r => r.items != null);
      const total = ok.reduce((s, r) => s + r.items, 0);
      const failed = results.length - ok.length;
      const lines = [
        `${total.toLocaleString()} items in ${ok.length.toLocaleString()} totes` + (failed ? ` (${failed} failed - total is incomplete)` : ''),
        '',
        'Tote\tItems',
        ...results.map(r => `${r.tote}\t${r.items ?? r.status}`),
        `TOTAL\t${total}`
      ];
      const text = lines.join('\n');
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch {
        // Fallback for browsers/pages that block the clipboard API
        const t = document.createElement('textarea');
        t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
        root.querySelector('.tc-modal').appendChild(t);
        t.select();
        try { copied = document.execCommand('copy'); } catch {}
        t.remove();
      }
      const label = btn.textContent;
      btn.textContent = copied ? 'Copied!' : 'Copy failed';
      setTimeout(() => { btn.textContent = label; }, 1500);
    }

    function render() {
      const ok = results.filter(r => r.items != null);
      const failed = results.length - ok.length;
      const total = ok.reduce((s, r) => s + r.items, 0);
      const empty = ok.filter(r => r.items === 0).length;

      const rows = results.map(r => `<tr><td>${escapeHtml(r.tote)}</td><td>${
        r.items != null ? r.items.toLocaleString() : `<span class="tc-err">${escapeHtml(r.status)}</span>`
      }</td><td><button class="tc-btn xs" data-show="${escapeHtml(r.tote)}">Show</button></td></tr>`).join('');

      out.innerHTML = `
        <div class="tc-row" style="justify-content:space-between">
          <div class="tc-total">${total.toLocaleString()} items in ${ok.length.toLocaleString()} totes</div>
          <span class="tc-row" style="margin:0">
            <button class="tc-btn" data-copy>Copy results</button>
            <button class="tc-btn" data-showall>Show All</button>
          </span>
        </div>
        <div class="tc-muted">${empty} empty tote(s)${failed ? ` • <span class="tc-err">${failed} failed — total is incomplete</span>` : ''}</div>
        <table class="tc-table">
          <thead><tr><th>Tote</th><th>Items</th><th>Contents</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`;
    }

    function exportCsv() {
      if (!results.length) { alert('Run the counter first.'); return; }
      const total = results.reduce((s, r) => s + (r.items || 0), 0);
      downloadCsv(['Tote,Items,Status', ...results.map(r => `${csvCell(r.tote)},${r.items ?? ''},${r.status}`), `TOTAL,${total},`], 'superTALLY');
    }
  }
})();
