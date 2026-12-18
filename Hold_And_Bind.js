// ==UserScript==
// @name         Hold and Bind
// @namespace    HOU3
// @version      1.0.7
// @description  Enter warehouse and scannable IDs for Pack & Hold
// @author       Pedro Sanchez (pefsanch)
// @match        https://frost-prod-jlb-iad.iad.proxy.amazon.com/packnhold/create*
// @match        https://frost-prod.na.aftx.amazonoperations.app/packnhold/create*
// @grant        GM_getValue
// @grant        GM_setValue
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const tableStorageKey = 'holdAndBindToteRows';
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

    const clearButton = document.createElement('button');
    clearButton.type = 'button';
    clearButton.textContent = 'Clear';
    clearButton.style.cssText = 'padding:7px;cursor:pointer';
    clearButton.addEventListener('click', () => {
        GM_setValue(tableStorageKey, []);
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
        rows.push({
            toteId: scannableId,
            warehouseId: warehouseIdInput.value.trim(),
            bindStatus: 'Not attempted'
        });
        GM_setValue(tableStorageKey, rows);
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
})();
