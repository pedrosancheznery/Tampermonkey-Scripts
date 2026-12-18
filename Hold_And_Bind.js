// ==UserScript==
// @name         Hold and Bind
// @namespace    http://tampermonkey.net/
// @version      1.0.1
// @description  Execute Pack&Hold and, if it fails, attempt to bind
// @author       Pedro Sanchez (pefsanch)
// @match        https://frost-prod-jlb-iad.iad.proxy.amazon.com/packnhold/create*
// @match        https://frost-prod.na.aftx.amazonoperations.app/packnhold/create*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        GM_addStyle
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

        // Add CSS for the new table
    GM_addStyle(`
#sumDisplay {
    bottom: 85px;
}
#sumDetail {
    bottom: 130px;
}
    `)

    const regex = /quantity of (\d+) for bins (tscage\d+|ts[A-Za-z0-9]+) for Destination (\w+)/;
    const errorMessageSelector = '#errorMessage';
    const storageKey = 'totalNumberOfBins';
    const successMessageSelector = '#successMessage';
    const displayElementId = 'sumDisplay';
    const displayDetails = 'sumDetail';
    let aggregatedData = {};
    let errorProcessed = false; // Flag to track if error has been processed

    function showTotalSum() {
        let currentTotal = GM_getValue(storageKey, 0);
        console.log(`Current Total for Bins: ${currentTotal}`);

        let displayElement = document.getElementById(displayElementId) || createDisplayElement(displayElementId);
        displayElement.textContent = `Total Bins Submitted: ${currentTotal}`;
    }

    function createDisplayElement(id) {
        const displayElement = document.createElement('div');
        displayElement.id = id;
        displayElement.style.position = 'fixed';
        //displayElement.style.bottom = '30px';
        displayElement.style.right = '10px';
        displayElement.style.background = '#f9f9f9';
        displayElement.style.padding = '10px';
        displayElement.style.border = '1px solid #ccc';
        displayElement.style.zIndex = '9999';
        document.body.appendChild(displayElement);
        return displayElement;
    }

    function showDetail() {
        let displayElement = document.getElementById(displayDetails) || createDisplayElement(displayDetails);

        displayElement.innerHTML = `<table>
            <tr><td>Liquidation -> </td><td>${aggregatedData.LIQUIDATE || 0}</td></tr>
            <tr><td>Donation -> </td><td>${aggregatedData.DONATECOGS || 0}</td></tr>
            <tr><td>Removal -> </td><td>${aggregatedData.REMOVELIQ || 0}</td></tr>
            <tr><td>Other -> </td><td>${aggregatedData['Other'] || 0}</td></tr>
        </table>`;
    }

    function handleSuccessMessage(message) {
        const match = message.match(regex);
        if (match) {
            const numberToAdd = parseInt(match[1], 10);
            const destinationPortion = match[3];
            if (!isNaN(numberToAdd)) {
                errorProcessed = false; // Reset error processed flag on new success message
                updateData(destinationPortion, numberToAdd);
            }
        } else {
            console.info(`No match from '${message}'`);
        }
    }

    function handleErrorMessage() {
        const errorMessageElement = document.querySelector(errorMessageSelector);
        if (errorMessageElement && errorMessageElement.offsetWidth > 0 && errorMessageElement.offsetHeight > 0) {
            // Check if the error message is visible
            if (!errorProcessed) {
                const numberToAdd = 1; // Increment by 1 for each error detected
                updateData('Other', numberToAdd); // Update the 'Other' category
                errorProcessed = true; // Mark error as processed
            }
        }
    }

    function updateData(destinationPortion, numberToAdd) {
        let currentTotal = GM_getValue(storageKey, 0);
        currentTotal += numberToAdd;
        GM_setValue(storageKey, currentTotal);

        if (aggregatedData[destinationPortion]) {
            aggregatedData[destinationPortion] += numberToAdd;
        } else {
            aggregatedData[destinationPortion] = numberToAdd;
        }
        showTotalSum(); // Update the on-screen display
        showDetail(); // Update the detail display
    }

    function setupObserver() {
        const successNode = document.querySelector(successMessageSelector);
        if (successNode) {
            const observer = new MutationObserver(mutations => {
                mutations.forEach(mutation => {
                    if (mutation.type === 'characterData' || mutation.type === 'childList') {
                        handleSuccessMessage(successNode.textContent);
                    }
                });
            });

            const config = {
                childList: true,
                subtree: true,
                characterData: true
            };
            observer.observe(successNode, config);
            console.log(`Observing changes to element: ${successMessageSelector}`);
        }

        // Regularly check for the error message visibility
        setInterval(handleErrorMessage, 1000);
    }

    function addButton() {
        const button = document.createElement('button');
        button.innerHTML = 'Erase GM Data';
        button.id = 'erase-gm-data-button';

        button.style.position = 'fixed';
        button.style.top = '50px';
        button.style.right = '10px';
        button.style.zIndex = '999999';
        button.style.padding = '5px 10px';
        button.style.background = '#f44336';
        button.style.color = 'white';
        button.style.border = 'none';
        button.style.borderRadius = '4px';
        button.style.cursor = 'pointer';

        document.body.appendChild(button);
        button.addEventListener('click', eraseData);
    }

    function eraseData() {
        if (confirm('Are you sure you want to erase all script data? This cannot be undone.')) {
            GM_deleteValue(storageKey);
            GM_listValues(names => {
                names.forEach(name => {
                    GM_deleteValue(name);
                });
                alert('All script data has been erased.');
            });
            showTotalSum();
        }
    }

    showTotalSum();
    window.addEventListener('load', addButton);
    setTimeout(setupObserver, 500);

})();
