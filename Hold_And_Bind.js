// ==UserScript==
// @name         Hold and Bind
// @namespace    HOU3
// @version      1.0.6
// @description  Enter warehouse and scannable IDs for Pack & Hold
// @author       Pedro Sanchez (pefsanch)
// @match        https://frost-prod-jlb-iad.iad.proxy.amazon.com/packnhold/create*
// @match        https://frost-prod.na.aftx.amazonoperations.app/packnhold/create*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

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
        'width:220px',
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

    addTextField('hold-and-bind-warehouse-id', 'Warehouse ID');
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

        const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set;
        if (valueSetter) {
            valueSetter.call(target, scannableId);
        } else {
            target.value = scannableId;
        }

        const pageForm = document.getElementById('submitPnHForm');
        if (!pageForm) {
            status.textContent = 'Could not find the Pack & Hold form.';
            return;
        }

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
})();
