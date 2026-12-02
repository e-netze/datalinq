/*
 * PDF report - auto download.
 *
 * DLH.PrintPDF opens the report with ?_autoDownload=true so the PDF is generated
 * and downloaded automatically, then the tab closes itself.
 * Runs at script load (not on 'onpageloaded').
 */

const urlParams = new URLSearchParams(window.location.search);

// PDF reports restore their own view (zoom + page) instead of the live preview's
// pixel-based scroll restore, which breaks once the zoom level differs.
window.__datalinqPdfRestoresView = urlParams.get('_autoDownload') !== 'true';
if (urlParams.get('_autoDownload') === 'true') {
    document.body.style.opacity = '0';

    // report-ready.js is loaded after this script, so wait for its final-state event
    // (no start delay: "ready" already includes fonts, images, charts and layout).
    const whenReportFinal = () => new Promise(resolve => {
        const isFinal = () => window.dataLinqReport && window.dataLinqReport.status !== 'loading';
        if (isFinal()) return resolve();
        window.addEventListener('datalinq-report-final', function onFinal() {
            if (!isFinal()) return;
            window.removeEventListener('datalinq-report-final', onFinal);
            resolve();
        });
    });

    whenReportFinal().then(async () => {
        const state = window.dataLinqReport;
        if (state.status !== 'ready') {
            // An incomplete report must not be exported; keep the window open and show why.
            document.body.style.opacity = '1';
            const box = document.createElement('div');
            box.setAttribute('data-dl-autodownload-error', state.status);
            box.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:16px;background:#fdecea;color:#b71c1c;font-family:sans-serif;border-bottom:2px solid #b71c1c;';
            box.textContent = 'PDF download not started: the report could not be completed (' + state.status + ')' +
                (state.errors.length ? ': ' + state.errors.join('; ') : '') + '.';
            document.body.prepend(box);
            // Embedded invisibly by DLH.PrintPDF's button: tell the parent so the user sees the failure.
            if (window.parent !== window) {
                window.parent.postMessage({ type: 'pdfDownloadFailed', status: state.status, errors: state.errors }, '*');
            }
            return;
        }

        await downloadPDFMethod();

        window.close();

        setTimeout(() => {
            document.body.innerHTML = '<div style="display:flex;justify-content:center;align-items:center;height:100vh;font-family:sans-serif;">PDF download started. You can close this window.</div>';
            document.body.style.opacity = '1';
        }, AUTO_DOWNLOAD_CLOSE_DELAY);
    });
}
