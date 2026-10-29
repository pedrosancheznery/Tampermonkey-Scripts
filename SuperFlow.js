
// ==UserScript==
// @name         SuperFLOW
// @namespace    HOU3
// @version      3.2.1
// @description  Easily rapid flow containers into another container and view failures.
// @author       MCLAJUST
// @match        https://sortcenter-menu-na.amazon.com/containerization/flow
// @downloadURL   https://tamarin.aces.amazon.dev/scripts/superflow/install.user.js
// @updateURL     https://tamarin.aces.amazon.dev/scripts/superflow/install.user.js
// @require      https://code.jquery.com/jquery-3.4.0.min.js
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        unsafeWindow
// @connect      tx-b-hierarchy-iad.iad.proxy.amazon.com
// @connect      tx-b-hierarchy.na.aftx.amazonoperations.app
// ==/UserScript==

(function () {
    'use strict';

    const gmXhr = (typeof GM_xmlhttpRequest !== 'undefined') ? GM_xmlhttpRequest
                : (typeof GM !== 'undefined' && GM.xmlHttpRequest) ? GM.xmlHttpRequest
                : null;

    const _win = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
    const $ = (typeof jQuery !== 'undefined') ? jQuery
            : (_win.jQuery) ? _win.jQuery
            : null;
    if (!$) { console.error('[SuperFLOW] jQuery not found — ensure @require loaded.'); return; }
    $.noConflict();
    if ($('#tf_superFlow').length) return;

    const VERSION = '3.2.1';
    const UNBIND_HOST = 'https://tx-b-hierarchy-iad.iad.proxy.amazon.com';
    const MOVE_URL = 'https://sortcenter-menu-na.amazon.com/containerization/backend/moveContainer';

    const LIMITS = {
        INPUT_MAX_LENGTH: 500000, CONTAINER_ID_MIN: 3, CONTAINER_ID_MAX: 50,
        REQUEST_TIMEOUT: 30000, LIVE_LOG_MAX_LINES: 50, LARGE_BATCH_CONFIRM: 100,
        RETRY_DELAY_MS: 1000, RATE_LIMIT_BACKOFF: 5000,
    };

    const DEFAULTS = { DELAY: 250, MAX_RETRIES: 3, MAX_ERRORS: 5, WIDTH: '400px' };

    const KEYS = {
        delay:'tf_delay', retries:'tf_maxRetries', errors:'tf_maxConsecutiveErrors',
        dst:'tf_dst', moveList:'tf_moveList', theme:'sf_theme', collapsed:'sf_collapsed',
        width:'sf_width', unbindLogin:'sf_unbind_login', unbindWh:'sf_unbind_warehouse',
    };

    const FAILURE_KEYWORDS = ['sfmismatch','error','fail','invalid','unrecognizedcontainer','notfound'];

    const THEMES = {
        dark: {
            '--sf-bg-primary':'#1a1d23','--sf-bg-secondary':'#22262e','--sf-bg-tertiary':'#2a2f38',
            '--sf-bg-input':'#2a2f38','--sf-border':'#3a3f4a','--sf-border-focus':'#4a9eff',
            '--sf-text-primary':'#e8eaed','--sf-text-secondary':'#c8ccd2','--sf-text-muted':'#6b7280',
            '--sf-accent':'#4a9eff','--sf-accent-hover':'#3a8eef',
            '--sf-success':'#4ade80','--sf-warning':'#fbbf24','--sf-danger':'#f87171','--sf-danger-hover':'#ef4444',
            '--sf-shadow':'rgba(0,0,0,0.4)',
            '--sf-tab-active-bg':'#4a9eff','--sf-tab-active-text':'#fff','--sf-tab-bg':'#2a2f38','--sf-tab-text':'#9aa0a6',
            '--sf-progress-bg':'#2a2f38','--sf-scrollbar-thumb':'#3a3f4a','--sf-scrollbar-track':'#22262e',
            '--sf-log-info':'#d1d5db',
        },
        light: {
            '--sf-bg-primary':'#ffffff','--sf-bg-secondary':'#f3f4f6','--sf-bg-tertiary':'#e5e7eb',
            '--sf-bg-input':'#ffffff','--sf-border':'#d1d5db','--sf-border-focus':'#3b82f6',
            '--sf-text-primary':'#1f2937','--sf-text-secondary':'#4b5563','--sf-text-muted':'#9ca3af',
            '--sf-accent':'#3b82f6','--sf-accent-hover':'#2563eb',
            '--sf-success':'#16a34a','--sf-warning':'#d97706','--sf-danger':'#dc2626','--sf-danger-hover':'#b91c1c',
            '--sf-shadow':'rgba(0,0,0,0.1)',
            '--sf-tab-active-bg':'#3b82f6','--sf-tab-active-text':'#fff','--sf-tab-bg':'#e5e7eb','--sf-tab-text':'#6b7280',
            '--sf-progress-bg':'#e5e7eb','--sf-scrollbar-thumb':'#d1d5db','--sf-scrollbar-track':'#f3f4f6',
            '--sf-log-info':'#374151',
        }
    };

    const VALIDATION_COLORS = {
        success: { bg:'color-mix(in srgb,var(--sf-success) 15%,var(--sf-bg-primary))', text:'var(--sf-success)' },
        warning: { bg:'color-mix(in srgb,var(--sf-warning) 15%,var(--sf-bg-primary))', text:'var(--sf-warning)' },
        error:   { bg:'color-mix(in srgb,var(--sf-danger) 15%,var(--sf-bg-primary))',  text:'var(--sf-danger)' },
    };

    let tf_processing = false, tf_stopRequested = false, tf_paused = false, tf_clearPending = false;
    let idx = 0, successCount = 0, failureCount = 0, consecutiveErrors = 0;
    let target = '', containers = [], failedContainers = [], startTime = null;
    let unbindProcessing = false, unbindStopRequested = false;
    let currentTheme = localStorage.getItem(KEYS.theme) || 'dark';
    let isCollapsed  = localStorage.getItem(KEYS.collapsed) === 'true';
    let delayMs              = parseInt(localStorage.getItem(KEYS.delay))   || DEFAULTS.DELAY;
    let maxRetries           = parseInt(localStorage.getItem(KEYS.retries)) || DEFAULTS.MAX_RETRIES;
    let maxConsecutiveErrors = parseInt(localStorage.getItem(KEYS.errors))  || DEFAULTS.MAX_ERRORS;

    function el(tag, opts = {}) {
        const e = document.createElement(tag);
        if (opts.cls) e.className = opts.cls;
        if (opts.text) e.textContent = opts.text;
        if (opts.html) e.innerHTML = opts.html;
        if (opts.type) e.type = opts.type;
        if (opts.title) e.title = opts.title;
        if (opts.placeholder) e.placeholder = opts.placeholder;
        if (opts.attrs) for (const [k,v] of Object.entries(opts.attrs)) e.setAttribute(k,v);
        if (opts.on) for (const [ev,fn] of Object.entries(opts.on)) e.addEventListener(ev,fn);
        if (opts.kids) e.append(...opts.kids);
        return e;
    }

    function makeSettingInput(key, min, max, currentVal) {
        const input = el('input', { type:'number', attrs:{ min, max, value:currentVal } });
        input.addEventListener('input', () => {
            const v = parseInt(input.value);
            if (!isNaN(v) && v >= min && v <= max) localStorage.setItem(key, v);
        });
        return input;
    }

    function isValidContainerId(id) {
        if (!id || typeof id !== 'string') return false;
        const t = id.trim();
        return t.length >= LIMITS.CONTAINER_ID_MIN && t.length <= LIMITS.CONTAINER_ID_MAX && !/\s/.test(t);
    }

    function sanitizeContainerList(raw) {
        return [...new Set(raw.split('\n').map(i => i.trim()).filter(Boolean).filter(isValidContainerId))];
    }

    function formatTime(ms) {
        if (!ms || ms <= 0) return '0s';
        const s = Math.floor(ms/1000), m = Math.floor(s/60), h = Math.floor(m/60);
        if (h > 0) return `${h}h ${m%60}m`;
        if (m > 0) return `${m}m ${s%60}s`;
        return `${s}s`;
    }

    function getTimeEstimate() {
        if (!startTime || idx === 0) return 'Calculating...';
        return formatTime((containers.length - idx) * ((Date.now() - startTime) / idx));
    }

    function getStatistics() {
        const total = containers.length, processed = successCount + failureCount;
        const pct = total > 0 ? ((processed/total)*100).toFixed(1) : 0;
        return `\n═══════════════════════════════════════\n  STATISTICS\n═══════════════════════════════════════\nProgress: ${processed}/${total} (${pct}%)\n  Success: ${successCount}\n  Failed: ${failureCount}\n  Est. Remaining: ${getTimeEstimate()}\n═══════════════════════════════════════`;
    }

    function isFailureStatus(s) { return FAILURE_KEYWORDS.some(k => s.toLowerCase().includes(k)); }
    function isRateLimitError(xhr) { return xhr.status === 429 || xhr.status === 503; }

    function isBackendError(text) {
        if (!text || typeof text !== 'string') return false;
        const lower = text.toLowerCase();
        return lower.includes('backend error') || lower.includes('backenderror') || lower.includes('backened error');
    }

    function getCsrfToken() {
        const c = document.cookie.match(/anti-csrftoken-a2z=([^;]+)/);
        if (c) return c[1];
        const m = document.querySelector('meta[name="anti-csrftoken-a2z"]');
        if (m) return m.getAttribute('content');
        const i = document.querySelector('input[name="anti-csrftoken-a2z"]');
        return i ? i.value : null;
    }

    function retryAjaxWithBackoff(options, retriesLeft = maxRetries, attempt = 1) {
        const csrf = getCsrfToken();
        if (csrf) { options.headers = options.headers || {}; options.headers['anti-csrftoken-a2z'] = csrf; }
        return new Promise((resolve, reject) => {
            $.ajax({ ...options,
                success(data, ts, xhr) { consecutiveErrors = 0; resolve({ data, ts, xhr }); },
                error(xhr, ts, err) {
                    if (retriesLeft > 0) {
                        const bo = isRateLimitError(xhr)
                            ? LIMITS.RATE_LIMIT_BACKOFF * attempt
                            : LIMITS.RETRY_DELAY_MS * Math.pow(2, maxRetries - retriesLeft);
                        logStatus(`  Attempt ${attempt} failed (${xhr.status}). Retrying in ${bo}ms...`);
                        setTimeout(() => retryAjaxWithBackoff(options, retriesLeft-1, attempt+1).then(resolve).catch(reject), bo);
                    } else { consecutiveErrors++; reject({ xhr, ts, err }); }
                }
            });
        });
    }


    // ── Stylesheet ──
    const styleEl = document.createElement('style');
    styleEl.textContent = `
#tf_superFlow *,#tf_superFlow *::before,#tf_superFlow *::after{box-sizing:border-box;margin:0;padding:0}
#tf_superFlow{font-family:'Segoe UI',-apple-system,BlinkMacSystemFont,sans-serif;line-height:1.45}
#tf_superFlow input,#tf_superFlow textarea,#tf_superFlow select{width:100%;padding:9px 12px;border:1px solid var(--sf-border);border-radius:7px;background:var(--sf-bg-input);color:var(--sf-text-primary);font-size:14px;transition:border-color .2s,box-shadow .2s;outline:none}
#tf_superFlow input:focus,#tf_superFlow textarea:focus{border-color:var(--sf-border-focus);box-shadow:0 0 0 2px color-mix(in srgb,var(--sf-border-focus) 20%,transparent)}
#tf_superFlow textarea{font-family:'Cascadia Code','Fira Code','Consolas',monospace;font-size:12.5px;resize:vertical;line-height:1.5}
#tf_superFlow button{border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:13px;transition:all .15s ease;outline:none;display:inline-flex;align-items:center;justify-content:center;gap:4px}
#tf_superFlow button:hover:not(:disabled){filter:brightness(1.08);transform:translateY(-1px)}
#tf_superFlow button:active:not(:disabled){transform:translateY(0);filter:brightness(.95)}
#tf_superFlow button:disabled{opacity:.4;cursor:not-allowed;transform:none;filter:none}
.sf-btn-accent{background:var(--sf-accent);color:#fff}
.sf-btn-warning{background:var(--sf-warning);color:#fff}
.sf-btn-danger{background:var(--sf-danger);color:#fff}
.sf-btn-success{background:var(--sf-success);color:#fff}
.sf-btn-muted{background:var(--sf-bg-tertiary);color:var(--sf-text-secondary)}
.sf-btn-ghost{background:none;color:var(--sf-text-muted)}
.sf-btn-icon{width:28px;height:28px;padding:0;font-size:14px;background:var(--sf-bg-tertiary);color:var(--sf-text-secondary);border-radius:6px;line-height:1}
.sf-btn-icon:hover{background:var(--sf-border);color:var(--sf-text-primary)}
.sf-tab-bar{display:flex;gap:3px;margin-bottom:10px;background:var(--sf-bg-tertiary);border-radius:8px;padding:3px}
.sf-tab-btn{flex:1;padding:7px 0;font-size:12.5px;font-weight:600;border-radius:6px;background:transparent;color:var(--sf-tab-text);transition:all .2s}
.sf-tab-btn.active{background:var(--sf-tab-active-bg);color:var(--sf-tab-active-text);box-shadow:0 1px 3px var(--sf-shadow)}
.sf-tab-btn:hover:not(.active){color:var(--sf-text-primary);background:var(--sf-bg-secondary)}
.sf-tab-panel{display:none}
.sf-tab-panel.active{display:flex;flex-direction:column;gap:8px}
.sf-progress-wrap{width:100%;height:10px;background:var(--sf-progress-bg);border-radius:5px;overflow:hidden;margin-top:12px;margin-bottom:14px}
.sf-progress-bar{height:100%;width:0%;border-radius:5px;background:linear-gradient(90deg,var(--sf-accent),var(--sf-success));transition:width .4s ease}
.sf-progress-bar.error{background:linear-gradient(90deg,var(--sf-warning),var(--sf-danger))}
.sf-status-dot{width:9px;height:9px;border-radius:50%;display:inline-block;margin-right:7px;flex-shrink:0}
.sf-status-dot.idle{background:var(--sf-text-muted)}
.sf-status-dot.running{background:var(--sf-accent);animation:sf-pulse 1.5s infinite}
.sf-status-dot.paused{background:var(--sf-warning)}
.sf-status-dot.error{background:var(--sf-danger)}
.sf-status-dot.completed{background:var(--sf-success)}
@keyframes sf-pulse{0%,100%{opacity:1}50%{opacity:.4}}
.sf-log-output,.sf-live-log{font-family:'Cascadia Code','Fira Code','Consolas',monospace;font-size:11.5px;white-space:pre-wrap;overflow-y:auto;padding:8px 10px;line-height:1.55;border:1px solid var(--sf-border);border-radius:7px;background:var(--sf-bg-input)}
.sf-log-output{height:300px}
.sf-live-log{max-height:110px;display:none;cursor:pointer}
.sf-log-output::-webkit-scrollbar,.sf-live-log::-webkit-scrollbar{width:6px}
.sf-log-output::-webkit-scrollbar-track,.sf-live-log::-webkit-scrollbar-track{background:var(--sf-scrollbar-track);border-radius:3px}
.sf-log-output::-webkit-scrollbar-thumb,.sf-live-log::-webkit-scrollbar-thumb{background:var(--sf-scrollbar-thumb);border-radius:3px}
#tf_superFlow textarea::-webkit-scrollbar{width:6px}
#tf_superFlow textarea::-webkit-scrollbar-track{background:var(--sf-scrollbar-track);border-radius:3px}
#tf_superFlow textarea::-webkit-scrollbar-thumb{background:var(--sf-scrollbar-thumb);border-radius:3px}
.sf-live-log-label{font-size:11.5px;font-weight:600;color:var(--sf-text-muted);display:none;cursor:pointer}
.sf-live-log-label:hover{color:var(--sf-accent)}
.sf-resize-handle{position:absolute;bottom:0;right:0;width:16px;height:16px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,var(--sf-text-muted) 50%,var(--sf-text-muted) 55%,transparent 55%,transparent 65%,var(--sf-text-muted) 65%,var(--sf-text-muted) 70%,transparent 70%);opacity:.4;border-radius:0 0 10px 0}
.sf-resize-handle:hover{opacity:.8}
.sf-header{display:flex;align-items:center;justify-content:space-between;padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--sf-border);user-select:none}
.sf-header-left{display:flex;align-items:center;gap:7px}
.sf-header-title{font-size:16px;font-weight:700;letter-spacing:-.3px;background:linear-gradient(135deg,var(--sf-accent),var(--sf-success));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text}
.sf-header-version{font-size:10px;color:var(--sf-text-muted);font-weight:500}
.sf-header-actions{display:flex;gap:4px}
.sf-status-bar{display:flex;align-items:center;font-size:12.5px;font-weight:500;color:var(--sf-text-secondary);padding:5px 0;margin-bottom:6px}
.sf-status-text{flex:1}
.sf-status-stats{font-variant-numeric:tabular-nums}
.sf-body{overflow:hidden;transition:max-height .3s ease,opacity .3s ease}
.sf-body.collapsed{max-height:0!important;opacity:0;pointer-events:none}
.sf-failures-panel{display:none;padding:8px;background:var(--sf-bg-tertiary);border-radius:7px;border:1px solid var(--sf-danger)}
.sf-failures-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
.sf-failures-title{color:var(--sf-danger);font-weight:700;font-size:13px}
.sf-label{font-size:12.5px;font-weight:600;color:var(--sf-text-secondary);display:block}
.sf-validation{font-size:12.5px;padding:6px 10px;border-radius:6px;display:none;font-weight:500}
.sf-btn-row{display:flex;gap:6px}
.sf-btn-row>button{flex:1;padding:14px 10px}
.sf-counter{font-size:11.5px;color:var(--sf-text-muted)}
.sf-info-card{padding:9px 11px;background:var(--sf-bg-tertiary);border-radius:7px;font-size:12px;line-height:1.65}
.sf-info-card-title{font-weight:700;color:var(--sf-text-primary);margin-bottom:3px;font-size:12.5px}
.sf-info-card code{background:var(--sf-bg-secondary);padding:2px 5px;border-radius:4px;font-size:11px}
    `;
    document.head.appendChild(styleEl);

    // ── Main Container ──
    const div = el('div', { attrs:{ id:'tf_superFlow' } });
    Object.assign(div.style, {
        position:'fixed', top:'16px', right:'16px',
        borderRadius:'12px', zIndex:'9999', padding:'14px 16px',
        border:'1px solid var(--sf-border)',
        backgroundColor:'var(--sf-bg-primary)', color:'var(--sf-text-primary)',
        boxShadow:'0 8px 32px var(--sf-shadow)', cursor:'default',
        width: localStorage.getItem(KEYS.width) || DEFAULTS.WIDTH,
        minWidth:'340px', maxWidth:'560px', overflow:'visible',
    });

    // ── Theme ──
    let themeBtn;
    function applyTheme(name) {
        const theme = THEMES[name]; if (!theme) return;
        for (const [k,v] of Object.entries(theme)) div.style.setProperty(k,v);
        currentTheme = name; localStorage.setItem(KEYS.theme, name);
        if (themeBtn) {
            themeBtn.textContent = name === 'dark' ? '☀️' : '🌙';
            themeBtn.title = name === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
        }
    }

    // ── Drag ──
    let isDragging = false, dragOffX = 0, dragOffY = 0;
    const preventDragSelect = e => e.preventDefault();
    div.addEventListener('mousedown', e => {
        if (['INPUT','TEXTAREA','BUTTON','SELECT'].includes(e.target.tagName)) return;
        if (e.target.classList?.contains('sf-resize-handle') || e.target.classList?.contains('sf-live-log') || e.target.classList?.contains('sf-log-output')) return;
        isDragging = true; dragOffX = e.clientX - div.offsetLeft; dragOffY = e.clientY - div.offsetTop;
        document.body.style.userSelect = 'none'; document.addEventListener('selectstart', preventDragSelect);
    });
    document.addEventListener('mousemove', e => {
        if (!isDragging) return;
        div.style.left = (e.clientX - dragOffX) + 'px'; div.style.top = (e.clientY - dragOffY) + 'px';
        div.style.bottom = div.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => {
        if (!isDragging) return; isDragging = false;
        document.body.style.userSelect = ''; document.removeEventListener('selectstart', preventDragSelect);
    });

    // ── Resize ──
    const resizeHandle = el('div', { cls:'sf-resize-handle' });
    let isResizing = false, resizeStartX = 0, resizeStartW = 0;
    const preventResizeSelect = e => e.preventDefault();
    resizeHandle.addEventListener('mousedown', e => {
        e.stopPropagation(); isResizing = true; resizeStartX = e.clientX; resizeStartW = div.offsetWidth;
        document.body.style.userSelect = 'none'; document.addEventListener('selectstart', preventResizeSelect);
    });
    document.addEventListener('mousemove', e => {
        if (!isResizing) return;
        div.style.width = Math.max(340, Math.min(560, resizeStartW + (e.clientX - resizeStartX))) + 'px';
    });
    document.addEventListener('mouseup', () => {
        if (!isResizing) return; isResizing = false;
        localStorage.setItem(KEYS.width, div.style.width);
        document.body.style.userSelect = ''; document.removeEventListener('selectstart', preventResizeSelect);
    });

    // ── Header ──
    const statusDot = el('span', { cls:'sf-status-dot idle' });
    themeBtn = el('button', { type:'button', cls:'sf-btn-icon', title:'Toggle theme',
        on:{ click:() => applyTheme(currentTheme === 'dark' ? 'light' : 'dark') } });
    const collapseBtn = el('button', { type:'button', cls:'sf-btn-icon', text:'—', title:'Minimize' });
    const header = el('div', { cls:'sf-header', kids:[
        el('div', { cls:'sf-header-left', kids:[
            statusDot, el('span', { cls:'sf-header-title', text:'SuperFLOW' }),
            el('span', { cls:'sf-header-version', text:'v'+VERSION }),
        ]}),
        el('div', { cls:'sf-header-actions', kids:[themeBtn, collapseBtn] }),
    ]});
    header.style.cursor = 'move';

    // ── Status Bar + Progress ──
    const statusText = el('span', { cls:'sf-status-text', text:'Idle' });
    const statusStats = el('span', { cls:'sf-status-stats' });
    const statusBar = el('div', { cls:'sf-status-bar', kids:[statusText, statusStats] });
    function setStatus(state, text) {
        statusDot.className = 'sf-status-dot ' + state;
        statusText.textContent = text || state.charAt(0).toUpperCase() + state.slice(1);
    }
    const progressBar = el('div', { cls:'sf-progress-bar' });
    const progressWrap = el('div', { cls:'sf-progress-wrap', kids:[progressBar] });
    progressWrap.style.display = 'none';
    function updateProgress() {
        if (!tf_processing) { progressWrap.style.display = 'none'; return; }
        progressWrap.style.display = 'block';
        const total = containers.length, processed = successCount + failureCount;
        progressBar.style.width = (total > 0 ? (processed/total)*100 : 0) + '%';
        progressBar.classList.toggle('error', failureCount > successCount);
        statusStats.textContent = `${processed}/${total}  ·  ${getTimeEstimate()}`;
    }

    // ── Body + Collapse ──
    const body = el('div', { cls:'sf-body' });
    function toggleCollapse() {
        isCollapsed = !isCollapsed;
        body.classList.toggle('collapsed', isCollapsed);
        statusBar.style.display = isCollapsed ? 'none' : '';
        progressWrap.style.display = isCollapsed || !tf_processing ? 'none' : '';
        collapseBtn.textContent = isCollapsed ? '+' : '—';
        collapseBtn.title = isCollapsed ? 'Expand' : 'Minimize';
        localStorage.setItem(KEYS.collapsed, isCollapsed);
    }
    collapseBtn.onclick = toggleCollapse;

    // ── Tabs ──
    const tabBar = el('div', { cls:'sf-tab-bar' });
    const TAB_DEFS = [{ id:'move', label:'📦 Move' },{ id:'settings', label:'⚙️ Settings' },{ id:'log', label:'📋 Log' }];
    const tabBtns = {}, tabPanels = {};
    let activeTab = 'move';
    TAB_DEFS.forEach(t => {
        const btn = el('button', { type:'button', cls:'sf-tab-btn'+(t.id===activeTab?' active':''), text:t.label,
            on:{ click:() => switchTab(t.id) } });
        tabBar.appendChild(btn); tabBtns[t.id] = btn;
        tabPanels[t.id] = el('div', { cls:'sf-tab-panel'+(t.id===activeTab?' active':'') });
    });
    function switchTab(id) {
        activeTab = id;
        for (const k of Object.keys(tabBtns)) {
            tabBtns[k].classList.toggle('active', k === id);
            tabPanels[k].classList.toggle('active', k === id);
        }
    }

    // ── Log Output + Live Log ──
    const output = el('div', { cls:'sf-log-output' });
    const liveLogLabel = el('div', { cls:'sf-live-log-label', text:'📋 Live Log (click for full log)',
        on:{ click:() => switchTab('log') } });
    const liveLog = el('div', { cls:'sf-live-log', title:'Click to open full log',
        on:{ click:() => switchTab('log') } });
    function showLiveLog(v) {
        liveLog.style.display = v ? 'block' : 'none';
        liveLogLabel.style.display = v ? 'block' : 'none';
    }
    function appendToLiveLog(span) {
        liveLog.appendChild(span.cloneNode(true));
        while (liveLog.childNodes.length > LIMITS.LIVE_LOG_MAX_LINES) liveLog.removeChild(liveLog.firstChild);
        liveLog.scrollTop = liveLog.scrollHeight;
    }
    function logStatus(msg, type = 'info') {
        const ts = new Date().toLocaleTimeString();
        const prefix = { error:'✗', success:'✓', warning:'!', info:'·' }[type] || '·';
        const colorVar = { success:'--sf-success', error:'--sf-danger', warning:'--sf-warning' }[type] || '--sf-log-info';
        const span = el('span', { text:`[${ts}] ${prefix} ${msg}\n` });
        span.style.color = `var(${colorVar})`;
        output.appendChild(span); output.scrollTop = output.scrollHeight;
        if (tf_processing || unbindProcessing) appendToLiveLog(span);
    }


    // ── Validation (with color-coded destination input) ──
    const containerCount = el('div', { cls:'sf-counter', text:'0 containers' });
    const validationMsg = el('div', { cls:'sf-validation' });
    function getValidationState(dst, rawList) {
        if (!dst) return { ok:false, msg:'Enter a destination container', type:'warning', count:0, diff:0 };
        if (!isValidContainerId(dst)) return { ok:false, msg:'Invalid destination format', type:'error', count:0, diff:0 };
        if (!rawList) return { ok:false, msg:'Add at least one container', type:'warning', count:0, diff:0 };
        const sanitized = sanitizeContainerList(rawList);
        const diff = rawList.split('\n').filter(Boolean).length - sanitized.length;
        if (sanitized.length === 0) return { ok:false, msg:'No valid containers', type:'error', count:0, diff };
        if (sanitized.includes(dst)) return { ok:false, msg:"Destination can't be in move list", type:'error', count:sanitized.length, diff };
        return { ok:true, msg:`Ready — ${sanitized.length} container${sanitized.length>1?'s':''}`, type:'success', count:sanitized.length, diff };
    }
    function renderValidation() {
        const state = getValidationState(inputDst.value.trim(), inputMoveList.value.trim());
        submitBtn.disabled = tf_processing || !state.ok;
        containerCount.textContent = `${state.count} container${state.count!==1?'s':''}` + (state.diff>0 ? ` (${state.diff} removed)` : '');
        validationMsg.textContent = state.msg; validationMsg.style.display = 'block';
        const colors = VALIDATION_COLORS[state.type] || {};
        validationMsg.style.background = colors.bg || ''; validationMsg.style.color = colors.text || '';
        // ── Color-coded destination input ──
        const dst = inputDst.value.trim();
        if (!dst) {
            inputDst.style.borderColor = '';
            inputDst.style.boxShadow = '';
        } else if (isValidContainerId(dst)) {
            inputDst.style.borderColor = 'var(--sf-success)';
            inputDst.style.boxShadow = '0 0 0 2px color-mix(in srgb, var(--sf-success) 20%, transparent)';
        } else {
            inputDst.style.borderColor = 'var(--sf-danger)';
            inputDst.style.boxShadow = '0 0 0 2px color-mix(in srgb, var(--sf-danger) 20%, transparent)';
        }
        return state.ok;
    }

    // ── Move Tab Inputs ──
    const inputDst = el('input', { type:'text', placeholder:'Enter destination container ID' });
    inputDst.value = localStorage.getItem(KEYS.dst) || '';
    inputDst.addEventListener('input', () => { localStorage.setItem(KEYS.dst, inputDst.value); renderValidation(); });
    const inputMoveList = el('textarea', { placeholder:'One container per line\nDuplicates removed automatically',
        attrs:{ maxlength:LIMITS.INPUT_MAX_LENGTH, rows:6 } });
    inputMoveList.value = localStorage.getItem(KEYS.moveList) || '';
    inputMoveList.addEventListener('input', () => { localStorage.setItem(KEYS.moveList, inputMoveList.value); renderValidation(); });

    // ── Move Tab Buttons ──
    const submitBtn = el('button', { type:'button', cls:'sf-btn-accent', text:'▶ Start' });
    const pauseResumeBtn = el('button', { type:'button', cls:'sf-btn-warning', text:'⏸ Pause' });
    const stopBtn = el('button', { type:'button', cls:'sf-btn-danger', text:'⏹ Stop' });
    const clearBtn = el('button', { type:'button', cls:'sf-btn-muted', text:'Clear' });
    const helpBtn = el('button', { type:'button', cls:'sf-btn-success', text:'❓ Help' });
    const viewFailuresBtn = el('button', { type:'button', cls:'sf-btn-danger', text:'Failures' });
    const retryFailuresBtn = el('button', { type:'button', cls:'sf-btn-accent', text:'Retry' });
    const unbindFailuresBtn = el('button', { type:'button', cls:'sf-btn-danger', text:'Unbind' });
    pauseResumeBtn.disabled = true; stopBtn.disabled = true; viewFailuresBtn.disabled = true;

    // ── Failures Panel ──
    const failuresTitle = el('span', { cls:'sf-failures-title' });
    const failuresCloseBtn = el('button', { type:'button', cls:'sf-btn-ghost', text:'✕',
        on:{ click:() => { failuresPanel.style.display = 'none'; } } });
    failuresCloseBtn.style.cssText = 'font-size:14px;padding:2px 6px;width:auto;height:auto;';
    const failuresText = el('textarea', { attrs:{ readonly:true, rows:4 } });
    failuresText.style.fontSize = '12px';
    const failuresPanel = el('div', { cls:'sf-failures-panel', kids:[
        el('div', { cls:'sf-failures-header', kids:[failuresTitle, failuresCloseBtn] }),
        failuresText,
        el('div', { cls:'sf-btn-row', kids:[retryFailuresBtn, unbindFailuresBtn] }),
    ]});
    function showFailuresPanel() {
        failuresTitle.textContent = `Failed (${failedContainers.length})`;
        failuresText.value = failedContainers.join('\n'); failuresPanel.style.display = 'block';
    }

    // ── Assemble Move Tab ──
    tabPanels['move'].append(
        el('label', { cls:'sf-label', text:'Destination Container' }), inputDst,
        el('label', { cls:'sf-label', text:'Containers to Move' }), inputMoveList,
        containerCount, validationMsg,
        el('div', { cls:'sf-btn-row', kids:[submitBtn, pauseResumeBtn, stopBtn] }),
        el('div', { cls:'sf-btn-row', kids:[clearBtn, helpBtn, viewFailuresBtn] }),
        liveLogLabel, liveLog, failuresPanel,
    );

    // ── Settings Tab ──
    const delayInput = makeSettingInput(KEYS.delay, 0, 60000, delayMs);
    delayInput.addEventListener('input', () => { const v = parseInt(delayInput.value); if (!isNaN(v) && v >= 0) delayMs = v; });
    const retryInput = makeSettingInput(KEYS.retries, 0, 10, maxRetries);
    retryInput.addEventListener('input', () => { const v = parseInt(retryInput.value); if (!isNaN(v) && v >= 0) maxRetries = v; });
    const errorInput = makeSettingInput(KEYS.errors, 1, 20, maxConsecutiveErrors);
    errorInput.addEventListener('input', () => { const v = parseInt(errorInput.value); if (!isNaN(v) && v >= 1) maxConsecutiveErrors = v; });
    const csrfToken = getCsrfToken();
    const csrfColor = csrfToken ? '--sf-success' : '--sf-warning';
    const csrfMsg = csrfToken ? '✓ Token detected — requests protected' : '⚠ No token — requests unprotected';
    tabPanels['settings'].append(
        el('label', { cls:'sf-label', text:'Delay Between Moves (ms)' }), delayInput,
        el('label', { cls:'sf-label', text:'Max Retries per Container' }), retryInput,
        el('label', { cls:'sf-label', text:'Stop After Consecutive Errors' }), errorInput,
        el('div', { cls:'sf-info-card', html:`<div class="sf-info-card-title">CSRF Protection</div><span style="color:var(${csrfColor});">${csrfMsg}</span>` }),
        el('div', { cls:'sf-info-card', html:'<div class="sf-info-card-title">Keyboard Shortcuts</div><code>Ctrl+Alt+T</code> Focus UI &nbsp;·&nbsp; <code>Ctrl+Alt+S</code> Start/Stop &nbsp;·&nbsp; <code>Ctrl+Alt+P</code> Pause/Resume',
            attrs:{ style:'color:var(--sf-text-secondary)' } }),
    );

    // ── Log Tab ──
    tabPanels['log'].appendChild(output);

    // ── Assemble DOM ──
    body.append(tabBar, ...TAB_DEFS.map(t => tabPanels[t.id]));
    div.append(header, statusBar, progressWrap, body, resizeHandle);
    document.body.appendChild(div);
    applyTheme(currentTheme); renderValidation();
    if (isCollapsed) {
        body.classList.add('collapsed'); statusBar.style.display = 'none';
        collapseBtn.textContent = '+'; collapseBtn.title = 'Expand';
    }

    // ── Keyboard Shortcuts ──
    document.addEventListener('keydown', e => {
        if (!e.ctrlKey || !e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === 't') { e.preventDefault(); div.scrollIntoView({ behavior:'smooth' }); switchTab('move'); inputDst.focus(); }
        if (k === 's') { e.preventDefault(); tf_processing ? stopBtn.click() : submitBtn.click(); }
        if (k === 'p' && tf_processing) { e.preventDefault(); pauseResumeBtn.click(); }
    });

    // ── Button Handlers ──
    clearBtn.onclick = () => {
        if (tf_processing) {
            if (!confirm('Process running. Stop and clear?')) return;
            tf_stopRequested = true; tf_clearPending = true;
            logStatus('Stopped via Clear.', 'warning'); return;
        }
        performClear();
    };
    function performClear() {
        inputMoveList.value = ''; inputDst.value = '';
        output.innerHTML = ''; liveLog.innerHTML = '';
        containerCount.textContent = '0 containers'; validationMsg.style.display = 'none';
        failedContainers = []; failuresPanel.style.display = 'none'; showLiveLog(false);
        [KEYS.moveList, KEYS.dst, KEYS.unbindLogin, KEYS.unbindWh].forEach(k => localStorage.removeItem(k));
        resetUI(); setStatus('idle', 'Idle');
    }
    pauseResumeBtn.onclick = () => {
        if (!tf_processing) return;
        tf_paused = !tf_paused;
        if (tf_paused) {
            pauseResumeBtn.textContent = '▶ Resume'; pauseResumeBtn.className = 'sf-btn-success';
            setStatus('paused', 'Paused'); logStatus('Paused.', 'warning');
        } else {
            pauseResumeBtn.textContent = '⏸ Pause'; pauseResumeBtn.className = 'sf-btn-warning';
            setStatus('running', 'Running'); logStatus('Resumed.', 'info'); processNext();
        }
    };
    stopBtn.onclick = () => {
        if (!tf_processing || !confirm('Stop?')) return;
        tf_stopRequested = true; logStatus('Stop requested.', 'warning');
    };
    helpBtn.onclick = () => {
        const helpContent = `
═══════════════════════════════════════
  SuperFLOW v${VERSION} — Help
═══════════════════════════════════════

Bulk Flows shipments that have been Bound to a destination.
Removes successes for faster reattempts to flow.
Unbinds any failures without having to leave the tool.

HOW TO USE:
  1. Enter a destination container ID (YTO number)
  2. Paste container IDs to move (one per line)
  3. Click ▶ Start to begin processing
  4. Monitor progress via the live log

FEATURES:
  • Batch move containers into a destination
  • Real-time validation with color-coded input
  • Pause / Resume / Stop controls
  • Auto-retry with exponential backoff
  • Consecutive error circuit breaker
  • Failed container tracking with Retry
  • Unbind failed containers via hierarchy API
  • Backend error detection — auto-stops and
    alerts you to reload the Flow application
  • Dark / Light theme toggle
  • Draggable & resizable widget
  • Persistent settings via localStorage

KEYBOARD SHORTCUTS:
  Ctrl+Alt+T  →  Focus SuperFLOW
  Ctrl+Alt+S  →  Start / Stop
  Ctrl+Alt+P  →  Pause / Resume

SETTINGS:
  • Delay (ms) — time between each move
  • Max Retries — retry attempts per container
  • Max Errors — consecutive fails before stop

TIPS:
  • Duplicates are removed automatically
  • Destination cannot be in the move list
  • If you hit a Backend Error, exit and
    reload Flow, then use Retry Failures
  • Use Unbind for containers stuck in a
    failed state after moving

═══════════════════════════════════════`;
        output.innerHTML = '';
        logStatus(helpContent, 'info');
        switchTab('log');
    };
    viewFailuresBtn.onclick = () => {
        if (tf_processing) return;
        if (failedContainers.length === 0) { alert('No failures.'); return; }
        if (failuresPanel.style.display !== 'none') { failuresPanel.style.display = 'none'; return; }
        showFailuresPanel();
    };
    retryFailuresBtn.onclick = () => {
        if (tf_processing) { alert('Already running.'); return; }
        if (failedContainers.length === 0) { alert('No failures.'); return; }
        const dst = inputDst.value.trim();
        if (!dst || !isValidContainerId(dst)) { alert('Enter a valid destination.'); return; }
        if (!confirm(`Retry ${failedContainers.length} container(s)?`)) return;
        inputMoveList.value = failedContainers.join('\n');
        localStorage.setItem(KEYS.moveList, inputMoveList.value);
        failuresPanel.style.display = 'none'; renderValidation(); submitBtn.click();
    };


    // ── Unbind ──
    unbindFailuresBtn.onclick = () => {
        if (unbindProcessing) { unbindStopRequested = true; logStatus('Unbind stop requested.', 'warning'); return; }
        if (failedContainers.length === 0) { alert('No containers to unbind.'); return; }
        if (!gmXhr) {
            logStatus('Unbind unavailable — cross-origin requests not granted.', 'error');
            alert('Unbind requires GM_xmlhttpRequest. Check your @grant settings.'); return;
        }
        if (!confirm(`UNBIND ${failedContainers.length} container(s)?`)) return;
        let empLogin = localStorage.getItem(KEYS.unbindLogin) || '';
        let whId = localStorage.getItem(KEYS.unbindWh) || '';
        if (!empLogin) { empLogin = prompt('Employee Login:'); if (!empLogin?.trim()) { logStatus('Cancelled.', 'error'); return; } empLogin = empLogin.trim(); }
        if (!whId) { whId = prompt('Source Warehouse ID:'); if (!whId?.trim()) { logStatus('Cancelled.', 'error'); return; } whId = whId.trim(); }
        localStorage.setItem(KEYS.unbindLogin, empLogin); localStorage.setItem(KEYS.unbindWh, whId);
        unbindProcessing = true; unbindStopRequested = false;
        unbindFailuresBtn.textContent = '⏹ Stop'; unbindFailuresBtn.className = 'sf-btn-warning';
        retryFailuresBtn.disabled = true; showLiveLog(true);
        const list = [...failedContainers], stillFailed = [];
        let uIdx = 0, uSuccess = 0, uFail = 0;
        const url = UNBIND_HOST + '/unbindContainer';
        logStatus('═══════════════════════════════════════', 'info');
        logStatus('UNBIND — Started', 'info');
        logStatus(`Login: ${empLogin}  |  WH: ${whId}  |  Count: ${list.length}`, 'info');
        logStatus('═══════════════════════════════════════', 'info');
        function next() {
            if (unbindStopRequested) { logStatus(`Unbind stopped. ${uSuccess} ok, ${uFail} failed, ${list.length - uIdx} left.`, 'warning'); done(stillFailed); return; }
            if (uIdx >= list.length) {
                logStatus('═══════════════════════════════════════', 'info');
                logStatus('UNBIND — Done', 'success');
                logStatus(`OK: ${uSuccess}  |  Failed: ${uFail}`, 'info');
                logStatus('═══════════════════════════════════════', 'info');
                done(stillFailed); return;
            }
            const cid = list[uIdx];
            logStatus(`[${uIdx+1}/${list.length}] Unbinding: ${cid}`, 'info');
            gmXhr({
                method:'POST', url,
                headers:{ 'Content-Type':'application/json' },
                data: JSON.stringify({ employeeLogin:empLogin, scannableId:cid, sourceWarehouseId:whId }),
                overrideMimeType:'application/json', timeout: LIMITS.REQUEST_TIMEOUT,
                onload(r) {
                    try {
                        const res = JSON.parse(r.responseText);
                        if (res.message) { logStatus(`[${uIdx+1}/${list.length}] FAILED: ${cid} — ${res.message}`, 'error'); uFail++; stillFailed.push(cid); }
                        else { logStatus(`[${uIdx+1}/${list.length}] UNBOUND: ${cid}`, 'success'); uSuccess++; }
                    } catch {
                        if (r.status >= 200 && r.status < 300) { logStatus(`[${uIdx+1}/${list.length}] UNBOUND: ${cid}`, 'success'); uSuccess++; }
                        else { logStatus(`[${uIdx+1}/${list.length}] FAILED: ${cid} — HTTP ${r.status}`, 'error'); uFail++; stillFailed.push(cid); }
                    }
                    uIdx++; setTimeout(next, delayMs);
                },
                onerror() { logStatus(`[${uIdx+1}/${list.length}] ERROR: ${cid}`, 'error'); uFail++; stillFailed.push(cid); uIdx++; setTimeout(next, delayMs); },
                ontimeout() { logStatus(`[${uIdx+1}/${list.length}] TIMEOUT: ${cid}`, 'error'); uFail++; stillFailed.push(cid); uIdx++; setTimeout(next, delayMs); },
            });
        }
        function done(remaining) {
            unbindProcessing = false; unbindStopRequested = false; failedContainers = remaining;
            unbindFailuresBtn.textContent = 'Unbind'; unbindFailuresBtn.className = 'sf-btn-danger';
            retryFailuresBtn.disabled = false;
            if (failedContainers.length === 0) { logStatus('All unbound!', 'success'); failuresPanel.style.display = 'none'; viewFailuresBtn.disabled = true; showLiveLog(false); }
            else { showFailuresPanel(); setTimeout(() => failuresPanel.scrollIntoView({ behavior:'smooth', block:'nearest' }), 100); }
        }
        next();
    };

    // ── Submit ──
    submitBtn.onclick = async () => {
        if (tf_processing) return;
        if (!renderValidation()) { alert('Fix validation errors first.'); return; }
        const sanitized = sanitizeContainerList(inputMoveList.value);
        if (sanitized.length === 0) { alert('No valid containers.'); return; }
        if (sanitized.length > LIMITS.LARGE_BATCH_CONFIRM) { if (!confirm(`Process ${sanitized.length} containers?`)) return; }
        tf_processing = true; tf_stopRequested = false; tf_paused = false; tf_clearPending = false;
        idx = 0; successCount = 0; failureCount = 0; consecutiveErrors = 0;
        startTime = Date.now(); failedContainers = [];
        target = inputDst.value.trim(); containers = sanitized;
        submitBtn.disabled = true; submitBtn.textContent = '⏳ Running...';
        pauseResumeBtn.disabled = false; pauseResumeBtn.textContent = '⏸ Pause'; pauseResumeBtn.className = 'sf-btn-warning';
        stopBtn.disabled = false; viewFailuresBtn.disabled = true;
        failuresPanel.style.display = 'none';
        inputDst.disabled = true; inputMoveList.disabled = true;
        delayInput.disabled = true; retryInput.disabled = true; errorInput.disabled = true;
        setStatus('running', 'Running'); progressWrap.style.display = 'block'; progressBar.style.width = '0%';
        liveLog.innerHTML = ''; showLiveLog(true); output.innerHTML = '';
        logStatus('═══════════════════════════════════════', 'info');
        logStatus('SuperFLOW — Started', 'info');
        logStatus('═══════════════════════════════════════', 'info');
        logStatus(`Dest: ${target}  |  Count: ${containers.length}`, 'info');
        logStatus(`Delay: ${delayMs}ms  |  Retries: ${maxRetries}  |  CSRF: ${getCsrfToken() ? '✓' : '✗'}`, 'info');
        logStatus('═══════════════════════════════════════', 'info');
        processNext();
    };

    // ── Process Loop (with backend error detection) ──
    async function processNext() {
        if (tf_stopRequested) { logStatus('Stopped.', 'warning'); logStatus(getStatistics(), 'info'); setStatus('idle', 'Stopped'); finalize(); return; }
        if (tf_paused) return;
        if (consecutiveErrors >= maxConsecutiveErrors) {
            logStatus(`CRITICAL: ${consecutiveErrors} consecutive errors — stopping.`, 'error');
            logStatus(getStatistics(), 'info'); setStatus('error', 'Error — Stopped');
            alert(`Stopped: ${consecutiveErrors} consecutive errors.`); finalize(); return;
        }
        if (idx >= containers.length) {
            const elapsed = Date.now() - startTime;
            logStatus('═══════════════════════════════════════', 'info');
            logStatus('Completed!', 'success');
            logStatus(`Time: ${formatTime(elapsed)}`, 'info');
            logStatus(getStatistics(), 'info');
            logStatus('═══════════════════════════════════════', 'info');
            if (failureCount === 0) logStatus('All moved successfully!', 'success');
            else if (successCount === 0) logStatus('All failed.', 'error');
            else logStatus(`Done with ${failureCount} failure(s).`, 'warning');
            setStatus('completed', 'Completed'); finalize(); return;
        }
        const cid = containers[idx];
        logStatus(`[${idx+1}/${containers.length}] ${cid}`, 'info');
        try {
            const result = await retryAjaxWithBackoff({
                type: 'POST', url: MOVE_URL,
                data: JSON.stringify({ containerId: cid, containerScannedTime: Date.now(), destinationContainerId: target, enforceDirectedWorkExistCheck: false, overrideValidation: false, subContainerId: null }),
                contentType: 'application/json', dataType: 'json', timeout: LIMITS.REQUEST_TIMEOUT,
            });
            if (tf_stopRequested) { logStatus('Stopped.', 'warning'); logStatus(getStatistics(), 'info'); setStatus('idle', 'Stopped'); finalize(); return; }
            const msg = result.data?.status || 'Unknown';
            // ── Backend error detection ──
            if (isBackendError(msg)) {
                logStatus(`[${idx+1}/${containers.length}] ✗ ${cid} — ${msg}`, 'error');
                logStatus('═══════════════════════════════════════', 'error');
                logStatus('BACKEND ERROR DETECTED', 'error');
                logStatus('Please EXIT and RELOAD the Flow Application,', 'error');
                logStatus('then use Retry Failures to continue.', 'error');
                logStatus('═══════════════════════════════════════', 'error');
                failureCount++; failedContainers.push(cid);
                for (let r = idx + 1; r < containers.length; r++) failedContainers.push(containers[r]);
                alert('⚠️ Backend Error Detected!\n\nPlease EXIT and RELOAD the Flow Application, then use "Retry Failures" to continue.');
                setStatus('error', 'Backend Error — Reload Required');
                logStatus(getStatistics(), 'info'); finalize(); return;
            }
            if (isFailureStatus(msg)) { logStatus(`[${idx+1}/${containers.length}] ✗ ${cid} — ${msg}`, 'error'); failureCount++; failedContainers.push(cid); }
            else { logStatus(`[${idx+1}/${containers.length}] ✓ ${cid} → ${target}`, 'success'); successCount++; }
        } catch (error) {
            const status = error.xhr?.status || '?';
            const responseText = error.xhr?.responseText || '';
            // ── Backend error detection on HTTP errors ──
            if (isBackendError(responseText)) {
                logStatus(`[${idx+1}/${containers.length}] ✗ ${cid} — Backend Error (HTTP ${status})`, 'error');
                logStatus('═══════════════════════════════════════', 'error');
                logStatus('BACKEND ERROR DETECTED', 'error');
                logStatus('Please EXIT and RELOAD the Flow Application,', 'error');
                logStatus('then use Retry Failures to continue.', 'error');
                logStatus('═══════════════════════════════════════', 'error');
                failureCount++; failedContainers.push(cid);
                for (let r = idx + 1; r < containers.length; r++) failedContainers.push(containers[r]);
                alert('⚠️ Backend Error Detected!\n\nPlease EXIT and RELOAD the Flow Application, then use "Retry Failures" to continue.');
                setStatus('error', 'Backend Error — Reload Required');
                logStatus(getStatistics(), 'info'); finalize(); return;
            }
            logStatus(`[${idx+1}/${containers.length}] ✗ ${cid} — HTTP ${status}`, 'error');
            failureCount++; failedContainers.push(cid);
            if (error.xhr && isRateLimitError(error.xhr)) logStatus('Rate limited — backing off.', 'warning');
        }
        idx++; updateProgress();
        setTimeout(() => { if (!tf_paused && !tf_stopRequested) processNext(); }, delayMs);
    }

    // ── Finalize ──
    function finalize() {
        tf_processing = false; tf_stopRequested = false; tf_paused = false; resetUI();
        if (tf_clearPending) { tf_clearPending = false; performClear(); return; }
        viewFailuresBtn.disabled = failedContainers.length === 0; updateProgress();
        if (failedContainers.length > 0) { switchTab('move'); showFailuresPanel(); setTimeout(() => { failuresPanel.scrollIntoView({ behavior:'smooth', block:'nearest' }); }, 100); }
        else { showLiveLog(false); }
    }

    // ── Reset UI ──
    function resetUI() {
        submitBtn.disabled = false; submitBtn.textContent = '▶ Start';
        pauseResumeBtn.disabled = true; pauseResumeBtn.textContent = '⏸ Pause'; pauseResumeBtn.className = 'sf-btn-warning';
        stopBtn.disabled = true;
        inputDst.disabled = false; inputMoveList.disabled = false;
        delayInput.disabled = false; retryInput.disabled = false; errorInput.disabled = false;
        renderValidation();
    }

    // ── Init Complete ──
    logStatus('SuperFLOW v' + VERSION + ' loaded.', 'success');
    logStatus('═══════════════════════════════════════', 'info');
})();
