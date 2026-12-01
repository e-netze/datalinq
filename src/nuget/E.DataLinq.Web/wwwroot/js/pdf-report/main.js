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

dataLinq.events.on('onpageloaded', async function () {
    if (pdfReportPipelineDone) return;
    pdfReportPipelineDone = true;

    // On-page "Download PDF" button (rendered next to the report).
    const downloadBtn = document.getElementById('downloadBtn');
    if (downloadBtn) {
        downloadBtn.addEventListener('click', onDownloadButtonClick);
    }

    let templatesLoaded = Promise.resolve();
    try {
        // Measuring needs final heights: wait (capped) for web fonts and images first.
        await waitForReportAssets();
        // Pagination pipeline (order matters): flatten finished includes, split
        // overflowing content across pages, load per-page templates, then number pages.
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
        splitAllTables();
        templatesLoaded = initializeTemplateLoader();
        addPageNumbers();
        addDateTime();
        initializePageNavigator();
    } catch (error) {
        console.error('PDF report pipeline failed:', error);
        reportError('pipeline exception: ' + (error && error.message || error));
    } finally {
        // add-elements.js (editing mode) decorates the finished pages
        document.dispatchEvent(new CustomEvent('datalinq-pdf:pipeline-done'));
        signalReportReady([templatesLoaded]);
    }
});
