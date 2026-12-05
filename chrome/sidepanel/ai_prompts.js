'use strict';

const aiPrompts = (() => {
    const list = document.getElementById('ai-prompt-list');
    const template = document.getElementById('ai-prompt-template');
    const status = document.getElementById('ai-prompts-status');
    const retry = document.getElementById('retry-ai-prompts');
    const variablePattern = /\[(CURRENT DOMAIN|CURRENT URL|SESSION CHARTER|SESSION NAME)\]/g;
    const noCharter = 'No session charter set.';
    const fieldLabels = {
        'CURRENT DOMAIN': 'Current domain',
        'CURRENT URL': 'Current URL',
        'SESSION CHARTER': 'Session charter',
        'SESSION NAME': 'New session name'
    };
    const entries = [];
    const overrides = new Map();
    let loading = false;
    let copying = false;

    function defaultsFor(tab, charter) {
        const values = {'SESSION CHARTER': charter?.trim() ? charter : noCharter};
        try {
            const page = new URL(tab?.url);
            if (page.protocol === 'http:' || page.protocol === 'https:') {
                values['CURRENT DOMAIN'] = page.hostname;
                values['CURRENT URL'] = tab.url;
            }
        } catch {
            // Keep page fields unresolved if Chrome has no usable URL yet.
        }
        return values;
    }

    function refreshFields() {
        if (!entries.length) return;
        const defaults = defaultsFor(shownPanelTab, activeObservatronSession(knownSessions)?.charter);
        for (const entry of entries) {
            for (const [field, input] of entry.inputs) {
                const value = overrides.get(field) ?? defaults[field] ?? '';
                if (input.value !== value) input.value = value;
            }
            const hasOverrides = [...entry.inputs.keys()].some(field => overrides.has(field));
            entry.reset.disabled = !hasOverrides;
            entry.overrideStatus.hidden = !hasOverrides;
        }
    }

    function setCopying(value) {
        copying = value;
        for (const entry of entries) {
            if (value) entry.copy.setAttribute('aria-disabled', 'true');
            else entry.copy.removeAttribute('aria-disabled');
            entry.fields.disabled = value;
        }
    }

    function showStatus(element, message, error = false) {
        element.textContent = message;
        element.toggleAttribute('data-error', error);
    }

    async function readAsset(file) {
        const response = await fetch(chrome.runtime.getURL(`prompts/${file}`));
        if (!response.ok) throw new Error(`Could not load ${file}.`);
        return response.text();
    }

    function parsePrompt(markdown) {
        const [, frontMatter, body] = markdown.replace(/\r\n/g, '\n')
            .match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];
        const title = frontMatter?.match(/^title:[ \t]*(.*)$/m)?.[1].trim();
        const summary = frontMatter?.match(/^summary:[ \t]*(.*)$/m)?.[1].trim();
        const sourceUrl = frontMatter?.match(/^source_url:[ \t]*(https?:\/\/\S+)[ \t]*$/m)?.[1];
        const sourceDescription = frontMatter?.match(/^source_description:[ \t]*(.*)$/m)?.[1].trim();
        if (!title || !summary || !body?.trim()) throw new Error('Invalid prompt metadata or body.');
        return {title, summary, sourceUrl, sourceDescription, body: body.trim()};
    }

    function addPrompt({title, summary, sourceUrl, sourceDescription, body}) {
        const card = template.content.firstElementChild.cloneNode(true);
        const copy = card.querySelector('.ai-prompt-copy');
        const reset = card.querySelector('.ai-prompt-reset');
        const fields = card.querySelector('.ai-prompt-fields');
        const inputsContainer = card.querySelector('.ai-prompt-inputs');
        const overrideStatus = card.querySelector('.ai-prompt-overrides');
        const copyStatus = card.querySelector('.ai-prompt-status');
        const variables = Object.keys(fieldLabels).filter(field => body.includes(`[${field}]`));
        const entry = {inputs: new Map(), copy, fields, reset, overrideStatus};
        entries.push(entry);

        card.querySelector('.ai-prompt-title').textContent = title;
        card.querySelector('.ai-prompt-summary').textContent = summary;
        card.querySelector('.ai-prompt-preview').textContent = body;
        if (sourceUrl && sourceDescription) {
            const source = card.querySelector('.ai-prompt-source');
            const link = source.querySelector('a');
            link.href = sourceUrl;
            link.textContent = sourceDescription;
            source.hidden = false;
        }
        card.querySelector('summary').setAttribute('aria-label', `View prompt and fields for ${title}`);
        copy.setAttribute('aria-label', `Copy prompt: ${title}`);
        fields.hidden = !variables.length;

        for (const field of variables) {
            const label = document.createElement('label');
            label.textContent = fieldLabels[field];
            const input = document.createElement(field === 'SESSION CHARTER' ? 'textarea' : 'input');
            if (field === 'SESSION CHARTER') input.rows = 4;
            else {
                input.placeholder = field === 'SESSION NAME' ? 'Enter a name for the new session' : 'No current web page';
                input.autocomplete = 'off';
                input.spellcheck = false;
            }
            input.addEventListener('input', () => {
                overrides.set(field, input.value);
                refreshFields();
                showStatus(copyStatus, '');
            });
            label.append(input);
            inputsContainer.append(label);
            entry.inputs.set(field, input);
        }

        reset.addEventListener('click', () => {
            for (const field of variables) overrides.delete(field);
            refreshFields();
            showStatus(copyStatus, '');
        });

        copy.addEventListener('click', async () => {
            if (copying) return;
            setCopying(true);
            showStatus(copyStatus, '');
            try {
                const [tab, {observatron_sessions}] = await Promise.all([
                    getPanelTab().catch(() => undefined),
                    chrome.storage.local.get('observatron_sessions')
                ]);
                const defaults = defaultsFor(tab, activeObservatronSession(observatron_sessions ?? [])?.charter);
                let missingValue = false;
                const text = body.replace(variablePattern, (token, field) => {
                    if (overrides.has(field)) return overrides.get(field);
                    if (defaults[field] !== undefined) return defaults[field];
                    missingValue = true;
                    return token;
                });
                await navigator.clipboard.writeText(text);
                for (const field of variables) overrides.delete(field);
                refreshFields();
                showStatus(copyStatus, missingValue
                    ? 'Copied. Unfilled fields were left as placeholders.'
                    : 'Copied to clipboard.');
            } catch {
                showStatus(copyStatus, 'Could not copy the prompt. Try again.', true);
            } finally {
                setCopying(false);
            }
        });
        list.append(card);
    }

    async function load() {
        if (loading || entries.length) return;
        loading = true;
        retry.hidden = true;
        showStatus(status, 'Loading prompts…');
        try {
            const files = JSON.parse(await readAsset('index.json'));
            if (!Array.isArray(files) || !files.length || files.some(file => !/^[a-z0-9-]+\.md$/.test(file))) {
                throw new Error('Invalid prompt index.');
            }
            const prompts = await Promise.all(files.map(async file => parsePrompt(await readAsset(file))));
            prompts.forEach(addPrompt);
            refreshFields();
            showStatus(status, '');
        } catch {
            showStatus(status, 'Could not load the prompt library.', true);
            retry.hidden = false;
        } finally {
            loading = false;
        }
    }

    retry.addEventListener('click', () => void load());
    return {load, refreshFields};
})();
