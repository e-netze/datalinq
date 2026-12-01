/*
 * PDF report - readiness signal.
 *
 * Sets `data-dl-report-ready="true"` on <html> once the page pipeline has finished,
 * page templates are loaded, fonts are ready and all images inside the pages are
 * loaded (or failed). Automation (e.g. Playwright page.pdf()) waits for it:
 *   await page.waitForSelector('html[data-dl-report-ready]');
 * The signal is always set, at the latest after REPORT_READY_TIMEOUT_MS.
 */

const REPORT_READY_TIMEOUT_MS = 30000;
const REPORT_READY_ATTRIBUTE = 'data-dl-report-ready';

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
function markReportReady() {
    if (document.documentElement.hasAttribute(REPORT_READY_ATTRIBUTE)) return;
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

    const timeout = new Promise(resolve => setTimeout(resolve, REPORT_READY_TIMEOUT_MS));

    return Promise.race([work, timeout]).then(markReportReady, markReportReady);
}

// Fallback: onpageloaded is not fired when an include fails; still signal (after the cap)
// so automation does not hang forever.
window.addEventListener('load', () => setTimeout(markReportReady, REPORT_READY_TIMEOUT_MS));