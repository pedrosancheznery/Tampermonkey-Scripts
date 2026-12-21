// ==UserScript==
// @name         Hold and Bind
// @namespace    HOU3
// @version      1.0.10
// @description  Enter warehouse and scannable IDs for Pack & Hold
// @author       Pedro Sanchez (pefsanch)
// @downloadURL   https://github.com/pedrosancheznery/Tampermonkey-Scripts/raw/refs/heads/main/Hold_And_Bind.js
// @updateURL     https://github.com/pedrosancheznery/Tampermonkey-Scripts/raw/refs/heads/main/Hold_And_Bind.js
// @match        https://frost-prod-jlb-iad.iad.proxy.amazon.com/packnhold/create*
// @match        https://frost-prod.na.aftx.amazonoperations.app/packnhold/create*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @connect      tx-b-hierarchy-iad.iad.proxy.amazon.com
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const tableStorageKey = 'holdAndBindToteRows';
    const pendingStorageKey = 'holdAndBindPendingSubmission';
    const emptyToteMessage = 'Could not submit PnH request because : Null / Empty list of Items for Container Id';
    const hierarchyApiUrl = 'https://tx-b-hierarchy-iad.iad.proxy.amazon.com';
    const sourceWarehouseId = 'HOU3';
    let activeBindRowId = null;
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

    const warehouseIdInput = addTextField('hold-and-bind-warehouse-id', 'Destination Warehouse ID');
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

    const bindingSummaryHeading = document.createElement('strong');
    bindingSummaryHeading.textContent = 'Binding Summary Response';
    panel.appendChild(bindingSummaryHeading);

    const bindingSummaryOutput = document.createElement('pre');
    bindingSummaryOutput.style.cssText = [
        'margin:0',
        'padding:6px',
        'max-height:180px',
        'overflow:auto',
        'white-space:pre-wrap',
        'overflow-wrap:anywhere',
        'background:#fff',
        'border:1px solid #ccc',
        'font:11px monospace'
    ].join(';');
    bindingSummaryOutput.textContent = 'No response yet.';
    panel.appendChild(bindingSummaryOutput);

    const tableHeading = document.createElement('strong');
    tableHeading.textContent = 'Tote History';
    panel.appendChild(tableHeading);

    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;font-size:12px';
    const header = document.createElement('thead');
    const headerRow = document.createElement('tr');
    ['Tote ID', 'Destination Warehouse ID', 'Bind Status'].forEach(text => {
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
        readRows().forEach(({ toteId, destinationWarehouseId, warehouseId, bindStatus }) => {
            const row = document.createElement('tr');
            [toteId, destinationWarehouseId || warehouseId || '—', bindStatus || 'Not attempted'].forEach(text => {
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

    function updateRowStatus(rowId, bindStatus) {
        const rows = readRows();
        const row = rows.find(item => item.id === rowId);
        if (row) {
            row.bindStatus = bindStatus;
            GM_setValue(tableStorageKey, rows);
            renderRows();
        }
    }

    function postJson(endpoint, payload) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: `${hierarchyApiUrl}/${endpoint}`,
                headers: { 'Content-Type': 'application/json' },
                data: JSON.stringify(payload),
                timeout: 20000,
                onload: response => {
                    if (response.status < 200 || response.status >= 300) {
                        reject(new Error(`${endpoint} returned HTTP ${response.status}.`));
                        return;
                    }
                    try {
                        resolve(JSON.parse(response.responseText));
                    } catch {
                        reject(new Error(`${endpoint} returned invalid JSON.`));
                    }
                },
                onerror: () => reject(new Error(`${endpoint} network request failed.`)),
                ontimeout: () => reject(new Error(`${endpoint} timed out.`))
            });
        });
    }

    function readEmployeeLogin() {
        const userLink = document.querySelector(
            '.nav.navbar-right a[href*="phonetool.amazon.com/users/"]'
        );
        const employeeLogin = userLink?.querySelector('b')?.textContent.trim();
        if (!employeeLogin || !/^[A-Za-z0-9._-]+$/.test(employeeLogin)) {
            throw new Error('Could not read the employee login from the page header.');
        }
        return employeeLogin;
    }

    async function runBindFlow(scannableId, destinationWarehouseId) {
        if (!destinationWarehouseId) {
            throw new Error('Enter a Destination Warehouse ID before submitting Pack & Hold.');
        }

        const container = await postJson('validateContainer', {
            scannableId,
            warehouseId: sourceWarehouseId
        });
        if (
            !container ||
            String(container.scannableId || '') !== scannableId ||
            String(container.warehouseId || '') !== sourceWarehouseId ||
            container.containerId == null
        ) {
            throw new Error('Container validation did not match the submitted tote and warehouse.');
        }

        const bindingSummary = await postJson('getTransshipmentBindingSummary', {
            scannableId,
            warehouseId: sourceWarehouseId
        });
        bindingSummaryOutput.textContent = JSON.stringify(bindingSummary, null, 2);
        status.textContent = 'Binding summary received; sending bind request…';

        return postJson('forceBind', {
            destinationWarehouseId,
            employeeLogin: readEmployeeLogin(),
            scannableId,
            sourceWarehouseId
        });
    }

    async function resolvePendingSubmission() {
        const pending = GM_getValue(pendingStorageKey, null);
        if (!pending) return;

        if (pending.bindStarted) {
            if (activeBindRowId === pending.rowId) return;
            const unknownStatus = 'Bind outcome unknown; verify before retrying';
            updateRowStatus(pending.rowId, unknownStatus);
            GM_deleteValue(pendingStorageKey);
            status.textContent = unknownStatus;
            return;
        }

        const errorMessage = readMessage('errorMessage');
        const successMessage = readMessage('successMessage');
        const newError = errorMessage && errorMessage !== pending.baselineError;
        const newSuccess = successMessage && successMessage !== pending.baselineSuccess;
        if (!newError && !newSuccess) return;

        if (newError && errorMessage.includes(emptyToteMessage)) {
            const bindStatus = 'Skipped — empty tote';
            updateRowStatus(pending.rowId, bindStatus);
            GM_deleteValue(pendingStorageKey);
            status.textContent = 'Empty tote detected; binding skipped.';
            return;
        }

        if (newError) {
            pending.bindStarted = true;
            GM_setValue(pendingStorageKey, pending);
            activeBindRowId = pending.rowId;
            updateRowStatus(pending.rowId, 'Pack & Hold failed; binding in progress');
            status.textContent = 'Pack & Hold failed; starting bind requests…';

            const row = readRows().find(item => item.id === pending.rowId);
            let bindStatus;
            try {
                const result = await runBindFlow(
                    pending.scannableId || row?.toteId,
                    pending.destinationWarehouseId ||
                        pending.warehouseId ||
                        row?.destinationWarehouseId ||
                        row?.warehouseId ||
                        ''
                );
                const requestId = result?.internalRequestId || result?.transferRequestId;
                bindStatus = requestId
                    ? `Bind request sent (${requestId})`
                    : 'Bind request sent';
            } catch (error) {
                bindStatus = `Bind failed: ${error instanceof Error ? error.message : String(error)}`;
            } finally {
                activeBindRowId = null;
            }

            const currentPending = GM_getValue(pendingStorageKey, null);
            if (!currentPending || currentPending.rowId !== pending.rowId) return;
            updateRowStatus(pending.rowId, bindStatus);
            GM_deleteValue(pendingStorageKey);
            status.textContent = bindStatus;
            return;
        }

        const bindStatus = 'Ready to bind';
        updateRowStatus(pending.rowId, bindStatus);
        GM_deleteValue(pendingStorageKey);
        status.textContent = bindStatus;
    }

    const clearButton = document.createElement('button');
    clearButton.type = 'button';
    clearButton.textContent = 'Clear';
    clearButton.style.cssText = 'padding:7px;cursor:pointer';
    clearButton.addEventListener('click', () => {
        GM_setValue(tableStorageKey, []);
        GM_deleteValue(pendingStorageKey);
        bindingSummaryOutput.textContent = 'No response yet.';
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
            destinationWarehouseId: warehouseIdInput.value.trim(),
            bindStatus: 'Waiting for Pack & Hold result'
        });
        GM_setValue(tableStorageKey, rows);
        GM_setValue(pendingStorageKey, {
            rowId,
            scannableId,
            destinationWarehouseId: warehouseIdInput.value.trim(),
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
