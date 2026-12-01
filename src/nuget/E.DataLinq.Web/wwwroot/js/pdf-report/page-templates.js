/*
 * PDF report - page templates.
 *
 * Loads per-page templates referenced via the `datalinq-pdfreport-template` attribute.
 */

/**
 * Groups pages by template name so each template is only requested once, then
 * loads and appends every template.
 * @returns {Promise<void[]>} Settles when all templates have been applied.
 */
function initializeTemplateLoader() {
    const pagesByTemplate = new Map();

    document.querySelectorAll('.page').forEach(page => {
        const templateName = page.getAttribute('datalinq-pdfreport-template');
        if (!templateName) return;

        if (!pagesByTemplate.has(templateName)) {
            pagesByTemplate.set(templateName, []);
        }

        pagesByTemplate.get(templateName).push(page);
    });

    return Promise.all([...pagesByTemplate].map(([templateName, pages]) => makeTemplateRequest(pages, templateName)));
}

/**
 * Fetches a template and appends a copy of it to every given page (asynchronous).
 * Template draggables are moved to the start of the page and their widths resolved.
 * @param {HTMLElement[]} pagesArray Pages that use the template.
 * @param {string} templateName Name of the template to load via dataLinq.getTemplate.
 * @returns {Promise<void>} Settles when the template has been applied (never rejects).
 */
function makeTemplateRequest(pagesArray, templateName) {
    return dataLinq.getTemplate(templateName).then(function (data) {
            // getTemplate yields undefined when the response contains no .page (e.g. select error)
            if (data === undefined) throw new Error('template response contains no page');
        pagesArray.forEach(function (page) {
            const $content = typeof data === 'string' ? $($.parseHTML(data, document, true)) : $(data);
            $(page).append($content);

            // Template draggables are absolutely positioned relative to their static
            // position; move them to the start of the page so they are not pushed
            // below the (now flowing) page content.
            $content.filter('.element').get().reverse().forEach(el => page.prepend(el));

            resolveDraggableWidths(page);
        });
    }).catch(function (error) {
        console.error(`Error loading template "${templateName}":`, error);
        reportError(`template "${templateName}" failed: ${error && error.message || error}`);
    });
}
