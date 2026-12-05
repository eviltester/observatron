'use strict';

const networkMonitorLabels = {traffic: 'Traffic', 'network-errors': 'Network Errors'};

function buildOptionsUI(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    // Check if already built
    if (container.querySelector('#optionsheading')) return;

    // Clear existing content
    container.innerHTML = '';

    // Create heading
    const h1 = document.createElement('h1');
    h1.id = 'optionsheading';
    h1.textContent = 'Observatron Options';
    container.appendChild(h1);

    const localServer = addOptionsGroup(container, 'Local Server', `
        <p>Open the sync dashboard to get a pairing key from Observatron Server.</p>
        <form class="local-server-form">
            <label for="local-server-address">Server address</label>
            <input id="local-server-address" type="url" value="http://127.0.0.1:37685" required>
            <label for="local-server-key">Pairing key</label>
            <input id="local-server-key" type="password" autocomplete="off" required>
            <div class="control-row">
                <button type="submit">Pair server</button>
                <label for="local-server-mcp-controls"><input id="local-server-mcp-controls" type="checkbox" checked> Enable MCP controls</label>
                <button type="button" data-open-dashboard>Open Sync Dashboard</button>
            </div>
        </form>
        <p data-pair-status role="status">Checking server pairing…</p>
        <p data-mcp-control-status hidden></p>
        <p data-pair-error role="alert" hidden></p>
        <fieldset class="session-sync-controls" data-session-sync-controls>
            <legend>Session syncing</legend>
            <p data-sync-status role="status"></p>
            <label data-sync-bodies hidden><input type="checkbox" checked> Capture HTTP text bodies</label>
            <label data-sync-event-files hidden><input type="checkbox"> Also save event files</label>
            <div class="control-row">
                <button type="button" data-sync-control="start" disabled>Start session syncing</button>
                <button type="button" data-new-sync-session hidden>New synced session</button>
                <button type="button" data-sync-control="pause" title="Pause automatic capture. Saved notes and pending uploads can still sync." disabled>Pause session syncing</button>
                <button type="button" data-sync-control="finish" disabled>Finish session syncing</button>
                <button type="button" data-sync-control="retry" title="Check the server connection and retry pending uploads" disabled>Retry sync</button>
            </div>
            <p data-sync-feedback role="status" hidden></p>
            <p data-sync-error role="alert" hidden></p>
        </fieldset>
        <form data-proxy-settings>
            <fieldset class="session-sync-controls">
                <legend>Traffic source</legend>
                <label><input name="enabled" type="checkbox"> Use mitmproxy for traffic</label>
                <p>Use a separate Chrome profile for testing to keep traffic from your everyday tabs and web apps out of the capture. The proxy applies to the regular tabs in this profile.</p>
                <div data-proxy-mode hidden>
                    <label>mitmproxy capture mode
                        <select name="mode">
                            <option value="import">Import after capture</option>
                            <option value="live">Collect traffic live</option>
                        </select>
                    </label>
                    <label><input name="sendChromeTraffic" type="checkbox"> Also send traffic from Observatron</label>
                    <p>Observatron’s Traffic and Network Errors monitors keep running either way.</p>
                </div>
                <button type="submit">Apply traffic settings</button>
                <p data-proxy-status role="status"></p>
                <p data-proxy-error role="alert" hidden></p>
            </fieldset>
        </form>
        <dialog id="pair-session-prompt" aria-labelledby="pair-session-title" aria-describedby="pair-session-summary">
            <h2 id="pair-session-title">Start syncing the current session?</h2>
            <p id="pair-session-summary"></p>
            <label data-prompt-bodies><input type="checkbox" checked> Capture HTTP text bodies</label>
            <label data-prompt-event-files><input type="checkbox"> Also save event files</label>
            <p data-prompt-error role="alert" hidden></p>
            <form method="dialog" class="control-row">
                <button type="submit" autofocus>Not now</button>
                <button type="button" data-confirm-sync>Start session syncing</button>
            </form>
        </dialog>
    `);
    configureLocalServerUi(localServer);

    const saveOnLeave = container.hasAttribute('data-save-on-leave');
    const statusDiv = document.createElement('div');
    statusDiv.id = 'status';
    statusDiv.setAttribute('role', 'status');
    if (saveOnLeave) {
        const hint = document.createElement('p');
        hint.textContent = 'Settings save when you switch tabs.';
        container.append(hint, statusDiv);
    }

    // Defaults button
    const defaultsBtn = document.createElement('button');
    defaultsBtn.id = 'defaults';
    defaultsBtn.type = 'button';
    defaultsBtn.textContent = 'Set To Defaults';

    const appearance = document.createElement('section');
    appearance.id = 'sidepanel-appearance';
    appearance.innerHTML = `
        <h2>Side panel appearance</h2>
        <div class="control-row">
            <div class="appearance-setting">
                <label for="sidepanel-theme">Theme</label>
                <select id="sidepanel-theme" name="sidepanelTheme">
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                </select>
            </div>
            <div class="appearance-setting">
                <label for="sidepanel-text-size">Text size</label>
                <select id="sidepanel-text-size" name="sidepanelTextSize">
                    <option value="small">Small</option>
                    <option value="default">Default</option>
                    <option value="large">Large</option>
                    <option value="extra-large">Extra large</option>
                    <option value="custom">Custom</option>
                    <option value="tab-zoom">Follow active tab zoom</option>
                </select>
            </div>
        </div>
        <div id="sidepanel-custom-text-size" hidden>
            <div class="control-row">
                <label for="sidepanel-text-scale">Custom size (%)</label>
                <input id="sidepanel-text-scale" type="number" min="50" max="300" step="any" required aria-describedby="sidepanel-text-scale-help">
            </div>
            <p id="sidepanel-text-scale-help">Enter 50% to 300%. At 100%, text uses the default side panel size.</p>
        </div>`;
    appearance.addEventListener('input', updateSidepanelAppearance);
    container.append(appearance);

    addOptionsGroup(container, 'Observation scope', `
        <label><input type="checkbox" id="limit-observed-domains"> Limit observation to listed domains</label>
        <p id="observed-domains-help">Enter one hostname or hostname fragment per line. eviltester.com also matches testpages.eviltester.com. Third-party requests from a matching tab are still scanned.</p>
        <label for="observed-domains">Observed domains</label>
        <textarea id="observed-domains" rows="4" spellcheck="false" aria-describedby="observed-domains-help"></textarea>
    `);

    addOptionsGroup(container, 'Screenshots and page snapshots', `
        <h3>Screenshots</h3>
        <label><input type="checkbox" id="onscroll"> On scroll</label>
        <label><input type="checkbox" id="onresize"> On resize</label>
        <label><input type="checkbox" id="ondoubleclick"> On double-click</label>
        <label class="options-field">Scroll timeout (ms) <input type="number" id="scrolling_timeout"></label>
        <label class="options-field">Resize timeout (ms) <input type="number" id="resize_timeout"></label>
        <h3>Screenshots and MHTML snapshots</h3>
        <label><input type="checkbox" id="onpageload"> On page load</label>
        <label><input type="checkbox" id="onpageupdated"> On page update</label>
    `);

    const reviews = addOptionsGroup(container, 'Reviews on page load', `
        <h3>Automatic reviews</h3>
        <label><input type="checkbox" id="onpageloaddetecthtmlcomments"> Detect HTML comments</label>
        <label><input type="checkbox" id="onpageloadaccessibilityreview"> Run accessibility review</label>
        <label><input type="checkbox" id="onreportbrokenlinks"> Check broken links</label>
        <label><input type="checkbox" id="onreportbrokenimages"> Check broken images</label>
        <h3>Link and image check timing</h3>
        <label class="options-field">Link fetch timeout (ms) <input type="number" id="report_broken_links_timeout"></label>
        <label class="options-field">Link check delay (ms) <input type="number" id="report_broken_links_delay"></label>
        <label class="options-field">Image fetch timeout (ms) <input type="number" id="report_broken_images_timeout"></label>
        <label class="options-field">Image check delay (ms) <input type="number" id="report_broken_images_delay"></label>
    `);

    const monitors = addOptionsGroup(container, 'Live monitors', `
        <h3>Automatic monitoring</h3>
        <label><input type="checkbox" id="auto-console-logging"> Console logging</label>
        <label><input type="checkbox" id="auto-traffic-monitoring"> Traffic monitoring</label>
        <label><input type="checkbox" id="auto-network-errors"> Network errors</label>
        <label class="options-field">Slow requests over (ms)
            <input id="network-slow-request-ms" type="number" min="1" max="9007199254740991" step="1" placeholder="e.g. 2000" aria-describedby="network-slow-request-help">
        </label>
        <p id="network-slow-request-help">Leave blank to disable slow request alerts. Applies when the Network Errors monitor is running.</p>
    `);
    for (const [group, id, name, label, notesLabel, reportLabel] of [
        [reviews, 'onpageloaddetecthtmlcomments', 'html-comments-output', 'HTML comment output', 'Log comments as AutoNotes', 'Log as HTML Comments Report'],
        [reviews, 'onpageloadaccessibilityreview', 'accessibility-output', 'Accessibility review output', 'Log accessibility findings as AutoNotes', 'Log as Accessibility Report'],
        [reviews, 'onreportbrokenlinks', 'broken-links-output', 'Broken links output', 'Log broken links as AutoNotes', 'Log as Broken Links Report'],
        [reviews, 'onreportbrokenimages', 'broken-images-output', 'Broken images output', 'Log broken images as AutoNotes', 'Log as Broken Images Report'],
        [monitors, 'auto-console-logging', 'console-output', 'Console output', 'Log console findings as AutoNotes', 'Log as Console Report'],
        [monitors, 'auto-traffic-monitoring', 'traffic-output', 'Traffic output', 'Log traffic findings as AutoNotes', 'Log as Traffic Report'],
        [monitors, 'auto-network-errors', 'network-errors-output', 'Network Errors output', 'Log network findings as AutoNotes', 'Log as Network Errors Report']
    ]) {
        const input = group.querySelector('#' + id);
        input.parentElement.after(reviewOutputChoices(input, name, label, notesLabel, reportLabel));
    }
    buildNetworkIgnoreOptions(monitors);
    buildSavedTrafficRulesUI(monitors);

    const pageAudits = addOptionsGroup(container, 'Performance and compatibility', `
        <label><input type="checkbox" id="on-page-load-performance-review"> Measure performance on page load</label>
        <h3>Resource size alerts</h3>
        <p>Set a limit in KiB for each resource type. Leave it blank to disable that alert.</p>
        ${Object.entries(performanceResourceLabels).map(([type, label]) => `
            <label class="options-field">${label} (KiB) <input data-performance-limit="${type}" type="number" min="1" max="1048576" step="1"></label>`).join('')}
        <h3>Minimum browser versions</h3>
        <p>Choose the oldest release you support for each browser. Dates are stable release dates.</p>
        ${Object.entries(compatibilityBrowserLabels).map(([browser, label]) => `
            <label class="options-field">${label} <select data-compatibility-version="${browser}"></select></label>`).join('')}
        <button type="button" id="use-compatibility-2025-baseline">Use January 2025 defaults</button>
    `);
    for (const select of pageAudits.querySelectorAll('[data-compatibility-version]')) populateCompatibilityReleases(select);
    pageAudits.querySelector('#use-compatibility-2025-baseline').addEventListener('click', () => {
        showCompatibilityVersions(compatibility2025Baseline);
    });

    addOptionsGroup(container, 'Actions History', `
        <label class="options-field">Maximum actions across tabs
            <input id="actions-history-limit" type="number" min="0" step="1" placeholder="Automatic"
                aria-describedby="actions-history-help actions-history-capacity">
        </label>
        <p id="actions-history-help">Leave blank to use the available session storage. Set a lower limit or enter 0 to turn off and clear the history.</p>
        <p id="actions-history-capacity"></p>
        <p id="extension-session-usage"></p>
        <label><input type="checkbox" id="capture-action-input-values"> Include final input values in Actions History and synced sessions</label>
        <p>Use this with test data. Observatron omits passwords, file inputs, and fields it recognizes as credentials.</p>
    `);
    showActionsHistoryCapacity(container);

    addOptionsGroup(container, 'Page event logging', `
        <label><input type="checkbox" id="onpostformsubmit"> Log POST form contents to a file</label>
        <label><input type="checkbox" id="onpagemutation"> Log page mutations</label>
        <label><input type="checkbox" id="oninputchanges"> Log input changes</label>
        <label><input type="checkbox" id="onclickevents"> Log click events</label>
    `);

    addOptionsGroup(container, 'Downloads', `
        <label class="options-field">Folder in Downloads <input type="text" id="filepath"></label>
        <label class="options-field">File prefix <input type="text" id="fileprefix"></label>
        <div id="legacy-session-name">
            <label class="options-field">Session name <input type="text" id="sessionname"></label>
        </div>
        <label class="options-field">Folder structure
            <select id="folderStructure">
                <option value="nested">Nested folders (2025/12/28/session)</option>
                <option value="flat">Flat folder (2025-12-28-session)</option>
            </select>
        </label>
    `);

    const footer = document.createElement('div');
    footer.className = 'options-footer control-row';
    if (!saveOnLeave) {
        const saveBtn = document.createElement('button');
        saveBtn.id = 'save';
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save';
        saveBtn.addEventListener('click', () => saveOptions());
        footer.append(statusDiv, saveBtn);
    }
    footer.append(defaultsBtn);
    container.append(footer);
}

function showActionsHistoryCapacity(container) {
    const input = container.querySelector('#actions-history-limit');
    const group = input.closest('details');
    const capacity = container.querySelector('#actions-history-capacity');
    const usage = container.querySelector('#extension-session-usage');
    let stats;
    let refreshTimer;
    let refreshId = 0;

    function renderCapacity() {
        if (!stats || !input.validity.valid) return;
        const {total, estimatedCapacity} = stats;
        const limit = actionsHistoryLimit(input.valueAsNumber);
        const saved = `${total.toLocaleString()} actions in memory.`;
        if (limit !== null && limit < total) {
            capacity.textContent = `${saved} Saving this limit removes the oldest ${(total - limit).toLocaleString()}.`;
        } else if (limit === 0) {
            capacity.textContent = 'Actions History is off at this limit.';
        } else if (estimatedCapacity === null) {
            capacity.textContent = `${saved} The storage estimate appears after the first action.`;
        } else {
            const effectiveLimit = Math.min(limit ?? Infinity, estimatedCapacity);
            capacity.textContent = `${saved} Estimated capacity ${effectiveLimit.toLocaleString()} total, with room for ${(effectiveLimit - total).toLocaleString()} more before the oldest are replaced.`;
        }
    }

    function refresh() {
        if (!group.open || container.hidden || refreshTimer !== undefined) return;
        refreshTimer = setTimeout(async () => {
            refreshTimer = undefined;
            const id = ++refreshId;
            try {
                const history = await chrome.runtime.sendMessage({method: 'readActionsHistory', summary: true});
                if (id !== refreshId) return;
                if (history?.error || !history) throw new Error('Actions History is unavailable.');
                stats = history;
                renderCapacity();
                const formatBytes = bytes => {
                    if (bytes < 1024) return `${bytes} B`;
                    const [unit, divisor] = bytes < 1024 ** 2 ? ['KiB', 1024] : ['MiB', 1024 ** 2];
                    return `${(bytes / divisor).toLocaleString(undefined, {maximumFractionDigits: 2})} ${unit}`;
                };
                usage.textContent = `Chrome session storage uses ${formatBytes(stats.used)} of ${formatBytes(stats.quota)}. History uses ${formatBytes(stats.historyBytes)}.`;
            } catch {
                if (id === refreshId) capacity.textContent = 'Usage is unavailable.';
            }
        }, 200);
    }

    input.addEventListener('input', renderCapacity);
    group.addEventListener('toggle', refresh);
    new MutationObserver(refresh).observe(container, {attributeFilter: ['hidden']});
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'session' || (area === 'local' && changes.observatron)) refresh();
    });
}

function addOptionsGroup(container, label, markup) {
    const group = document.createElement('details');
    group.className = 'options-group';
    const heading = document.createElement('summary');
    heading.textContent = label;
    const content = document.createElement('div');
    content.className = 'options-group-content';
    content.innerHTML = markup;
    group.append(heading, content);
    container.append(group);
    return content;
}

function reviewOutputChoices(enable, name, label, notesLabel, reportLabel) {
    const choices = document.createElement('fieldset');
    choices.id = `${name}-options`;
    choices.setAttribute('aria-label', label);
    choices.style.cssText = 'margin-inline-start: 1.5rem; padding: 0; border: 0;';
    for (const [value, text] of [['notes', notesLabel], ['report', reportLabel]]) {
        const choice = document.createElement('label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = name;
        radio.value = value;
        radio.checked = value === 'report';
        choice.append(radio, ` ${text}`);
        choices.append(choice, document.createElement('br'));
    }
    choices.disabled = !enable.checked;
    enable.addEventListener('change', () => { choices.disabled = !enable.checked; });
    return choices;
}

function showReviewOutput(name, output, enabled) {
    const value = output === 'notes' ? 'notes' : 'report';
    document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true;
    document.getElementById(`${name}-options`).disabled = !enabled;
}

function buildNetworkIgnoreOptions(container) {
    const section = document.createElement('section');
    section.className = 'options-network-ignores';
    const heading = document.createElement('h3');
    heading.id = 'url-ignore-heading';
    heading.textContent = 'URL Ignore Lists';
    section.setAttribute('aria-labelledby', heading.id);
    const description = document.createElement('p');
    description.id = 'url-ignore-instructions';
    description.textContent = 'Enter one pattern per line. Saved patterns apply to manual and automatic monitoring.';
    const details = document.createElement('details');
    details.innerHTML = `<summary>URL pattern syntax</summary><ul>
        <li><code>https://example.com/health</code> matches the full request URL, including any query string.</li>
        <li><code>"https://example.com/health"</code> matches exactly, preserving everything inside the quotes.</li>
        <li><code>?/health</code> matches anywhere in the request URL.</li>
        <li><code>* ^https://[^/]+/health$</code> uses a JavaScript regular expression.</li>
    </ul>`;
    section.append(heading, description, details);
    for (const [kind, label] of Object.entries(networkMonitorLabels)) {
        const field = document.createElement('label');
        const input = document.createElement('textarea');
        input.id = `saved-${kind}-ignored-urls`;
        input.rows = 4;
        input.spellcheck = false;
        input.setAttribute('aria-describedby', description.id);
        field.append(`${label} ignored URLs`, input);
        section.append(field);
    }
    container.append(section);
}

function buildSavedTrafficRulesUI(container) {
    const section = document.createElement('section');
    section.setAttribute('aria-labelledby', 'saved-traffic-rules-heading');
    section.innerHTML = `
        <h3 id="saved-traffic-rules-heading">Saved Traffic Rules</h3>
        <p>These rules are available the next time you start Traffic Monitor.</p>
        <form>
            <label for="saved-traffic-rule-input">New rules (one per line)</label>
            <details id="saved-traffic-rule-syntax">
                <summary>Rule syntax</summary>
                <ul>
                    <li><code>name = text</code> matches a literal substring.</li>
                    <li><code>name = " text "</code> preserves the spaces inside the quotes.</li>
                    <li><code>name = ""ok""</code> matches <code>"ok"</code>. Type the inner quotes directly.</li>
                    <li><code>name * pattern</code> uses a JavaScript regular expression.</li>
                </ul>
            </details>
            <textarea id="saved-traffic-rule-input" aria-describedby="saved-traffic-rule-syntax" rows="3" cols="44" spellcheck="false" required></textarea><br>
            <button type="submit">Add to Saved Rules</button>
        </form>
        <p id="saved-traffic-rules-status" role="status"></p>
        <p id="saved-traffic-rules-empty" hidden>No saved traffic rules.</p>
        <ul id="saved-traffic-rules" aria-label="Saved traffic rules"></ul>`;
    container.appendChild(section);

    const form = section.querySelector('form');
    const input = section.querySelector('textarea');
    const add = form.querySelector('button');
    const list = section.querySelector('#saved-traffic-rules');
    const status = section.querySelector('#saved-traffic-rules-status');
    const empty = section.querySelector('#saved-traffic-rules-empty');

    form.addEventListener('submit', async event => {
        event.preventDefault();
        input.readOnly = true;
        add.disabled = true;
        try {
            const rules = parseTrafficRules(input.value);
            if (!rules.length) throw new Error('Enter at least one search rule.');
            await changeSavedTrafficRules('add', rules);
            input.value = '';
            status.textContent = 'Traffic rules saved.';
        } catch (error) {
            status.textContent = error.message;
        } finally {
            input.readOnly = false;
            add.disabled = false;
            input.focus();
        }
    });

    let receivedUpdate = false;
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'local' || !changes[savedTrafficRulesKey]) return;
        receivedUpdate = true;
        renderRules(changes[savedTrafficRulesKey].newValue || []);
    });
    getSavedTrafficRules().then(rules => {
        if (!receivedUpdate) renderRules(rules);
    }).catch(() => {
        if (!receivedUpdate) status.textContent = 'Could not load saved traffic rules.';
    });

    function renderRules(rules) {
        empty.hidden = rules.length > 0;
        list.replaceChildren(...rules.map(rule => {
            const item = document.createElement('li');
            const text = document.createElement('code');
            text.textContent = formatTrafficRule(rule);
            text.style.whiteSpace = 'pre-wrap';
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = 'Remove';
            remove.setAttribute('aria-label', `Remove ${text.textContent}`);
            remove.addEventListener('click', async () => {
                remove.disabled = true;
                try {
                    await changeSavedTrafficRules('remove', [rule]);
                    status.textContent = 'Traffic rule removed.';
                } catch (error) {
                    status.textContent = error.message;
                    remove.disabled = false;
                    remove.focus();
                }
            });
            item.append(text, ' ', remove);
            return item;
        }));
    }
}

let options = getDefaultOptions();
let optionsFormBaseline;
let optionsStatusTimer;

function updateSidepanelAppearance() {
    const size = document.getElementById('sidepanel-text-size').value;
    const scale = document.getElementById('sidepanel-text-scale');
    document.getElementById('sidepanel-custom-text-size').hidden = size !== 'custom';
    if (!document.getElementById('options-container').hasAttribute('data-save-on-leave')) return;

    const root = document.documentElement;
    const sizeChanged = root.dataset.sidepanelTextSize !== size;
    root.dataset.sidepanelTheme = document.getElementById('sidepanel-theme').value;
    root.dataset.sidepanelTextSize = size;
    if (scale.validity.valid) root.style.setProperty('--sidepanel-text-scale', scale.valueAsNumber / 100);
    if (sizeChanged) void refreshPanelTextZoom();
}

function populateCompatibilityReleases(select) {
    select.add(new Option('Skip this browser', ''));
    const formatter = new Intl.DateTimeFormat(undefined, {year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC'});
    let group;
    for (const [version, date] of compatibilityReleases[select.dataset.compatibilityVersion]) {
        const year = date.slice(0, 4);
        if (group?.label !== year) {
            group = document.createElement('optgroup');
            group.label = year;
            select.append(group);
        }
        group.append(new Option(`${version} · ${formatter.format(new Date(date))}`, version));
    }
}

function showCompatibilityVersions(versions) {
    const saved = Object.fromEntries(compatibilityTargets(versions).map(({name, version}) => [name, version]));
    for (const select of document.querySelectorAll('[data-compatibility-version]')) {
        const value = saved[select.dataset.compatibilityVersion] ?? '';
        select.querySelector('option[data-saved-version]')?.remove();
        if (value && ![...select.options].some(option => option.value === value)) {
            const option = new Option(`${value} · saved target`, value);
            option.dataset.savedVersion = '';
            select.insertBefore(option, select.querySelector('optgroup'));
        }
        select.value = value;
    }
}

function readOptionsForm() {
    const newOptions = new Options();
    for (const select of document.querySelectorAll('#sidepanel-appearance select')) {
        newOptions[select.name] = select.value;
    }
    const scale = document.getElementById('sidepanel-text-scale');
    newOptions.sidepanelTextScale = scale.validity.valid ? scale.valueAsNumber : null;
    newOptions.limitObservedDomains = document.getElementById('limit-observed-domains').checked;
    newOptions.observedDomains = observedDomainPatterns(document.getElementById('observed-domains').value).join('\n');
    newOptions.setOnResizeEvent(document.getElementById('onresize').checked);
    newOptions.setOnScrollEvent(document.getElementById('onscroll').checked);
    newOptions.setOnPageLoad(document.getElementById('onpageload').checked);
    newOptions.setOnPageUpdated(document.getElementById('onpageupdated').checked);
    newOptions.setOnDoubleClickShot(document.getElementById('ondoubleclick').checked);
    newOptions.setOnPostSubmit(document.getElementById('onpostformsubmit').checked);
    newOptions.setOnPageLoadDetectHtmlComments(document.getElementById('onpageloaddetecthtmlcomments').checked);
    newOptions.setHtmlCommentsOutput(document.querySelector('input[name="html-comments-output"]:checked').value);
    newOptions.setOnPageLoadAccessibilityReview(document.getElementById('onpageloadaccessibilityreview').checked);
    newOptions.setAccessibilityOutput(document.querySelector('input[name="accessibility-output"]:checked').value);
    newOptions.onPageLoadPerformanceReview = document.getElementById('on-page-load-performance-review').checked;
    newOptions.performanceResourceLimits = Object.fromEntries([...document.querySelectorAll('[data-performance-limit]')]
        .filter(input => input.value || !input.validity.valid)
        .map(input => [input.dataset.performanceLimit, input.validity.valid ? input.valueAsNumber : null]));
    newOptions.compatibilityBrowserVersions = Object.fromEntries([...document.querySelectorAll('[data-compatibility-version]')]
        .filter(select => select.value).map(select => [select.dataset.compatibilityVersion, select.value]));
    newOptions.autoConsoleLogging = document.getElementById('auto-console-logging').checked;
    newOptions.consoleOutput = document.querySelector('input[name="console-output"]:checked').value;
    newOptions.autoTrafficMonitoring = document.getElementById('auto-traffic-monitoring').checked;
    newOptions.trafficOutput = document.querySelector('input[name="traffic-output"]:checked').value;
    newOptions.autoNetworkErrors = document.getElementById('auto-network-errors').checked;
    newOptions.networkErrorsOutput = document.querySelector('input[name="network-errors-output"]:checked').value;
    const slowRequestLimit = document.getElementById('network-slow-request-ms');
    newOptions.networkSlowRequestMs = slowRequestLimit.validity.valid ? networkSlowRequestLimit(slowRequestLimit.valueAsNumber) : null;
    for (const [kind, option] of Object.entries(networkIgnoreOptions)) {
        newOptions[option] = document.getElementById(`saved-${kind}-ignored-urls`).value;
    }
    newOptions.setOnReportBrokenLinks(document.getElementById('onreportbrokenlinks').checked);
    newOptions.setOnReportBrokenImages(document.getElementById('onreportbrokenimages').checked);
    newOptions.brokenLinksOutput = document.querySelector('input[name="broken-links-output"]:checked').value;
    newOptions.brokenImagesOutput = document.querySelector('input[name="broken-images-output"]:checked').value;
    newOptions.setOnPageMutation(document.getElementById('onpagemutation').checked);
    newOptions.setOnInputChanges(document.getElementById('oninputchanges').checked);
    newOptions.setOnClickEvents(document.getElementById('onclickevents').checked);
    const historyLimit = document.getElementById('actions-history-limit');
    newOptions.captureActionInputValues = document.getElementById('capture-action-input-values').checked;
    newOptions.actionsHistoryLimit = historyLimit.validity.badInput || !historyLimit.validity.valid ||
        (historyLimit.value !== '' && actionsHistoryLimit(historyLimit.valueAsNumber) === null)
        ? undefined : actionsHistoryLimit(historyLimit.valueAsNumber);

    newOptions.setScrollingTimeoutMilliseconds(document.getElementById('scrolling_timeout').value);
    newOptions.setResizeTimeoutMilliseconds(document.getElementById('resize_timeout').value);
    newOptions.setReportBrokenLinksTimeoutMs(document.getElementById('report_broken_links_timeout').value);
    newOptions.setReportBrokenLinksCheckDelayMs(document.getElementById('report_broken_links_delay').value);
    newOptions.setReportBrokenImagesTimeoutMs(document.getElementById('report_broken_images_timeout').value);
    newOptions.setReportBrokenImagesCheckDelayMs(document.getElementById('report_broken_images_delay').value);

    newOptions.setFilePath(document.getElementById('filepath').value);
    newOptions.setFilePrefix(document.getElementById('fileprefix').value);
    newOptions.setSessionName(document.getElementById('sessionname').value);
    newOptions.setFolderStructure(document.getElementById('folderStructure').value);
    return newOptions;
}

function editedOptions() {
    if (!optionsFormBaseline) return {};
    const current = readOptionsForm();
    const edits = {};
    for (const key of Object.keys(getDefaultOptions())) {
        if (key === 'engaged') continue;
        const changed = ['performanceResourceLimits', 'compatibilityBrowserVersions'].includes(key)
            ? JSON.stringify(current[key]) !== JSON.stringify(optionsFormBaseline[key])
            : current[key] !== optionsFormBaseline[key];
        if (changed) edits[key] = current[key];
    }
    return edits;
}

function saveOptionsOnLeave() {
    const edits = editedOptions();
    if (Object.keys(edits).length) return saveOptions(edits);
    if (optionsFormBaseline) showStoredOptions(options);
    return true;
}

async function saveOptions(edits = editedOptions()) {
    const container = document.getElementById('options-container');
    const status = document.getElementById('status');
    const focused = document.activeElement;
    clearTimeout(optionsStatusTimer);
    if (Object.hasOwn(edits, 'actionsHistoryLimit') && edits.actionsHistoryLimit === undefined) {
        const input = document.getElementById('actions-history-limit');
        status.textContent = 'Enter a whole number of at least 0 for Actions History or leave it blank for automatic capacity.';
        input.closest('details').open = true;
        input.focus();
        return false;
    }
    if (edits.networkSlowRequestMs === null) {
        const input = document.getElementById('network-slow-request-ms');
        status.textContent = 'Enter a positive whole number of milliseconds, or leave it blank.';
        input.closest('details').open = true;
        input.focus();
        return false;
    }
    const invalidAuditSetting = container.querySelector('[data-performance-limit]:invalid');
    if (invalidAuditSetting) {
        status.textContent = 'Enter a resource size limit of 1 to 1048576 KiB, or leave it blank.';
        invalidAuditSetting.closest('details').open = true;
        invalidAuditSetting.focus();
        return false;
    }
    if (edits.sidepanelTextScale === null) {
        if (document.getElementById('sidepanel-text-size').value === 'custom') {
            status.textContent = 'Enter a custom text size from 50% to 300%.';
            document.getElementById('sidepanel-text-scale').focus();
            return false;
        }
        delete edits.sidepanelTextScale;
    }
    for (const [kind, option] of Object.entries(networkIgnoreOptions)) {
        if (!Object.hasOwn(edits, option)) continue;
        try {
            compileIgnoredUrls(edits[option]);
        } catch (error) {
            status.textContent = `${networkMonitorLabels[kind]} ignored URLs. ${error.message}`;
            const input = document.getElementById(`saved-${kind}-ignored-urls`);
            input.closest('details').open = true;
            input.focus();
            return false;
        }
    }
    container.inert = true;
    try {
        if (Object.keys(edits).length) {
            const result = await chrome.runtime.sendMessage({method: 'saveObservatronOptions', edits});
            if (!result?.success) throw new Error(result?.error || 'Observatron did not confirm the option changes.');
            showStoredOptions(result.options, true);
        }
        status.textContent = 'Options saved.';
        optionsStatusTimer = setTimeout(() => { status.textContent = ''; }, 750);
        return true;
    } catch (error) {
        console.error('Error saving options:', error);
        status.textContent = 'Could not save your changes. Try again.';
        return false;
    } finally {
        container.inert = false;
        if (container.contains(focused)) focused.focus();
    }
}

function showStoredOptions(stored, savedLocally = false) {
    options = {...getDefaultOptions(), ...migratePageReviewOptions(stored)};
    if (!savedLocally && Object.keys(editedOptions()).length) {
        setHeadingOnPage();
        return;
    }
    displayObservatronOptionsOnGUI(options);
    optionsFormBaseline = readOptionsForm();
}

function displayObservatronOptionsOnGUI(options){
  //console.log(options);

    for (const select of document.querySelectorAll('#sidepanel-appearance select')) {
        select.value = options[select.name];
        if (!select.value) select.value = getDefaultOptions()[select.name];
    }
    const scale = document.getElementById('sidepanel-text-scale');
    scale.value = options.sidepanelTextScale;
    if (!scale.validity.valid) scale.value = getDefaultOptions().sidepanelTextScale;
    updateSidepanelAppearance();

   document.getElementById('limit-observed-domains').checked = options.limitObservedDomains;
   document.getElementById('observed-domains').value = options.observedDomains;
   document.getElementById('onscroll').checked = options.onScrollEvent;
   document.getElementById('onresize').checked = options.onResizeEvent;
   document.getElementById('onpageload').checked = options.onPageLoad;
   document.getElementById('onpageupdated').checked = options.onPageUpdated;
   document.getElementById('ondoubleclick').checked = options.onDoubleClickShot;
   document.getElementById('onpostformsubmit').checked = options.onPostSubmit;
    document.getElementById('onpageloaddetecthtmlcomments').checked = options.onPageLoadDetectHtmlComments;
    showReviewOutput('html-comments-output', options.htmlCommentsOutput, options.onPageLoadDetectHtmlComments);
    document.getElementById('onpageloadaccessibilityreview').checked = options.onPageLoadAccessibilityReview;
    showReviewOutput('accessibility-output', options.accessibilityOutput, options.onPageLoadAccessibilityReview);
    document.getElementById('on-page-load-performance-review').checked = options.onPageLoadPerformanceReview;
    for (const input of document.querySelectorAll('[data-performance-limit]')) {
        input.value = options.performanceResourceLimits?.[input.dataset.performanceLimit] ?? '';
    }
    showCompatibilityVersions(options.compatibilityBrowserVersions);
    document.getElementById('auto-console-logging').checked = options.autoConsoleLogging;
    showReviewOutput('console-output', options.consoleOutput, options.autoConsoleLogging);
    document.getElementById('auto-traffic-monitoring').checked = options.autoTrafficMonitoring;
    showReviewOutput('traffic-output', options.trafficOutput, options.autoTrafficMonitoring);
    document.getElementById('auto-network-errors').checked = options.autoNetworkErrors;
    showReviewOutput('network-errors-output', options.networkErrorsOutput, options.autoNetworkErrors);
    document.getElementById('network-slow-request-ms').value = networkSlowRequestLimit(options.networkSlowRequestMs) || '';
    for (const [kind, option] of Object.entries(networkIgnoreOptions)) {
        document.getElementById(`saved-${kind}-ignored-urls`).value = options[option];
    }
    document.getElementById('onreportbrokenlinks').checked = options.reportBrokenLinks;
    document.getElementById('onreportbrokenimages').checked = options.reportBrokenImages;
    showReviewOutput('broken-links-output', options.brokenLinksOutput, options.reportBrokenLinks);
    showReviewOutput('broken-images-output', options.brokenImagesOutput, options.reportBrokenImages);
    document.getElementById('onpagemutation').checked = options.onPageMutation;
    document.getElementById('oninputchanges').checked = options.onInputChanges;
    document.getElementById('onclickevents').checked = options.onClickEvents;
    document.getElementById('actions-history-limit').value = actionsHistoryLimit(options.actionsHistoryLimit) ?? '';
    document.getElementById('capture-action-input-values').checked = options.captureActionInputValues === true;
    document.getElementById('filepath').value = options.filepath;
    document.getElementById('fileprefix').value = options.fileprefix;
    document.getElementById('sessionname').value = options.sessionName;
    document.getElementById('folderStructure').value = options.folderStructure;
    document.getElementById('scrolling_timeout').value = options.scrolling_timeout_milliseconds;
    document.getElementById('resize_timeout').value = options.resize_timeout_milliseconds;
    document.getElementById('report_broken_links_timeout').value = options.reportBrokenLinksTimeoutMs;
    document.getElementById('report_broken_links_delay').value = options.reportBrokenLinksCheckDelayMs;
    document.getElementById('report_broken_images_timeout').value = options.reportBrokenImagesTimeoutMs;
    document.getElementById('report_broken_images_delay').value = options.reportBrokenImagesCheckDelayMs;
  
  setHeadingOnPage();

}

function set_defaults_on_gui(){

  // todo have the defaults in a shared file if possible
  var defaultOptions = new Options();

  displayObservatronOptionsOnGUI(defaultOptions);
}

function setHeadingOnPage(){

    var textToRender = "The Observatron - version " + chrome.runtime.getManifest().version;
    textToRender = textToRender + (options.engaged ? " (On)" : " (Off)");

    document.getElementById('optionsheading').innerHTML = textToRender;
}

/*
  Setup the page
*/

document.addEventListener('DOMContentLoaded', function() {
    buildOptionsUI('options-container');
    showStoredOptions();
    document.getElementById('defaults').addEventListener('click', set_defaults_on_gui);

    let newerOptionsReceived = false;
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.observatron) {
            newerOptionsReceived = true;
            showStoredOptions(changes.observatron.newValue);
        }
        if (area === 'local' && changes.observatron_sessions) {
            document.getElementById('legacy-session-name').hidden = Boolean(changes.observatron_sessions.newValue?.length);
        }
    });
    chrome.storage.local.get(['observatron', 'observatron_sessions']).then(({observatron, observatron_sessions}) => {
        if (!newerOptionsReceived) showStoredOptions(observatron);
        document.getElementById('legacy-session-name').hidden = Boolean(observatron_sessions?.length);
    }).catch(error => console.error('Error loading options:', error));
});
