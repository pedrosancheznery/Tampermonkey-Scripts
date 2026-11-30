// ==UserScript==
// @name         Amazon Sold By & Price Label Checker
// @namespace    HOU3
// @version      1.0
// @description  Displays a badge if the linked Amazon product is Sold by Amazon and priced over $299.
// @match        https://qi-fcresearch-na.corp.amazon.com/HOU3/*
// @grant        GM_xmlhttpRequest
// @connect      amazon.com
// @connect      www.amazon.com
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// ==/UserScript==

(function() {
    'use strict';

    // Create or update the badge next to the Title link
    function setBadge(targetElement, text, bgColor) {
        let badge = targetElement.querySelector('.tm-status-badge');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'tm-status-badge';
            badge.style.cssText = `
                display: inline-block;
                margin-left: 10px;
                padding: 3px 8px;
                font-size: 12px;
                font-weight: bold;
                color: #ffffff;
                border-radius: 4px;
                vertical-align: middle;
            `;
            targetElement.appendChild(badge);
        }
        badge.textContent = text;
        badge.style.backgroundColor = bgColor;
    }

    // Parse the fetched Amazon HTML page
    function analyzeAmazonPage(htmlText, titleCell) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlText, 'text/html');

        // 0. Check if Amazon returned a CAPTCHA / Bot block page
        if (doc.title.toLowerCase().includes('robot check') || htmlText.includes('api-services-support@amazon.com')) {
            setBadge(titleCell, '⚠ Blocked by Amazon CAPTCHA', '#d9534f');
            return;
        }

        // 1. Check "Sold by Amazon" across multiple possible Amazon buybox layouts
        const buyboxText = (
            doc.querySelector('#desktop_buybox')?.textContent ||
            doc.querySelector('#tabular-buybox')?.textContent ||
            doc.querySelector('#merchant-info')?.textContent ||
            doc.querySelector('#fulfillerInfoFeature_feature_div')?.textContent ||
            ''
        ).replace(/\s+/g, ' ').toLowerCase();

        const isSoldByAmazon =
            buyboxText.includes('sold by: amazon.com') ||
            buyboxText.includes('sold by amazon.com') ||
            buyboxText.includes('shipper / seller amazon.com');

        // 2. Check Price > $299 across multiple possible price containers
        let price = 0;

        // First check hidden input value if present (very reliable on modern pages)
        const hiddenPriceInput = doc.querySelector('#twister-plus-price-data-price');
        if (hiddenPriceInput && hiddenPriceInput.value) {
            price = parseFloat(hiddenPriceInput.value);
        }

        // Fallback to visible/offscreen price elements
        if (!price || isNaN(price)) {
            const priceEl =
                doc.querySelector('#corePriceDisplay_desktop_feature_div .a-price .a-offscreen') ||
                doc.querySelector('#corePrice_feature_div .a-price .a-offscreen') ||
                doc.querySelector('.a-price .a-offscreen') ||
                doc.querySelector('#price_inside_buybox') ||
                doc.querySelector('#priceblock_ourprice');

            if (priceEl) {
                const numericString = priceEl.textContent.replace(/[^0-9.]/g, '');
                price = parseFloat(numericString);
            }
        }

        // 3. Evaluate and update the badge
        if (isSoldByAmazon && price > 299) {
            setBadge(titleCell, `✔ Sold by Amazon ($${price.toFixed(2)})`, '#007600');
        } else {
            // Show exact reason why it didn't match so you can verify accuracy
            const sellerStatus = isSoldByAmazon ? 'Amazon' : '3P / Unavailable';
            const priceStatus = price > 0 ? `$${price.toFixed(2)}` : 'No Price';
            setBadge(titleCell, `✖ ${sellerStatus} | ${priceStatus}`, '#555555');
        }
    }

    // Scan the page for any unprocessed product sections
    function scanForProductTables() {
        const productSections = document.querySelectorAll('div[data-section-type="product"]');

        productSections.forEach(section => {
            const rows = section.querySelectorAll('table.a-keyvalue tr');
            for (const row of rows) {
                const th = row.querySelector('th');
                if (th && th.textContent.trim() === 'Title') {
                    const td = row.querySelector('td');
                    const link = td?.querySelector('a');

                    if (!link || !link.href || link.dataset.tmChecked === 'true') {
                        break;
                    }

                    link.dataset.tmChecked = 'true';
                    setBadge(td, '⏳ Checking...', '#e67e22');

                    GM_xmlhttpRequest({
                        method: 'GET',
                        url: link.href,
                        headers: {
                            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                            'Accept-Language': 'en-US,en;q=0.9'
                        },
                        onload: function(response) {
                            if (response.status === 200) {
                                analyzeAmazonPage(response.responseText, td);
                            } else {
                                setBadge(td, `⚠ HTTP Error ${response.status}`, '#d9534f');
                            }
                        },
                        onerror: function() {
                            setBadge(td, '⚠ Request Failed', '#d9534f');
                        }
                    });
                    break;
                }
            }
        });
    }

    const observer = new MutationObserver(() => {
        scanForProductTables();
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });

    scanForProductTables();
})();
