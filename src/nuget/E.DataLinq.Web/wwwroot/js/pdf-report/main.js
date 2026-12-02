/*
 * PDF report - entry point.
 *
 * Waits until the DataLinq core client-side logic has finished rendering the
 * report, then wires up the download button and runs the page-building pipeline.
 * Must be loaded after all other pdf-report scripts (see config.js).
 */

// datalinq.js fires onpageloaded again after every later include update (refresh, ticker, filter
// change). The pipeline is not idempotent (it would duplicate pages, page numbers, templates and
// navigators), and re-paginating would need the pristine unsplit DOM, so it runs only once.
// Limitation: a later include refresh only updates the include content in place; continuation
// pages created by splitting are not re-calculated.
let pdfReportPipelineDone = false;
// Set when the pipeline has finished (editing scripts wait for it, see onPdfEditingPageLoaded).
let pdfReportPipelineFinished = false;

dataLinq.events.on('onpageloaded', async function () {
    if (pdfReportPipelineDone) return;
    pdfReportPipelineDone = true;

    // On-page "Download PDF" button (rendered next to the report).
    const downloadBtn = document.getElementById('downloadBtn');
    if (downloadBtn) {
        downloadBtn.addEventListener('click', onDownloadButtonClick);
    }

    let templatesLoaded = Promise.resolve();
    let templatesTimedOut = false;
    try {
        // Templates are fetched up front (in parallel to the assets) so pagination can reserve their space.
        templatesLoaded = fetchPageTemplates();
        // Measuring needs final heights: wait (capped) for web fonts and images first.
        await waitForReportAssets();
        const remainingMs = Math.max(0, REPORT_READY_TIMEOUT_MS - performance.now());
        let templateTimer;
        const TEMPLATES_TIMEOUT = Symbol('templatesTimeout');
        const result = await Promise.race([templatesLoaded, new Promise(resolve => { templateTimer = setTimeout(() => resolve(TEMPLATES_TIMEOUT), remainingMs); })]);
        clearTimeout(templateTimer);
        templatesTimedOut = result === TEMPLATES_TIMEOUT;
        const templates = templatesTimedOut ? new Map() : result;
        // Templates are in: the loading cap (see report-ready.js) must no longer end the report as "timeout"
        // while the pipeline works on them.
        if (!templatesTimedOut) reportPipelineStarted = true;
        // Templates still pending at the loading cap: paginate without them. The report must end as "timeout";
        // the pending request could complete during the pagination and would otherwise win the race in signalReportReady.
        await waitForTemplateImages(templates);
        // Pagination pipeline (order matters): flatten finished includes, split
        // overflowing content across pages (with room for the templates), insert the
        // per-page templates, then number pages.
        resolveDraggableWidths();
        unwrapFinishedIncludes();
        // Manual page breaks first: draggables are positioned relative to the page they
        // end up on after the break (that is what the editing mode shows as well).
        applyManualPageBreaks();
        if (isPdfReportEditingMode()) {
            limitTableRowsForEditing();
        } else {
            stackDraggablesOnDynamicPages();
        }
        reserveTemplateMargins(templates);
        splitAllTables();
        applyPageTemplates(templates);
        addPageNumbers();
        addDateTime();
        initializePageNavigator();
    } catch (error) {
        console.error('PDF report pipeline failed:', error);
        reportError('pipeline exception: ' + (error && error.message || error));
    } finally {
        pdfReportPipelineFinished = true;
        // add-elements.js (editing mode) decorates the finished pages
        document.dispatchEvent(new CustomEvent('datalinq-pdf:pipeline-done'));
        // A timed-out template fetch must end as "timeout", never "true" (see above).
        if (templatesTimedOut) markReportTimeout('templates');
        else signalReportReady([templatesLoaded]);
    }
});
