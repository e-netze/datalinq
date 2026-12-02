/*
 * PDF report - pagination.
 *
 * Splits content that overflows a dynamic page onto continuation pages (tables
 * are split row by row, other elements are moved). The DOM builders and measuring
 * helpers used here live in pagination-builders.js.
 */

/**
 * Paginates every dynamic page (`.page-wrapper.dynamic`) of the report.
 * @returns {void}
 */
function splitAllTables() {
    const pagesContainer = document.getElementById('pagesContainer');
    if (!pagesContainer) return;

    const originalPageWrappers = Array.from(pagesContainer.querySelectorAll('.page-wrapper.dynamic'));
    originalPageWrappers.forEach(pageWrapper => paginateDynamicPage(pageWrapper, pagesContainer));
}

/**
 * Repeatedly splits a dynamic page while its content overflows, chaining onto each
 * newly created continuation page until nothing overflows (each step must move content; bounded by MAX_PAGINATION_PAGES as a last resort).
 * @param {HTMLElement} startWrapper The `.page-wrapper` to paginate.
 * @param {HTMLElement} pagesContainer The `#pagesContainer` element.
 * @returns {void}
 */
function paginateDynamicPage(startWrapper, pagesContainer) {
    let currentWrapper = startWrapper;
    let pagesAdded = 0;

    while (currentWrapper) {
        if (pagesAdded >= MAX_PAGINATION_PAGES) {
            // remaining content would be lost, so the PDF would be wrong
            const message = `pagination stopped after ${MAX_PAGINATION_PAGES} continuation pages, remaining content was not placed`;
            console.error(message);
            reportError(message);
            return;
        }

        const page = currentWrapper.querySelector('.page');
        if (!page) return;

        const margins = getDynamicMargins(currentWrapper);
        const overflowElement = getFirstOverflowElement(page, margins.defaultMarginBottom);
        if (!overflowElement) return;

        const isFirstContent = Array.from(page.children)
            .find(child => !child.classList.contains('report-ignore')) === overflowElement;

        const isTable = overflowElement.tagName.toLowerCase() === 'table';
        const draggableTable = !isTable && overflowElement.classList.contains('element')
            ? overflowElement.querySelector('table')
            : null;

        let nextWrapper;
        if (isTable) {
            nextWrapper = splitOverflowingTable(overflowElement, page, currentWrapper, pagesContainer, margins);
        } else if (draggableTable) {
            nextWrapper = splitOverflowingTable(draggableTable, page, currentWrapper, pagesContainer, margins, overflowElement);
        } else if (isFirstContent) {
            // Moving the only/first content would just leave an empty page behind:
            // keep it (split lists where possible) and flow the following content on.
            nextWrapper = splitOverflowingList(overflowElement, page, currentWrapper, pagesContainer, margins)
                || moveContentAfterToNextPage(overflowElement, page, currentWrapper, pagesContainer);
        } else {
            nextWrapper = moveOverflowingElementsToNextPage(overflowElement, page, currentWrapper, pagesContainer);
        }

        if (!nextWrapper || nextWrapper === currentWrapper) {
            // no progress (e.g. a single row taller than the page): keep the content as is
            console.warn('pagination: overflowing content could not be moved to a new page');
            reportWarning('overflowing content could not be moved to a new page');
            return;
        }

        pagesAdded++;
        currentWrapper = nextWrapper;
    }
}

/**
 * Returns the first laid-out child whose bottom edge crosses the page's usable area
 * (ignoring `report-ignore` decorations such as spacers, headers and page numbers).
 * @param {HTMLElement} page The page to inspect.
 * @param {number} [bottomMargin=0] Bottom margin in px that is not usable.
 * @returns {HTMLElement|undefined} The overflowing element, if any.
 */
function getFirstOverflowElement(page, bottomMargin = 0) {
    const pageRect = page.getBoundingClientRect();
    const maxBottom = pageRect.top + pageRect.height - bottomMargin;

    return Array.from(page.children)
        .filter(child => !child.classList.contains('report-ignore'))
        .find(child => child.getBoundingClientRect().bottom > maxBottom + 0.5);
}

/**
 * Splits an overflowing table: keeps the rows that fit on the current page and moves
 * the rest (plus any following siblings) onto a continuation page with a repeated header.
 * Falls back to moving the whole table when it cannot be split meaningfully.
 * @param {HTMLTableElement} table The overflowing table.
 * @param {HTMLElement} page The page containing the table.
 * @param {HTMLElement} currentWrapper The `.page-wrapper` of the page.
 * @param {HTMLElement} pagesContainer The `#pagesContainer` element.
 * @param {{defaultMarginTop: number, defaultMarginBottom: number}} margins Page margins (see getDynamicMargins).
 * @param {HTMLElement|null} [container=null] Draggable (.element) holding the table; the continuation
 *        table is then placed into a copy of the draggable (same x, y reset to 0).
 * @returns {HTMLElement} The `.page-wrapper` to continue paginating with (the new continuation
 *          page, or currentWrapper when nothing could be moved).
 */
function splitOverflowingTable(table, page, currentWrapper, pagesContainer, margins, container = null) {
    const pageChild = container || table;
    const isFirstContent = Array.from(page.children)
        .find(child => !child.classList.contains('report-ignore')) === pageChild;

    // Moving the first content would only leave an empty page behind: keep it and flow the rest on.
    const moveWhole = () => isFirstContent
        ? moveContentAfterToNextPage(pageChild, page, currentWrapper, pagesContainer) || currentWrapper
        : moveOverflowingElementsToNextPage(pageChild, page, currentWrapper, pagesContainer);

    // Only the table's own tbodies/rows: rows of nested tables stay inside their cell.
    if (table.tBodies.length === 0) {
        return moveWhole();
    }

    const rows = Array.from(table.tBodies).flatMap(tb => Array.from(tb.rows));
    if (rows.length === 0) {
        return moveWhole();
    }

    const tableStyles = window.getComputedStyle(table);
    const bottomMargin = margins.defaultMarginBottom;

    let thead = table.tHead;
    let headerRow = null;
    let theadHeight = 0;
    let startRowIndex = 0;

    if (thead) {
        theadHeight = thead.getBoundingClientRect().height;
    } else {
        const firstRow = rows[0];
        if (firstRow && Array.from(firstRow.cells).some(cell => cell.tagName === 'TH')) {
            headerRow = firstRow;
            theadHeight = firstRow.getBoundingClientRect().height;
            startRowIndex = 1;
        }
    }

    const dataRows = rows.slice(startRowIndex);
    if (dataRows.length === 0) {
        return moveWhole();
    }

    const rowGap = getRowGap(tableStyles.borderSpacing,
        // Template flow content is added after pagination and not reserved, so templated pages keep the legacy slack.
        currentWrapper.classList.contains('dynamic-use-template') ? undefined : tableStyles.borderCollapse);
    const pageRect = page.getBoundingClientRect();
    const tableTop = table.getBoundingClientRect().top - pageRect.top;
    const captionHeight = table.caption ? table.caption.getBoundingClientRect().height : 0;
    const availableHeight = pageRect.height - tableTop - bottomMargin - theadHeight - captionHeight - rowGap;

    // The first content of a page always keeps at least one row, otherwise moving
    // the table would just leave an empty page behind.
    let rowsInCurrentPage = countRowsThatFit(dataRows, 0, availableHeight, rowGap, isFirstContent ? 1 : 0);

    // The tfoot moves to the last part and must follow a row: when only the tfoot overflows, push the last row too.
    const tfoot = table.tFoot;
    if (tfoot && dataRows.length > 1 && rowsInCurrentPage >= dataRows.length) {
        rowsInCurrentPage = dataRows.length - 1;
    }

    // Only split between rowspan groups. A group starting at the first row is moved to a fresh page,
    // and split inside (see splitRowSpansAt) only if it is already first on its page.
    const blocked = getRowSpanBlockedRows(table);
    let splitInsideGroup = false;
    if (blocked.size > 0 && rowsInCurrentPage > 0 && rowsInCurrentPage < dataRows.length) {
        let n = rowsInCurrentPage;
        while (n > 0 && blocked.has(dataRows[n])) n--;
        if (n > 0) {
            rowsInCurrentPage = n;
        } else if (isFirstContent) {
            splitInsideGroup = true;
        } else {
            rowsInCurrentPage = 0;
        }
    }

    if (rowsInCurrentPage <= 0) {
        return moveOverflowingElementsToNextPage(pageChild, page, currentWrapper, pagesContainer);
    }

    if (rowsInCurrentPage >= dataRows.length) {
        if (isFirstContent) {
            return moveContentAfterToNextPage(pageChild, page, currentWrapper, pagesContainer) || currentWrapper;
        }
        return moveOverflowingElementsToNextPage(pageChild, page, currentWrapper, pagesContainer);
    }

    const lastKeptBottom = dataRows[rowsInCurrentPage - 1].getBoundingClientRect().bottom;
    if (splitInsideGroup) splitRowSpansAt(dataRows[rowsInCurrentPage]);
    const overflowRows = dataRows.slice(rowsInCurrentPage);
    const rowSources = new Map(overflowRows.map(row => [row, row.parentElement]));
    overflowRows.forEach(row => row.remove());

    const nextWrapper = createContinuationPageWrapper(page, currentWrapper);
    const nextPage = nextWrapper.querySelector('.page');

    const repeatHeader = currentWrapper.getAttribute('data-dynamic-repeat-header') !== 'false';
    const continuationTable = createContinuationTable(table, thead, headerRow, overflowRows, repeatHeader, rowSources, tfoot);
    normalizeFirstMovedElement(continuationTable);

    if (container) {
        nextPage.appendChild(createContinuationDraggable(container, table, continuationTable));
        moveFollowingSiblings(container, nextPage, false);
    } else {
        nextPage.appendChild(continuationTable);
        moveFollowingSiblings(table, nextPage);
    }

    insertPageAfter(currentWrapper, nextWrapper, pagesContainer);

    const headerRows = (headerRow && !thead && repeatHeader) ? 1 : 0;
    if (!splitInsideGroup) {
        rebalanceSplitTable(pageChild, table, continuationTable, headerRows, page, bottomMargin, rowGap, lastKeptBottom, dataRows[rowsInCurrentPage - 1], blocked);
    }
    return nextWrapper;
}

/**
 * Moves the overflowing element and every element after it onto a new continuation page.
 * @param {HTMLElement} startElement First element to move.
 * @param {HTMLElement} page The page containing the element.
 * @param {HTMLElement} currentWrapper The `.page-wrapper` of the page.
 * @param {HTMLElement} pagesContainer The `#pagesContainer` element.
 * @returns {HTMLElement} The newly inserted continuation `.page-wrapper`.
 */
function moveOverflowingElementsToNextPage(startElement, page, currentWrapper, pagesContainer) {
    const nextWrapper = createContinuationPageWrapper(page, currentWrapper);
    const nextPage = nextWrapper.querySelector('.page');

    let current = startElement;
    let firstMovedElement = null;

    while (current) {
        const next = current.nextElementSibling;
        nextPage.appendChild(current);

        if (!firstMovedElement) {
            firstMovedElement = current;
        }

        current = next;
    }

    normalizeFirstMovedElement(firstMovedElement);

    insertPageAfter(currentWrapper, nextWrapper, pagesContainer);
    return nextWrapper;
}


/**
 * Keeps an unsplittable first element on its page (it is clipped there) and moves everything
 * after it onto a new continuation page so that no following content is lost.
 * @returns {HTMLElement|null} The new continuation `.page-wrapper`, or null when nothing follows.
 */
function moveContentAfterToNextPage(element, page, currentWrapper, pagesContainer) {
    let next = element.nextElementSibling;
    while (next && next.classList.contains('report-ignore')) {
        next = next.nextElementSibling;
    }
    if (!next) return null;

    return moveOverflowingElementsToNextPage(next, page, currentWrapper, pagesContainer);
}

/**
 * Splits an overflowing first ul/ol per li (keeping ol numbering via the start attribute).
 * @returns {HTMLElement|null} The new continuation `.page-wrapper`, or null when not splittable.
 */
function splitOverflowingList(list, page, currentWrapper, pagesContainer, margins) {
    const tag = list.tagName.toLowerCase();
    if ((tag !== 'ul' && tag !== 'ol') || list.hasAttribute('reversed')) return null;

    const items = Array.from(list.children).filter(child => child.tagName.toLowerCase() === 'li');
    if (items.length < 2 || items.length !== list.children.length) return null;

    const pageRect = page.getBoundingClientRect();
    const maxBottom = pageRect.top + pageRect.height - margins.defaultMarginBottom;

    let keep = 0;
    while (keep < items.length && items[keep].getBoundingClientRect().bottom <= maxBottom + 0.5) keep++;
    keep = Math.max(keep, 1);
    if (keep >= items.length) return null;

    const nextWrapper = createContinuationPageWrapper(page, currentWrapper);
    const nextPage = nextWrapper.querySelector('.page');

    const continuation = list.cloneNode(false);
    continuation.removeAttribute('id');
    if (tag === 'ol') {
        const start = parseInt(list.getAttribute('start'), 10);
        continuation.setAttribute('start', String((isNaN(start) ? 1 : start) + keep));
    }
    items.slice(keep).forEach(item => continuation.appendChild(item));

    nextPage.appendChild(continuation);
    normalizeFirstMovedElement(continuation);
    moveFollowingSiblings(list, nextPage, false);

    insertPageAfter(currentWrapper, nextWrapper, pagesContainer);
    return nextWrapper;
}