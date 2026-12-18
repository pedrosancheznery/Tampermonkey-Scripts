// ==UserScript==
// @name         Hold and Bind
// @namespace    HOU3
// @version      1.0.8
// @description  Enter warehouse and scannable IDs for Pack & Hold
// @author       Pedro Sanchez (pefsanch)
// @match        https://frost-prod-jlb-iad.iad.proxy.amazon.com/packnhold/create*
// @match        https://frost-prod.na.aftx.amazonoperations.app/packnhold/create*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const tableStorageKey = 'holdAndBindToteRows';
    const pendingStorageKey = 'holdAndBindPendingSubmission';
    const emptyToteMessage = 'Could not submit PnH request because : Null / Empty list of Items for Container Id';
    const panel = document.createElement('form');
    panel.id = 'hold-and-bind-id-form';
    panel.style.cssText = [
        'position:fixed',
        'top:50px',
        'right:10px',
        'z-index:999999',
        'display:flex',
        'flex-direction:column',
        'gap:8px',
        'width:260px',
        'max-height:80vh',
        'overflow-y:auto',
        'padding:12px',
        'background:#f9f9f9',
        'border:1px solid #ccc',
        'border-radius:4px',
        'box-shadow:0 2px 8px rgba(0,0,0,.2)',
        'font:14px sans-serif'
    ].join(';');

    function addTextField(id, labelText) {
        const label = document.createElement('label');
        label.textContent = labelText;
        label.style.cssText = 'display:flex;flex-direction:column;gap:4px';

        const input = document.createElement('input');
        input.id = id;
        input.type = 'text';
        input.autocomplete = 'off';
        input.style.cssText = 'box-sizing:border-box;width:100%;padding:6px';
        label.appendChild(input);
        panel.appendChild(label);
        return input;
    }

    const warehouseIdInput = addTextField('hold-and-bind-warehouse-id', 'Warehouse ID');
    const scannableIdInput = addTextField('hold-and-bind-scannable-id', 'Scannable ID');

    const submitButton = document.createElement('button');
    submitButton.type = 'submit';
    submitButton.textContent = 'Done';
    submitButton.style.cssText = 'padding:7px;cursor:pointer';
    panel.appendChild(submitButton);

    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    panel.appendChild(status);

    const tableHeading = document.createElement('strong');
    tableHeading.textContent = 'Tote History';
    panel.appendChild(tableHeading);

    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;font-size:12px';
    const header = document.createElement('thead');
    const headerRow = document.createElement('tr');
    ['Tote ID', 'Warehouse ID', 'Bind Status'].forEach(text => {
        const cell = document.createElement('th');
        cell.textContent = text;
        cell.style.cssText = 'padding:4px;border:1px solid #ccc;text-align:left';
        headerRow.appendChild(cell);
    });
    header.appendChild(headerRow);
    table.appendChild(header);
    const tableBody = document.createElement('tbody');
    table.appendChild(tableBody);
    panel.appendChild(table);

    function readRows() {
        const rows = GM_getValue(tableStorageKey, []);
        return Array.isArray(rows) ? rows : [];
    }

    function renderRows() {
        tableBody.replaceChildren();
        readRows().forEach(({ toteId, warehouseId, bindStatus }) => {
            const row = document.createElement('tr');
            [toteId, warehouseId || '—', bindStatus || 'Not attempted'].forEach(text => {
                const cell = document.createElement('td');
                cell.textContent = text;
                cell.style.cssText = 'padding:4px;border:1px solid #ccc;overflow-wrap:anywhere';
                row.appendChild(cell);
            });
            tableBody.appendChild(row);
        });
    }

    function readMessage(id) {
        return document.getElementById(id)?.textContent.trim() || '';
    }

    function resolvePendingSubmission() {
        const pending = GM_getValue(pendingStorageKey, null);
        if (!pending) return;

        const errorMessage = readMessage('errorMessage');
        const successMessage = readMessage('successMessage');
        const newError = errorMessage && errorMessage !== pending.baselineError;
        const newSuccess = successMessage && successMessage !== pending.baselineSuccess;
        if (!newError && !newSuccess) return;

        let bindStatus;
        if (newError && errorMessage.includes(emptyToteMessage)) {
            bindStatus = 'Skipped — empty tote';
        } else if (newError) {
            bindStatus = 'Pack & Hold failed';
        } else {
            bindStatus = 'Ready to bind';
        }

        const rows = readRows();
        const row = rows.find(item => item.id === pending.rowId);
        if (row) {
            row.bindStatus = bindStatus;
            GM_setValue(tableStorageKey, rows);
            renderRows();
        }
        GM_deleteValue(pendingStorageKey);
        status.textContent = bindStatus === 'Skipped — empty tote'
            ? 'Empty tote detected; binding skipped.'
            : bindStatus;
    }

    const clearButton = document.createElement('button');
    clearButton.type = 'button';
    clearButton.textContent = 'Clear';
    clearButton.style.cssText = 'padding:7px;cursor:pointer';
    clearButton.addEventListener('click', () => {
        GM_setValue(tableStorageKey, []);
        GM_deleteValue(pendingStorageKey);
        renderRows();
        status.textContent = 'Tote history cleared.';
    });
    panel.appendChild(clearButton);

    panel.addEventListener('submit', event => {
        event.preventDefault();
        const scannableId = scannableIdInput.value.trim();
        if (!scannableId) {
            status.textContent = 'Enter a Scannable ID.';
            scannableIdInput.focus();
            return;
        }

        const target = document.getElementById('scannableIds');
        if (!target) {
            status.textContent = 'Could not find the page field: scannableIds.';
            return;
        }

        const pageForm = document.getElementById('submitPnHForm');
        if (!pageForm) {
            status.textContent = 'Could not find the Pack & Hold form.';
            return;
        }

        const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set;
        if (valueSetter) {
            valueSetter.call(target, scannableId);
        } else {
            target.value = scannableId;
        }

        const rows = readRows();
        const rowId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        rows.push({
            id: rowId,
            toteId: scannableId,
            warehouseId: warehouseIdInput.value.trim(),
            bindStatus: 'Waiting for Pack & Hold result'
        });
        GM_setValue(tableStorageKey, rows);
        GM_setValue(pendingStorageKey, {
            rowId,
            baselineError: readMessage('errorMessage'),
            baselineSuccess: readMessage('successMessage')
        });
        renderRows();

        if (typeof window.$ === 'function') {
            window.$(pageForm).submit();
        } else if (typeof pageForm.requestSubmit === 'function') {
            pageForm.requestSubmit();
        } else {
            status.textContent = 'Could not submit the Pack & Hold form.';
            return;
        }

        scannableIdInput.value = '';
        status.textContent = 'Scannable ID submitted.';
    });

    document.body.appendChild(panel);
    renderRows();

    const messageObserver = new MutationObserver(resolvePendingSubmission);
    messageObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    resolvePendingSubmission();
})();
