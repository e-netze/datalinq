/*
 * PDF report - readiness signal.
 *
 * Sets `data-dl-report-ready="true"` on <html> once the page pipeline has finished,
 * page templates are loaded, fonts are ready and all images inside the pages are
 * loaded (or failed). Automation (e.g. Playwright page.pdf()) waits for it:
 *   await page.waitForSelector('html[data-dl-report-ready]');
 * The signal is always set, at the latest after the loading cap plus the settle waits.
 *
 * Two phases:
 *   1. Loading (until onpageloaded + pipeline + page templates): depends on the query time,
 *      capped by REPORT_READY_TIMEOUT_MS (default 120s, measured from navigation start).
 *      Override with ?_readyTimeout=<seconds> or window.DATALINQ_REPORT_READY_TIMEOUT_MS
 *      (the URL parameter wins). When hit, the value is "timeout".
 *   2. Settle (fonts, images, charts, frames): every wait is capped separately
 *      (REPORT_SETTLE_WAIT_MS, default 10s, window.DATALINQ_REPORT_SETTLE_TIMEOUT_MS).
 *      A wait that exceeds its cap is only a warning; the report still becomes "true".
 *
 * Values of the attribute (final states, they are never changed afterwards except that a
 * later hard failure may still switch "timeout" to "error"; "true" is never set before
 * onpageloaded and the pipeline have run; an error after "true", e.g. a failing ticker/refresh
 * include, leaves "true" unchanged and is only listed in window.dataLinqReport.lateErrors/warnings):
 *   "true"    - the report was rendered successfully (window.dataLinqReport.warnings may
 *               list settle waits that were abandoned, e.g. a font that never loads).
 *   "error"   - the report failed (include select error / HTTP error, pipeline exception,
 *               page template could not be loaded). Set immediately when the error occurs;
 *               data-dl-report-error holds a short reason.
 *   "timeout" - the loading cap was hit (content not complete); data-dl-report-error and
 *               errors name what was still pending (loading / templates).
 * window.dataLinqReport mirrors the state:
 *   { status: 'loading'|'ready'|'error'|'timeout', errors: string[], warnings: string[], pageCount, readyAt }
 */

const REPORT_READY_ATTRIBUTE = 'data-dl-report-ready';
const REPORT_ERROR_ATTRIBUTE = 'data-dl-report-error';
const REPORT_WARNING_ATTRIBUTE = 'data-dl-report-warning';

function readReportTimeoutMs(urlSeconds, globalMs, defaultMs) {
    const fromUrl = parseFloat(urlSeconds);
    if (fromUrl > 0) return fromUrl * 1000;
    const fromGlobal = Number(globalMs);
    return fromGlobal > 0 ? fromGlobal : defaultMs;
}

// Default 120s: mass rendering against slow databases under parallel load needs a generous cap;
// callers that need less pass ?_readyTimeout or apply their own timeout.
const REPORT_READY_TIMEOUT_MS = readReportTimeoutMs(
    new URLSearchParams(window.location.search).get('_readyTimeout'), window.DATALINQ_REPORT_READY_TIMEOUT_MS, 120000);
const REPORT_SETTLE_WAIT_MS = readReportTimeoutMs(null, window.DATALINQ_REPORT_SETTLE_TIMEOUT_MS, 10000);

window.dataLinqReport = { status: 'loading', errors: [], warnings: [], pageCount: 0, readyAt: null };

/** Tells listeners (auto-download.js) that the status changed to a final state. */
function notifyReportFinal() {
    window.dispatchEvent(new CustomEvent('datalinq-report-final'));
}
let reportPipelineStarted = false;

/** Records a non-fatal problem (abandoned settle wait). */
function reportWarning(reason) {
    const state = window.dataLinqReport;
    state.warnings.push(String(reason));
    document.documentElement.setAttribute(REPORT_WARNING_ATTRIBUTE, state.warnings.join('; ').slice(0, 300));
}

/**
 * Resolves when the promise settles or after REPORT_SETTLE_WAIT_MS, whichever is first;
 * in the latter case a warning is recorded.
 * @param {Promise<any>} promise
 * @param {string} what Name used in the warning; may be a function returning the text.
 */
function capSettleWait(promise, what) {
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            reportWarning(`${typeof what === 'function' ? what() : what} still pending after ${REPORT_SETTLE_WAIT_MS}ms`);
            resolve(true);
        }, REPORT_SETTLE_WAIT_MS);
        promise.then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); });
    });
}

/**
 * Marks the report as failed and sets the ready attribute to "error" immediately.
 * @param {string} reason Short description of the failure.
 */
function reportError(reason) {
    const state = window.dataLinqReport;
    if (state.status === 'ready') {
        // "true" is final: a late failure (ticker/refresh include) is only recorded
        console.error('PDF report: error after ready ignored for the ready state:', reason);
        (state.lateErrors = state.lateErrors || []).push(String(reason));
        reportWarning('late error after ready: ' + reason);
        return;
    }
    state.errors.push(String(reason));
    state.status = 'error';
    state.pageCount = document.querySelectorAll('.page').length;
    state.readyAt = state.readyAt || Date.now();
    document.documentElement.setAttribute(REPORT_ERROR_ATTRIBUTE, state.errors.join('; ').slice(0, 300));
    document.documentElement.setAttribute(REPORT_READY_ATTRIBUTE, 'error');
    notifyReportFinal();
}

if (window.dataLinq && dataLinq.events) {
    dataLinq.events.on('onincludeerror', function (channel, sender, args) {
        reportError('include failed: ' + ((args && args.message) || 'unknown error'));
    });
}

/**
 * Resolves when every <img> inside the pages is loaded or has failed.
 * @returns {Promise<void>}
 */
function waitForReportImages() {
    const images = [...document.querySelectorAll('.pages-container img')];
    return Promise.all(images.map(img => img.complete
        ? Promise.resolve()
        : new Promise(resolve => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
        })));
}

let reportFontsAbandoned = false;
let reportImagesAbandoned = false;

/**
 * Waits (each wait capped) for web fonts and images of the pages, so the pipeline measures
 * final heights. Lazy images are made eager first: below the fold they would never load.
 * @returns {Promise<void>}
 */
function waitForReportAssets() {
    document.querySelectorAll('.pages-container img[loading="lazy"]').forEach(img => { img.loading = 'eager'; });
    // layout first: fonts only start loading when text using them is laid out
    void document.body.offsetHeight;
    const safe = (fn) => { try { return Promise.resolve(fn()).catch(() => { }); } catch { return Promise.resolve(); } };
    return capSettleWait(safe(() => document.fonts && document.fonts.ready), 'fonts')
        .then(timedOut => { reportFontsAbandoned = !!timedOut; })
        .then(() => capSettleWait(safe(waitForReportImages), reportPendingImagesText))
        .then(timedOut => { reportImagesAbandoned = !!timedOut; });
}

function reportPendingImagesText() {
    return `images (${[...document.querySelectorAll('.pages-container img')].filter(i => !i.complete).length})`;
}

/**
 * Resolves when no Chart.js chart inside the pages is animating any more
 * (Chart.js 3+/animator and 2.x `chart.animating`), polled until the timeout cap.
 * @returns {Promise<void>}
 */
function waitForReportCharts() {
    const isAnimating = () => [...document.querySelectorAll('.pages-container .datalinq-chart')].some(el => {
        const chart = window.jQuery && window.jQuery(el).data('datalinq-chartobject');
        if (!chart) return false;
        try {
            if (chart.animating === true) return true;
            return !!(window.Chart && window.Chart.animator && window.Chart.animator.running(chart));
        } catch { return false; }
    });

    const deadline = Date.now() + REPORT_SETTLE_WAIT_MS;
    return new Promise(resolve => {
        const poll = () => isAnimating() && Date.now() < deadline ? setTimeout(poll, 50) : resolve();
        poll();
    });
}

/** Resolves after two animation frames (lets pending layout/paint settle). */
function waitForReportFrames() {
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

/** Sets the ready attribute to "true" (idempotent, never overrides a final state). */
function markReportReady() {
    if (document.documentElement.hasAttribute(REPORT_READY_ATTRIBUTE)) return;
    const state = window.dataLinqReport;
    state.status = 'ready';
    state.pageCount = document.querySelectorAll('.page').length;
    state.readyAt = Date.now();
    document.documentElement.setAttribute(REPORT_READY_ATTRIBUTE, 'true');
    notifyReportFinal();
}

/**
 * Sets the ready attribute to "timeout" (idempotent) when the loading cap was hit.
 * @param {string} pending What was still pending (loading, templates).
 */
function markReportTimeout(pending) {
    if (document.documentElement.hasAttribute(REPORT_READY_ATTRIBUTE)) return;
    const state = window.dataLinqReport;
    state.errors.push(`timeout after ${REPORT_READY_TIMEOUT_MS}ms, still pending: ${pending}`);
    state.status = 'timeout';
    state.pageCount = document.querySelectorAll('.page').length;
    state.readyAt = Date.now();
    document.documentElement.setAttribute(REPORT_ERROR_ATTRIBUTE, state.errors.join('; ').slice(0, 300));
    document.documentElement.setAttribute(REPORT_READY_ATTRIBUTE, 'timeout');
    notifyReportFinal();
}

/**
 * Marks the report as ready for printing once all asynchronous work has settled.
 * Called after onpageloaded and the pagination pipeline have run.
 * Never throws; failures of individual steps are ignored.
 * @param {Promise<any>[]} [pendingWork] Additional promises to wait for (e.g. template loading).
 * @returns {Promise<void>}
 */
function signalReportReady(pendingWork) {
    if (document.documentElement.hasAttribute(REPORT_READY_ATTRIBUTE)) return Promise.resolve();
    reportPipelineStarted = true;

    const safe = (fn) => { try { return Promise.resolve(fn()).catch(() => { }); } catch { return Promise.resolve(); } };

    const templates = Promise.all((pendingWork || []).map(p => safe(() => p))).then(() => false);
    const remaining = Math.max(0, REPORT_READY_TIMEOUT_MS - performance.now());
    const loadCap = new Promise(resolve => setTimeout(() => resolve(true), remaining));

    return Promise.race([templates, loadCap]).then(timedOut => {
        if (timedOut) return markReportTimeout('templates');

        // layout first: fonts only start loading when text using them is laid out
        void document.body.offsetHeight;
        // waits already abandoned before the pipeline (see waitForReportAssets) are not repeated
        return (reportFontsAbandoned ? Promise.resolve() : capSettleWait(safe(() => document.fonts && document.fonts.ready), 'fonts'))
            .then(() => reportImagesAbandoned ? Promise.resolve() : capSettleWait(safe(waitForReportImages), reportPendingImagesText))
            .then(() => capSettleWait(safe(waitForReportCharts), 'charts'))
            .then(() => capSettleWait(safe(waitForReportFrames), 'animation frames'))
            .then(markReportReady);
    }).catch(markReportReady);
}

// Loading cap: onpageloaded is not fired when the query is slower than the cap (or an include fails).
window.addEventListener('load', () => setTimeout(() => {
    if (!reportPipelineStarted) markReportTimeout('loading (query/includes did not finish)');
}, Math.max(0, REPORT_READY_TIMEOUT_MS - performance.now())));

