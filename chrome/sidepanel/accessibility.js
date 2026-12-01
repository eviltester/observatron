'use strict';

const accessibilityButton = document.getElementById('checkAccessibility');
const responsiveAccessibilityButton = document.getElementById('checkResponsiveAccessibility');
const clearAccessibilityButton = document.getElementById('clearAccessibility');
const accessibilityStatus = document.getElementById('accessibility-status');
const accessibilityFindings = document.getElementById('accessibility-findings');
const accessibilityCount = document.getElementById('accessibility-count');
let activeAccessibilityScan;
let currentAccessibilityReport;
let manualAccessibilityScan = false;
let backgroundAccessibilityScan = false;
let accessibilityNotesRunning = false;
let accessibilityEvidenceId = 0;
const pageAccessibilityReport = watchPanelPageReport(accessibilityReportKey, renderAccessibilityReport);
watchPanelPageReport(tabId => reviewNotesActivityKey(accessibilityReportKey(tabId)), activity => {
    accessibilityNotesRunning = Boolean(activity);
    updateAccessibilityProgress();
});

clearAccessibilityButton.addEventListener('click', async () => {
    const scan = activeAccessibilityScan;
    accessibilityButton.focus();
    try {
        await Promise.all([pageAccessibilityReport.clear(), releaseAccessibilityResults(scan)]);
    } catch (error) {
        accessibilityStatus.textContent = `Could not clear the report. ${error.message}`;
    }
});

accessibilityButton.addEventListener('click', () => checkAccessibility());
responsiveAccessibilityButton.addEventListener('click', () => checkAccessibility(true));

async function checkAccessibility(responsive = false, authorizedTab) {
    if (authorizedTab && manualAccessibilityScan) throw new Error('An accessibility review is already running.');
    manualAccessibilityScan = true;

    try {
        const previousScan = activeAccessibilityScan;
        renderAccessibilityReport();
        await releaseAccessibilityResults(previousScan);
        accessibilityStatus.textContent = responsive
            ? `Checking accessibility at ${responsiveAccessibilityWidths.join(', ')} px…` : 'Checking accessibility…';
        const tab = authorizedTab ?? await requireObservedPanelTarget();

        if (tab?.id === undefined || !/^https?:\/\//.test(tab.url || '')) {
            accessibilityStatus.textContent = 'Open the Observatron side panel or DevTools panel on an HTTP or HTTPS page to check it.';
            return;
        }

        const result = responsive ? (await sendPanelAction('scanResponsiveAccessibility', tab)).report
            : await scanPageAccessibility(tab.id);
        if (result.url !== tab.url) throw new Error('The target page changed. Run the check again.');
        await pageAccessibilityReport.save(tab, result);
        if (authorizedTab) return responsive ? {viewports: result.viewports?.length ?? 0}
            : {violations: result.violations?.length ?? 0, needsReview: result.needsReview?.length ?? 0};
    } catch (error) {
        accessibilityStatus.textContent = `Could not check accessibility. ${error.message}`;
        if (authorizedTab) throw error;
    } finally {
        manualAccessibilityScan = false;
        updateAccessibilityProgress();
    }
}

function renderAccessibilityReport(report) {
    currentAccessibilityReport = report;
    backgroundAccessibilityScan = Boolean(report?.running);
    updateAccessibilityProgress();
    activeAccessibilityScan = report?.scan;
    accessibilityStatus.textContent = '';
    accessibilityFindings.replaceChildren();
    accessibilityCount.textContent = '';
    accessibilityCount.hidden = true;
    if (report && !report.running && !report.error) {
        if (report.viewports) showResponsiveAccessibilityResults(report);
        else showAccessibilityResults(report, report.scan);
    } else {
        monitorTabs.setCount('accessibility-review', 0);
        if (report?.running) accessibilityStatus.textContent = 'Checking accessibility…';
        else if (report?.error) accessibilityStatus.textContent = `Could not check accessibility. ${report.error}`;
    }
}

function updateAccessibilityProgress() {
    accessibilityButton.disabled = manualAccessibilityScan || backgroundAccessibilityScan;
    responsiveAccessibilityButton.disabled = accessibilityButton.disabled || accessibilityNotesRunning;
    clearAccessibilityButton.disabled = !currentAccessibilityReport || accessibilityButton.disabled;
    monitorTabs.setRunning('accessibility-review', accessibilityButton.disabled || accessibilityNotesRunning);
}

async function releaseAccessibilityResults(scan) {
    if (scan) {
        try {
            await chrome.scripting.executeScript({
                target: scan.target,
                args: [scan.id],
                func: scanId => {
                    const savedScan = globalThis.observatronAccessibilityScan;
                    if (savedScan?.id !== scanId) return;
                    savedScan.highlight?.cancel();
                    delete globalThis.observatronAccessibilityScan;
                }
            });
        } catch {
            // The scanned document may already be gone.
        }
    }
}

function showAccessibilityCount(count, reportId) {
    accessibilityCount.textContent = count ? ` (${count} ${count === 1 ? 'issue' : 'issues'})` : '';
    accessibilityCount.hidden = count === 0;
    accessibilityCount.style.color = monitorTabs.setCount('accessibility-review', count, reportId);
}

function showAccessibilityResults(report, scan) {
    const {url, violations, needsReview} = report;
    const count = violations.length;
    showAccessibilityCount(count, scan.id);
    const findings = count === 0 ? 'No automated issues found' : `${count} ${count === 1 ? 'issue' : 'issues'} found`;
    const reviewCount = needsReview.length;
    const review = reviewCount ? ` ${reviewCount} additional ${reviewCount === 1 ? 'rule needs' : 'rules need'} manual review.` : '';
    accessibilityStatus.textContent = `${findings} in the main document.${review} ${url}`;

    renderAccessibilityRuleGroups(accessibilityFindings, report, scan);
}

function showResponsiveAccessibilityResults({url, id, viewports}) {
    const count = viewports.reduce((total, viewport) => total + viewport.violations.length, 0);
    showAccessibilityCount(count, id);
    accessibilityStatus.textContent = `Responsive Accessibility Review. ${count} ${count === 1 ? 'issue' : 'issues'} across ${viewports.length} viewport widths. ${url}`;
    if (!viewports.length) return;

    const viewportPicker = document.createElement('div');
    viewportPicker.className = 'axe-viewport control-row';
    const select = document.createElement('select');
    select.id = 'axe-viewport-width';
    const label = document.createElement('label');
    label.htmlFor = select.id;
    label.textContent = 'Viewport';
    for (const {width} of viewports) select.add(new Option(`${width} px`, width));
    viewportPicker.append(label, select);
    const results = document.createElement('div');
    accessibilityFindings.append(viewportPicker, results);

    function showViewport() {
        const selected = viewports[select.selectedIndex];
        const {width, violations, needsReview} = selected;
        results.replaceChildren();
        if (violations.length || needsReview.length) {
            renderAccessibilityRuleGroups(results, {...selected, url, viewport: selected.viewport ?? {width}});
        } else {
            const empty = document.createElement('p');
            empty.setAttribute('role', 'status');
            empty.textContent = 'No findings in the main document at this width.';
            results.append(empty);
        }
    }
    const firstWithFindings = viewports.findIndex(view => view.violations.length || view.needsReview.length);
    select.selectedIndex = Math.max(0, firstWithFindings);
    select.addEventListener('change', showViewport);
    showViewport();
}

function renderAccessibilityRuleGroups(container, {url, violations, needsReview, width, viewport, zoom, observedAt}, scan) {
    if (!violations.length && !needsReview.length) return;

    const controls = document.createElement('div');
    controls.className = 'axe-result-groups control-row';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Axe result type');
    const table = document.createElement('table');
    table.className = 'report-table axe-rule-table';
    const heading = table.createTHead().insertRow();
    for (const label of ['Rule', 'Impact', 'Elements']) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = label;
        heading.append(cell);
    }
    const rows = table.createTBody();
    const groups = [
        {label: 'Violations', findings: violations, manualReview: false},
        {label: 'Needs Review', findings: needsReview, manualReview: true}
    ];
    const groupButtons = groups.map(group => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${group.label} (${group.findings.length})`;
        button.disabled = group.findings.length === 0;
        button.addEventListener('click', () => showGroup(group));
        controls.append(button);
        return button;
    });

    function showGroup(group) {
        for (const [index, button] of groupButtons.entries()) {
            button.setAttribute('aria-pressed', String(groups[index] === group));
        }
        table.setAttribute('aria-label', `Axe rules · ${group.label}`);
        rows.replaceChildren();
        for (const result of group.findings) {
            const context = {url, scan, width, viewport, zoom, observedAt, manualReview: group.manualReview};
            renderAccessibilityFinding(rows, result, context, group.findings.length === 1);
        }
    }
    container.append(controls, table);
    showGroup(violations.length ? groups[0] : groups[1]);
}

function renderAccessibilityFinding(rows, result, context, open) {
    const {help, impact, elements} = result;
    const row = rows.insertRow();
    row.className = 'axe-rule-row';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'axe-rule-toggle';
    toggle.textContent = help;
    row.insertCell().append(toggle);
    const impactCell = row.insertCell();
    impactCell.className = 'axe-impact';
    impactCell.dataset.impact = impact || '';
    impactCell.textContent = impact ? impact[0].toUpperCase() + impact.slice(1) : '—';
    row.insertCell().textContent = elements.length;

    const evidence = rows.insertRow();
    evidence.id = `axe-evidence-${++accessibilityEvidenceId}`;
    evidence.className = 'axe-rule-evidence';
    const cell = evidence.insertCell();
    cell.colSpan = 3;
    toggle.setAttribute('aria-controls', evidence.id);
    function setExpanded(expanded) {
        toggle.setAttribute('aria-expanded', String(expanded));
        evidence.hidden = !expanded;
        if (expanded && !cell.firstChild) {
            cell.append(renderAccessibilityEvidence(result, context));
        }
    }
    toggle.addEventListener('click', () => setExpanded(evidence.hidden));
    setExpanded(open);
}

function renderAccessibilityEvidence(result, context) {
    const {id, helpUrl, elements} = result;
    const {url, scan} = context;
    const finding = document.createElement('div');
    finding.className = 'axe-evidence';

    const ruleDetails = document.createElement('p');
    const ruleId = document.createElement('code');
    ruleId.textContent = id;
    ruleDetails.append(ruleId);
    if (helpUrl?.startsWith('https://')) {
        const guidanceLink = document.createElement('a');
        guidanceLink.href = helpUrl;
        guidanceLink.target = '_blank';
        guidanceLink.rel = 'noopener noreferrer';
        guidanceLink.textContent = 'Rule guidance';
        ruleDetails.append(' · ', guidanceLink);
    }

    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.textContent = 'Add to Note Draft';
    const addToNote = elements => addAccessibilityFindingToNote(result, elements, context);
    addButton.addEventListener('click', () => addToNote(elements));

    const elementList = document.createElement('ul');
    elementList.className = 'axe-elements';
    for (const [index, element] of elements.entries()) {
        elementList.append(renderAffectedElement(element, url, scan, () => addToNote([element]), index === 0));
    }

    finding.append(ruleDetails, addButton, elementList);
    return finding;
}

function renderAffectedElement({selector, html, index, guidance}, url, scan, addToNote, open) {
    const item = document.createElement('li');
    const snippet = document.createElement('details');
    snippet.open = open;
    const summary = document.createElement('summary');
    const locator = document.createElement('code');
    locator.textContent = selector;
    summary.append(locator);
    snippet.append(summary);
    const actions = document.createElement('div');
    actions.dataset.actionGroup = '';

    if (scan) addAccessibilityElementActions(actions, url, scan, index, selector);

    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.textContent = 'Add Element to Note Draft';
    addButton.setAttribute('aria-label', `Add Element to Note Draft: ${selector}`);
    addButton.addEventListener('click', addToNote);
    actions.append(addButton);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = html;
    pre.append(code);
    snippet.append(pre, actions);
    if (guidance) {
        const explanation = document.createElement('p');
        explanation.className = 'accessibility-guidance';
        explanation.textContent = guidance;
        snippet.append(explanation);
    }
    item.append(snippet);
    return item;
}

function addAccessibilityElementActions(actions, url, scan, index, selector) {
    const showButton = document.createElement('button');
    showButton.type = 'button';
    showButton.textContent = 'Show on Page';
    showButton.setAttribute('aria-label', `Show on Page: ${selector}`);
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    showButton.addEventListener('click', () => highlightAccessibilityElement(scan, index, status));
    const screenshot = document.createElement('button');
    screenshot.type = 'button';
    screenshot.textContent = 'Take Screenshot';
    screenshot.setAttribute('aria-label', `Take Screenshot: ${selector}`);
    actions.append(showButton, screenshot, status);
    registerPanelAction(screenshot, async () => {
        status.textContent = '';
        const tab = await requirePanelTab();
        if (tab.id !== scan.target.tabId || tab.url !== url) throw new Error('The scanned page changed. Run the check again.');
        await sendPanelAction('capturePanelElementScreenshot', tab, {
            element: {
                pageUrl: url, elementUrl: url,
                finding: {scanId: scan.id, documentId: scan.target.documentIds[0], index}
            }
        });
        status.textContent = 'Element screenshot saved.';
    });
}

async function highlightAccessibilityElement(scan, index, status) {
    try {
        const [{result: problem}] = await chrome.scripting.executeScript({
            target: scan.target,
            args: [scan.id, index],
            func: (scanId, elementIndex) => {
                const savedScan = globalThis.observatronAccessibilityScan;
                if (savedScan?.id !== scanId) return 'This report is out of date. Run the check again.';

                const element = savedScan.elements[elementIndex]?.deref();
                if (!element?.isConnected) return 'The element is no longer available. Run the check again.';

                const {width, height} = element.getBoundingClientRect();
                if (!width || !height || getComputedStyle(element).visibility !== 'visible') {
                    return 'This element has no visible area to highlight.';
                }

                savedScan.highlight?.cancel();
                element.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
                const emphasis = {outline: '3px solid #ae2319', outlineOffset: '2px', boxShadow: '0 0 0 2px white'};
                savedScan.highlight = element.animate([emphasis, emphasis], {duration: 5000});
                return null;
            }
        });
        if (problem) {
            status.textContent = problem;
        } else if (scan === activeAccessibilityScan) {
            await chrome.tabs.update(scan.target.tabId, {active: true});
            status.textContent = 'Element highlighted.';
        }
    } catch {
        status.textContent = 'The scanned page is no longer available. Run the check again.';
    }
}

function addAccessibilityFindingToNote({id, help, impact}, elements, {url, scan, manualReview, width, viewport, zoom, observedAt}) {
    const locators = elements.map(element => formatNoteLocator(accessibilityNoteLocator(url, element)));
    const finding = [
        `${manualReview ? 'Accessibility — needs manual review' : 'Accessibility'}: ${help}`,
        `Rule: ${id}${impact ? ` (${impact})` : ''}`,
        width && `Viewport width: ${width} px`,
        `Page: ${url}`,
        'Affected elements:',
        ...locators
    ].filter(Boolean).join('\n');

    const locatorFindings = scan ? Object.fromEntries(elements.map(({index}, position) => [
        locators[position], {scanId: scan.id, documentId: scan.target.documentIds[0], index}
    ])) : undefined;
    appendToMonitorNoteDraft(finding, {pageUrl: url, locatorFindings, findingSource: 'axe', observedAt, viewport, zoom});
}
