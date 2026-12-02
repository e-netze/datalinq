/*
 * PDF report - page templates.
 *
 * Loads per-page templates referenced via the `datalinq-pdfreport-template` attribute.
 * The pipeline works in three steps (see main.js): fetch the templates before pagination,
 * reserve the space the templates occupy in the margins of dynamic pages, and insert the
 * templates into every page (including the continuation pages) after pagination.
 */

/**
 * Fetches every template referenced by a page once (asynchronous).
 * @returns {Promise<Map<string, string|Element|jQuery>>} Template content by name; failed templates
 *          are reported via reportError and missing from the map. Never rejects.
 */
function fetchPageTemplates() {
    const names = new Set();
    document.querySelectorAll('.page').forEach(page => {
        const templateName = page.getAttribute('datalinq-pdfreport-template');
        if (templateName) names.add(templateName);
    });

    const templates = new Map();
    return Promise.all([...names].map(templateName => Promise.resolve()
        .then(() => dataLinq.getTemplate(templateName))
        .then(function (data) {
            // getTemplate yields undefined when the response contains no .page (e.g. select error)
            if (data === undefined) throw new Error('template response contains no page');
            templates.set(templateName, data);
        }).catch(function (error) {
            console.error(`Error loading template "${templateName}":`, error);
            reportError(`template "${templateName}" failed: ${error && error.message || error}`);
        }))).then(() => templates);
}

/**
 * Inserts a template into a page exactly like the original loader: the template content is appended
 * after the page content (non-draggable content flows after the content), template draggables are
 * moved to the start of the page (absolutely positioned relative to their static position, they must
 * not be pushed below the flowing content) and their widths resolved.
 * @param {HTMLElement} page Target page.
 * @param {string|Element|jQuery} data Template content from fetchPageTemplates.
 * @param {boolean} [measureOnly=false] Temporary insert for measuring: only the draggables, no scripts.
 * @returns {HTMLElement[]} The inserted draggables.
 */
function insertTemplateIntoPage(page, data, measureOnly = false) {
    let $content = typeof data === 'string' ? $($.parseHTML(data, document, !measureOnly)) : (measureOnly ? $(data).clone() : $(data));
    if (measureOnly) $content = $content.filter('.element');

    $(page).append($content);

    const draggables = $content.filter('.element').get();
    draggables.slice().reverse().forEach(el => page.prepend(el));

    // Template draggables are not part of the report source: keep them out of editing (their indexes would collide with the report's).
    if (!measureOnly && isPdfReportEditingMode()) {
        draggables.forEach(el => {
            el.setAttribute('data-dl-template', '');
            el.removeAttribute('data-dl-edit-index');
        });
    }

    resolveDraggableWidths(page);
    return draggables;
}
/**
 * Waits (capped, warning on timeout) until the images inside the template draggables are loaded, so
 * reserveTemplateMargins measures them with their final size (a logo without width/height would be
 * measured as 0 high). The measuring copy is inserted later and finds the images in the cache.
 * @param {Map<string, string|Element|jQuery>} templates Result of fetchPageTemplates.
 * @returns {Promise<void>}
 */
function waitForTemplateImages(templates) {
    const sources = new Set();
    templates.forEach(data => {
        const holder = document.implementation.createHTMLDocument('').body;
        if (typeof data === 'string') holder.innerHTML = data;
        else $(data).each((_, node) => holder.appendChild(node.cloneNode(true)));
        holder.querySelectorAll('.element img[src]').forEach(img => sources.add(img.getAttribute('src')));
    });
    if (!sources.size) return Promise.resolve();

    const pending = [...sources].map(src => new Promise(resolve => {
        const img = new Image();
        img.onload = img.onerror = resolve;
        img.src = src;
    }));
    return capSettleWait(Promise.all(pending), 'template images');
}

/**
 * Measures the template extent of dynamic pages so that continuation pages (created by splitting, where
 * flowing content could run under the template unseen by the author) stay clear of the template.
 * The author's own pages are left untouched.
 * The occupied top/bottom extent of the template is measured (temporarily inserting it) and stored
 * on the wrapper (`data-template-margin-top/bottom`); getDynamicMargins and createContinuationPageWrapper
 * apply it as a minimum, so margins the author already made large enough are unchanged.
 * Only template draggables (.element) are considered; boxes taller than half the page are treated as background and ignored.
 * @param {Map<string, string|Element|jQuery>} templates Result of fetchPageTemplates.
 * @returns {void}
 */
function reserveTemplateMargins(templates) {
    document.querySelectorAll('.page-wrapper.dynamic').forEach(wrapper => {
        const page = wrapper.querySelector('.page');
        const templateName = page && page.getAttribute('datalinq-pdfreport-template');
        if (!templateName || !templates.has(templateName)) return;

        const nodes = insertTemplateIntoPage(page, templates.get(templateName), true);
        const pageRect = page.getBoundingClientRect();
        let top = 0;
        let bottom = 0;

        nodes.forEach(box => {
            const rect = box.getBoundingClientRect();
            if (rect.height <= 0 || rect.height > pageRect.height / 2) return;

            if ((rect.top + rect.bottom) / 2 - pageRect.top < pageRect.height / 2) {
                top = Math.max(top, rect.bottom - pageRect.top);
            } else {
                bottom = Math.max(bottom, pageRect.bottom - rect.top);
            }
        });

        nodes.forEach(node => node.remove());

        if (top > 0) wrapper.setAttribute('data-template-margin-top', Math.ceil(top).toString());
        if (bottom > 0) wrapper.setAttribute('data-template-margin-bottom', Math.ceil(bottom).toString());
    });
}

/**
 * Inserts the fetched templates into every page that references one.
 * @param {Map<string, string|Element|jQuery>} templates Result of fetchPageTemplates.
 * @returns {void}
 */
function applyPageTemplates(templates) {
    document.querySelectorAll('.page').forEach(page => {
        const templateName = page.getAttribute('datalinq-pdfreport-template');
        if (templateName && templates.has(templateName)) insertTemplateIntoPage(page, templates.get(templateName));
    });
}
