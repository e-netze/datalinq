/*
 * PDF report - pagination builders and measuring helpers.
 *
 * DOM factories for continuation pages/tables/draggables plus small layout
 * measurement helpers used by pagination.js and page-structure.js.
 */

/**
 * Builds an empty continuation page that mirrors the source page's format (orientation,
 * paper size, template, ignored decorations) and re-applies the configured top margin.
 * @param {HTMLElement} sourcePage The `.page` being continued.
 * @param {HTMLElement} sourceWrapper The `.page-wrapper` of the source page.
 * @returns {HTMLElement} The new (not yet inserted) `.page-wrapper`.
 */
function createContinuationPageWrapper(sourcePage, sourceWrapper) {
    const newPageWrapper = document.createElement('div');
    newPageWrapper.className = 'page-wrapper';
    newPageWrapper.setAttribute('data-dl-continuation', 'true');

    if (sourceWrapper.classList.contains('dynamic')) {
        newPageWrapper.classList.add('dynamic');
    }

    if (sourceWrapper.classList.contains('dynamic-use-template')) {
        newPageWrapper.classList.add('dynamic-use-template');
    }

    const margins = getDynamicMargins(sourceWrapper, true, false);
    newPageWrapper.setAttribute('data-dynamic-margin-top', margins.defaultMarginTop.toString());
    newPageWrapper.setAttribute('data-dynamic-margin-bottom', margins.defaultMarginBottom.toString());

    ['data-template-margin-top', 'data-template-margin-bottom'].forEach(name => {
        if (sourceWrapper.hasAttribute(name)) newPageWrapper.setAttribute(name, sourceWrapper.getAttribute(name));
    });

    if (sourceWrapper.getAttribute('data-dynamic-repeat-header') === 'false') {
        newPageWrapper.setAttribute('data-dynamic-repeat-header', 'false');
    }

    const newPage = document.createElement('div');
    newPage.className = 'page';

    if (sourcePage.classList.contains('horizontal')) {
        newPage.classList.add('horizontal');
    }

    const paperSizeClass = [...sourcePage.classList].find(c => /^size-a[1-6]$/i.test(c));
    if (paperSizeClass) {
        newPage.classList.add(paperSizeClass);
    }

    const template = sourcePage.getAttribute('datalinq-pdfreport-template');
    if (template && sourceWrapper.classList.contains('dynamic-use-template')) {
        newPage.setAttribute('datalinq-pdfreport-template', template);
    }

    Array.from(sourcePage.children)
        .filter(child => child.classList.contains('report-ignore') && !child.classList.contains('dynamic-top-margin-spacer'))
        .forEach(child => newPage.appendChild(child.cloneNode(true)));

    // the template header reaches into the top margin of pages that carry the template
    const topMargin = newPage.hasAttribute('datalinq-pdfreport-template')
        ? Math.max(margins.defaultMarginTop, parseFloat(sourceWrapper.getAttribute('data-template-margin-top')) || 0)
        : margins.defaultMarginTop;

    if (topMargin > 0) {
        const topSpacer = document.createElement('div');
        topSpacer.className = 'report-ignore dynamic-top-margin-spacer';
        topSpacer.style.height = `${topMargin}px`;
        newPage.appendChild(topSpacer);
    }

    newPageWrapper.appendChild(newPage);
    return newPageWrapper;
}

/**
 * Clones the original table (minus its id) so the moved rows keep the same styling,
 * repeating the header (thead or a th header row) on the continuation page.
 * @param {HTMLTableElement} originalTable Table being split.
 * @param {HTMLElement|null} thead The table's thead, if any.
 * @param {HTMLTableRowElement|null} headerRow A th header row used when there is no thead.
 * @param {HTMLTableRowElement[]} rows Rows to move into the new table.
 * @param {boolean} [repeatHeader=true] False to omit the header on the continuation table.
 * @returns {HTMLTableElement} The continuation table.
 */
function createContinuationTable(originalTable, thead, headerRow, rows, repeatHeader = true, rowSources = null, tfoot = null) {
    const newTable = document.createElement('table');

    Array.from(originalTable.attributes).forEach(attr => {
        if (attr.name !== 'id') {
            newTable.setAttribute(attr.name, attr.value);
        }
    });

    // Explicit column widths (colgroup/col) apply to every part; the caption stays on the first part only.
    Array.from(originalTable.children)
        .filter(child => child.tagName === 'COLGROUP' || child.tagName === 'COL')
        .forEach(col => newTable.appendChild(col.cloneNode(true)));

    if (thead && repeatHeader) {
        newTable.appendChild(thead.cloneNode(true));
    }

    const state = { originalTable, rowSources: rowSources || new Map(), bodies: [] };
    continuationStates.set(newTable, state);

    if (headerRow && !thead && repeatHeader) {
        const headerBody = getContinuationBody(newTable, originalTable.tBodies[0]);
        headerBody.appendChild(headerRow.cloneNode(true));
    }

    rows.forEach(row => {
        getContinuationBody(newTable, state.rowSources.get(row)).appendChild(row);
    });

    // The tfoot belongs after the last row, so it moves to the last part.
    if (tfoot) {
        newTable.appendChild(tfoot);
    }

    return newTable;
}

const continuationStates = new WeakMap();

/**
 * Returns the continuation table's tbody for a source tbody of the original table,
 * creating it (a shallow copy keeping attributes/classes, minus id) in the original order.
 * @param {HTMLTableElement} continuationTable The continuation table.
 * @param {HTMLTableSectionElement} sourceBody Tbody of the original table.
 * @returns {HTMLTableSectionElement} The matching continuation tbody.
 */
function getContinuationBody(continuationTable, sourceBody) {
    const state = continuationStates.get(continuationTable);
    const existing = state.bodies.find(entry => entry.source === sourceBody);
    if (existing) return existing.body;

    const body = sourceBody ? sourceBody.cloneNode(false) : document.createElement('tbody');
    body.removeAttribute('id');

    const order = state.originalTable.tBodies;
    const index = source => Array.prototype.indexOf.call(order, source);
    const next = state.bodies.find(entry => index(entry.source) > index(sourceBody));
    continuationTable.insertBefore(body, next ? next.body : continuationTable.tFoot);
    state.bodies.push({ source: sourceBody, body });
    return body;
}

/**
 * Builds a copy of the draggable (and the wrappers between it and the table) holding
 * only the continuation table. Keeps the horizontal offset, resets the vertical one.
 * @param {HTMLElement} draggable The original draggable (.element).
 * @param {HTMLTableElement} table The original table inside the draggable.
 * @param {HTMLTableElement} continuationTable The table to place into the copy.
 * @returns {HTMLElement} The new draggable.
 */
function createContinuationDraggable(draggable, table, continuationTable) {
    let inner = continuationTable;
    let ancestor = table.parentElement;

    while (ancestor && ancestor !== draggable) {
        const shell = ancestor.cloneNode(false);
        shell.removeAttribute('id');
        shell.appendChild(inner);
        inner = shell;
        ancestor = ancestor.parentElement;
    }

    const copy = draggable.cloneNode(false);
    copy.removeAttribute('id');

    const x = parseFloat(draggable.getAttribute('data-x')) || new DOMMatrix(getComputedStyle(draggable).transform).m41 || 0;
    copy.setAttribute('data-x', x.toString());
    copy.setAttribute('data-y', '0');
    copy.style.transform = `translate(${x}px, 0px)`;
    copy.style.marginTop = '0px';

    copy.appendChild(inner);
    return copy;
}

/**
 * Moves all siblings after referenceElement to the end of targetPage.
 * @param {HTMLElement} referenceElement Element whose following siblings are moved.
 * @param {HTMLElement} targetPage Destination page.
 * @param {boolean} [normalizeFirst=true] Reset top margin/padding of the first moved element.
 * @returns {void}
 */
function moveFollowingSiblings(referenceElement, targetPage, normalizeFirst = true) {
    let current = referenceElement.nextElementSibling;
    let firstMovedElement = null;

    while (current) {
        const next = current.nextElementSibling;
        targetPage.appendChild(current);

        if (!firstMovedElement) {
            firstMovedElement = current;
        }

        current = next;
    }

    if (normalizeFirst) {
        normalizeFirstMovedElement(firstMovedElement);
    }
}

/**
 * Inserts newPageWrapper directly after currentWrapper.
 * @param {HTMLElement} currentWrapper Existing `.page-wrapper`.
 * @param {HTMLElement} newPageWrapper Wrapper to insert.
 * @param {HTMLElement} pagesContainer The `#pagesContainer` element.
 * @returns {void}
 */
function insertPageAfter(currentWrapper, newPageWrapper, pagesContainer) {
    const nextElement = currentWrapper.nextElementSibling;
    if (nextElement) {
        pagesContainer.insertBefore(newPageWrapper, nextElement);
    } else {
        pagesContainer.appendChild(newPageWrapper);
    }
}

/**
 * Effective number of rows a cell covers inside its tbody (rowspan=0 spans to the end).
 */
function getEffectiveRowSpan(cell, rowsLeft) {
    return cell.rowSpan === 0 ? rowsLeft : Math.min(Math.max(cell.rowSpan, 1), rowsLeft);
}

/**
 * Rows of the table's own tbodies that are covered by a rowspan cell of an earlier row of the
 * same tbody. Splitting the table in front of such a row would cut a rowspan group.
 * @param {HTMLTableElement} table The table.
 * @returns {Set<HTMLTableRowElement>} The rows that are not valid split points.
 */
function getRowSpanBlockedRows(table) {
    const blocked = new Set();
    Array.from(table.tBodies).forEach(body => {
        const rows = Array.from(body.rows);
        rows.forEach((row, j) => {
            Array.from(row.cells).forEach(cell => {
                const span = getEffectiveRowSpan(cell, rows.length - j);
                for (let k = j + 1; k < j + span; k++) blocked.add(rows[k]);
            });
        });
    });
    return blocked;
}

/**
 * Splits rowspan cells that cross the split point in front of splitRow (fallback for groups taller
 * than a page): the cell keeps only the rows before the split and a clone (same content, repeated
 * on the continuation page) covering the remainder is inserted at the same column of splitRow.
 * @param {HTMLTableRowElement} splitRow First row of the continuation part.
 * @returns {void}
 */
function splitRowSpansAt(splitRow) {
    const body = splitRow.parentElement;
    const rows = Array.from(body.rows);
    const split = rows.indexOf(splitRow);

    // Grid column of every cell (rowspans of earlier rows shift the cells of later rows).
    const cols = new Map();
    const occupied = rows.map(() => []);
    rows.forEach((row, i) => {
        let col = 0;
        Array.from(row.cells).forEach(cell => {
            while (occupied[i][col]) col++;
            cols.set(cell, col);
            const span = getEffectiveRowSpan(cell, rows.length - i);
            for (let r = 0; r < span; r++) {
                for (let c = 0; c < Math.max(cell.colSpan, 1); c++) occupied[i + r][col + c] = true;
            }
            col += Math.max(cell.colSpan, 1);
        });
    });

    const clones = [];
    for (let j = 0; j < split; j++) {
        Array.from(rows[j].cells).forEach(cell => {
            const span = getEffectiveRowSpan(cell, rows.length - j);
            if (j + span <= split) return;
            const clone = cell.cloneNode(true);
            clone.removeAttribute('id');
            clone.rowSpan = j + span - split;
            cell.rowSpan = split - j;
            clones.push({ clone, col: cols.get(cell) });
        });
    }

    clones.sort((a, b) => a.col - b.col).forEach(({ clone, col }) => {
        const next = Array.from(splitRow.cells).find(c => cols.get(c) > col);
        splitRow.insertBefore(clone, next || null);
        cols.set(clone, col);
    });
}

/**
 * Counts how many consecutive rows fit within availableHeight, never returning fewer
 * than minRows so pagination always makes forward progress.
 * @param {HTMLTableRowElement[]} rows All candidate rows.
 * @param {number} startIndex Index of the first row to check.
 * @param {number} availableHeight Available height in px.
 * @param {number} rowGap Vertical gap between rows in px.
 * @param {number} [minRows=1] Minimum result.
 * @returns {number} Number of rows that fit.
 */
function countRowsThatFit(rows, startIndex, availableHeight, rowGap, minRows = 1) {
    let usedHeight = 0;
    let count = 0;

    for (let i = startIndex; i < rows.length; i++) {
        const rowHeight = getRowOuterHeight(rows[i]) + rowGap;

        if (usedHeight + rowHeight > availableHeight) {
            break;
        }

        usedHeight += rowHeight;
        count++;
    }

    return Math.max(count, minRows);
}

/**
 * Re-measures a freshly split page: after the split both tables re-lay out (e.g. auto column
 * widths depend on the remaining rows), so row heights may differ from the measured ones.
 * Pushes rows to the continuation while the page still overflows, otherwise pulls rows back
 * while the page still fits. Bounded; a pull that overflows is reverted and ends the loop.
 * The continuation always keeps at least one data row and the page at least one.
 * @param {HTMLElement} pageChild Element of the page holding the table (table or draggable).
 * @param {HTMLTableElement} table Table on the current page.
 * @param {HTMLTableElement} continuationTable Continuation table (already in the DOM).
 * @param {number} headerRows Number of repeated header rows in the continuation tbody.
 * @param {HTMLElement} page The current page.
 * @param {number} bottomMargin Bottom margin in px that is not usable.
 * @param {number} rowGap Vertical gap between rows in px.
 * @param {number} lastKeptBottom Bottom edge of the last kept row measured before the split.
 * @param {HTMLElement} lastKeptRow That row; if it did not move, nothing re-laid out and the split stands.
 * @returns {void}
 */
function rebalanceSplitTable(pageChild, table, continuationTable, headerRows, page, bottomMargin, rowGap, lastKeptBottom, lastKeptRow, blocked = new Set()) {
    // Nothing re-laid out and the page (including content after the table in a container) still fits: the split stands.
    const pageBottomLimit = () => page.getBoundingClientRect().bottom - bottomMargin + 0.5;
    if (Math.abs(lastKeptRow.getBoundingClientRect().bottom - lastKeptBottom) < 0.5
        && pageChild.getBoundingClientRect().bottom <= pageBottomLimit()) return;

    if (table.tBodies.length === 0 || continuationTable.tBodies.length === 0) return;

    const state = continuationStates.get(continuationTable);
    const allRows = t => Array.from(t.tBodies).flatMap(tb => Array.from(tb.rows));
    const maxBottomOf = () => {
        const pageRect = page.getBoundingClientRect();
        return pageRect.top + pageRect.height - bottomMargin + 0.5;
    };
    const contRows = () => allRows(continuationTable).slice(headerRows);
    // Rows pulled back / pushed on keep their original tbody grouping.
    const sourceOf = new Map();
    allRows(table).forEach(row => sourceOf.set(row, row.parentElement));
    contRows().forEach(row => sourceOf.set(row, state.rowSources.get(row) || row.parentElement));
    const headerEl = headerRows > 0 ? allRows(continuationTable)[0] : null;
    const insertAtStart = rows => {
        const first = new Map();
        rows.forEach(row => {
            const body = getContinuationBody(continuationTable, sourceOf.get(row));
            if (!first.has(body)) {
                first.set(body, Array.from(body.rows).find(r => r !== headerEl) || null);
            }
            body.insertBefore(row, first.get(body));
        });
    };
    const removeEmptyBodies = () => {
        state.bodies = state.bodies.filter(entry => {
            if (entry.body.rows.length > 0) return true;
            entry.body.remove();
            return false;
        });
    };

    for (let i = 0; i < 6; i++) {
        const maxBottom = maxBottomOf();
        const rows = allRows(table);

        if (pageChild.getBoundingClientRect().bottom > maxBottom) {
            let keep = rows.findIndex(row => row.getBoundingClientRect().bottom > maxBottom);
            keep = Math.max(keep < 0 ? rows.length - 1 : keep, 1);
            while (keep > 1 && blocked.has(rows[keep])) keep--;
            if (keep >= rows.length || blocked.has(rows[keep])) return;
            insertAtStart(rows.slice(keep));
            continue;
        }

        const room = maxBottom - pageChild.getBoundingClientRect().bottom;
        const cont = contRows();
        let pull = Math.min(countRowsThatFit(cont, 0, room, rowGap, 0), cont.length - 1);
        while (pull > 0 && blocked.has(cont[pull])) pull--;
        if (pull <= 0) return;

        const pulled = cont.slice(0, pull);
        pulled.forEach(row => sourceOf.get(row).appendChild(row));
        if (pageChild.getBoundingClientRect().bottom > maxBottomOf()) {
            insertAtStart(pulled);
            removeEmptyBodies();
            return;
        }
        removeEmptyBodies();
    }
}

/**
 * Returns the rendered height of a row including its vertical margins.
 * @param {HTMLElement} row The row.
 * @returns {number} Height in px.
 */
function getRowOuterHeight(row) {
    const styles = window.getComputedStyle(row);
    return row.getBoundingClientRect().height
        + (parseFloat(styles.marginTop) || 0)
        + (parseFloat(styles.marginBottom) || 0);
}

/**
 * Extracts the vertical component of a CSS `border-spacing` value (used as the row gap).
 * @param {string} borderSpacing Computed `border-spacing` value, e.g. "2px 4px".
 * @returns {number} Vertical spacing in px (0 if not set).
 */
function getRowGap(borderSpacing, borderCollapse) {
    // border-spacing is ignored with collapsed borders
    if (borderCollapse === 'collapse') return 0;
    if (!borderSpacing) return 0;

    const spacing = borderSpacing.toString().trim().split(/\s+/);
    if (spacing.length === 0) return 0;

    const verticalSpacing = spacing.length > 1 ? spacing[1] : spacing[0];
    return parseFloat(verticalSpacing) || 0;
}

/**
 * Reads the dynamic page margins from `data-dynamic-margin-top/bottom`.
 * @param {HTMLElement} pageWrapper The `.page-wrapper`.
 * @param {boolean} [withDecorations=true] Enlarge the bottom margin so flowing content
 *        stays clear of the page number / date-time stamps (never shrinks the margin).
 * @param {boolean} [withTemplate=true] Enlarge the bottom margin to the space the page's template occupies
 *        (`data-template-margin-bottom`, only for continuation pages that carry a template).
 * @returns {{defaultMarginTop: number, defaultMarginBottom: number}} Margins in px (PDF_DEFAULT_MARGIN if unset).
 */
function getDynamicMargins(pageWrapper, withDecorations = true, withTemplate = true) {
    const defaultMarginTop = parseFloat(pageWrapper.getAttribute('data-dynamic-margin-top'));
    const defaultMarginBottom = parseFloat(pageWrapper.getAttribute('data-dynamic-margin-bottom'));

    const margins = {
        defaultMarginTop: Number.isFinite(defaultMarginTop) ? defaultMarginTop : PDF_DEFAULT_MARGIN,
        defaultMarginBottom: Number.isFinite(defaultMarginBottom) ? defaultMarginBottom : PDF_DEFAULT_MARGIN,
    };

    if (withDecorations) {
        margins.defaultMarginBottom = Math.max(margins.defaultMarginBottom, getDecorationExtent(pageWrapper));
    }

    // the author designed their own pages around the template; only continuation pages need the reservation
    if (withTemplate && pageWrapper.getAttribute('data-dl-continuation') === 'true') {
        const page = pageWrapper.querySelector('.page');
        if (page && page.hasAttribute('datalinq-pdfreport-template')) {
            margins.defaultMarginBottom = Math.max(margins.defaultMarginBottom, parseFloat(pageWrapper.getAttribute('data-template-margin-bottom')) || 0);
        }
    }

    return margins;
}

/**
 * Measures how far the bottom page decorations (page number, date/time) reach into a page,
 * by temporarily inserting elements with the same classes and offsets. Pages skipped by
 * the respective `skipPages` setting need no reservation.
 * @param {HTMLElement} pageWrapper The `.page-wrapper`.
 * @returns {number} Extent in px from the bottom page edge (0 when there are no decorations).
 */
function getDecorationExtent(pageWrapper) {
    const optionsDiv = document.querySelector('.pdf-report-options');
    const page = pageWrapper.querySelector('.page');
    if (!optionsDiv || !page) return 0;

    const pageIndex = Array.from(document.querySelectorAll('.page')).indexOf(page);
    const pageRect = page.getBoundingClientRect();
    let extent = 0;

    [
        { enabled: optionsDiv.hasAttribute('data-type'), cls: 'page-number', prefix: 'data-', text: '00/00' },
        { enabled: !!optionsDiv.getAttribute('data-datetime-format'), cls: 'page-dateTime', prefix: 'data-datetime-', text: '00' },
    ].forEach(d => {
        if (!d.enabled) return;
        const skipPages = parseInt(optionsDiv.getAttribute(`${d.prefix}skipPages`)) || 0;
        if (pageIndex >= 0 && pageIndex < skipPages) return;

        const position = parseInt(optionsDiv.getAttribute(`${d.prefix}position`)) || 0;
        const offsetY = parseInt(optionsDiv.getAttribute(`${d.prefix}offset-y`)) || 0;

        const p = document.createElement('p');
        p.textContent = d.text;
        p.classList.add(d.cls, `position-${position}`, 'report-ignore');
        if (offsetY) p.style.bottom = `${-offsetY}px`;
        page.appendChild(p);
        // the padding is empty space, only the text itself must stay clear of content
        extent = Math.max(extent, pageRect.bottom - p.getBoundingClientRect().top - (parseFloat(getComputedStyle(p).paddingTop) || 0));
        page.removeChild(p);
    });

    return Math.max(0, Math.ceil(extent));
}
/**
 * Removes the top margin/padding of the first element on a continuation page.
 * @param {HTMLElement|null} element The element (ignored when null).
 * @returns {void}
 */
function normalizeFirstMovedElement(element) {
    if (!element) return;

    element.style.marginTop = '0';
    element.style.paddingTop = '0';
}
