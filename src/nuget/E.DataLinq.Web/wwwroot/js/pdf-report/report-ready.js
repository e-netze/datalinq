/*
 * PDF report - readiness signal.
 *
 * Sets `data-dl-report-ready="true"` on <html> once the page pipeline has finished,
 * page templates are loaded, fonts are ready and all images inside the pages are
 * loaded (or failed). Automation (e.g. Playwright page.pdf()) waits for it:
 *   await page.waitForSelector('html[data-dl-report-ready]');
 * The signal is always set, at the latest after REPORT_READY_TIMEOUT_MS.
 *
 * Values of the attribute:
 *   "true"  - the report was rendered successfully (also used after the timeout cap).
 *   "error" - the report failed (include select error / HTTP error, pipeline exception,
 *             page template could not be loaded). Set immediately when the error occurs;
 *             data-dl-report-error holds a short reason.
 * window.dataLinqReport mirrors the state:
 *   { status: 'loading'|'ready'|'error'|'timeout', errors: string[], pageCount, readyAt }
 */

const REPORT_READY_TIMEOUT_MS = 30000;
const REPORT_READY_ATTRIBUTE = 'data-dl-report-ready';
const REPORT_ERROR_ATTRIBUTE = 'data-dl-report-error';

window.dataLinqReport = { status: 'loading', errors: [], pageCount: 0, readyAt: null };

/**
 * Marks the report as failed and sets the ready attribute to "error" immediately.
 * @param {string} reason Short description of the failure.
 */
function reportError(reason) {
    const state = window.dataLinqReport;
    state.errors.push(String(reason));
    state.status = 'error';
    state.pageCount = document.querySelectorAll('.page').length;
    state.readyAt = state.readyAt || Date.now();
    document.documentElement.setAttribute(REPORT_ERROR_ATTRIBUTE, state.errors.join('; ').slice(0, 300));
    document.documentElement.setAttribute(REPORT_READY_ATTRIBUTE, 'error');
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

    return new Promise(resolve => {
        const poll = () => isAnimating() ? setTimeout(poll, 50) : resolve();
        poll();
    });
}

/** Resolves after two animation frames (lets pending layout/paint settle). */
function waitForReportFrames() {
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

/** Sets the ready attribute (idempotent). */
function markReportReady(timedOut) {
    if (document.documentElement.hasAttribute(REPORT_READY_ATTRIBUTE)) return;
    const state = window.dataLinqReport;
    state.status = timedOut === true ? 'timeout' : 'ready';
    state.pageCount = document.querySelectorAll('.page').length;
    state.readyAt = Date.now();
    document.documentElement.setAttribute(REPORT_READY_ATTRIBUTE, 'true');
}

/**
 * Marks the report as ready for printing once all asynchronous work has settled.
 * Never throws; failures of individual steps are ignored.
 * @param {Promise<any>[]} [pendingWork] Additional promises to wait for (e.g. template loading).
 * @returns {Promise<void>}
 */
function signalReportReady(pendingWork) {
    const safe = (fn) => { try { return Promise.resolve(fn()).catch(() => { }); } catch { return Promise.resolve(); } };

    const work = Promise.all((pendingWork || []).map(p => safe(() => p)))
        .then(() => safe(() => document.fonts && document.fonts.ready))
        .then(() => safe(waitForReportImages))
        .then(() => safe(waitForReportCharts))
        .then(() => safe(waitForReportFrames));

    const timeout = new Promise(resolve => setTimeout(() => resolve(true), REPORT_READY_TIMEOUT_MS));

    return Promise.race([work.then(() => false), timeout]).then(markReportReady, markReportReady);
}

// Fallback: onpageloaded is not fired when an include fails; still signal (after the cap)
// so automation does not hang forever.
window.addEventListener('load', () => setTimeout(() => markReportReady(true), REPORT_READY_TIMEOUT_MS));