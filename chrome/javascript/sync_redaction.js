'use strict';

(() => {
    const syncBodyLimit = 128 * 1024;
    const sensitiveSyncField = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|password|passwd|pwd|passphrase|access[_-]?token|refresh[_-]?token|token|id[_-]?token|client[_-]?secret|secret|csrf[_-]?token|session[_-]?id|private[_-]?key)$/i;

    function syncRedactText(value) {
        return value
            .replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:\s*[^\r\n]+/gi, '$1: [redacted]')
            .replace(/\b(Bearer|Basic)\s+[\w.+/=~-]+/gi, '$1 [redacted]')
            .replace(/(["']?)(password|passwd|pwd|passphrase|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|csrf[_-]?token|token|secret)\1(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^&\s,;<>}]+)/gi, '$1$2$1$3[redacted]');
    }

    function syncRedactUrl(value) {
        try {
            const url = new URL(value);
            if (!/^https?:$/.test(url.protocol)) return syncRedactText(value);
            let changed = Boolean(url.username || url.password);
            url.username = '';
            url.password = '';
            for (const key of new Set(url.searchParams.keys())) {
                if (sensitiveSyncField.test(key)) { url.searchParams.set(key, '[redacted]'); changed = true; }
            }
            const fragment = syncRedactText(url.hash);
            if (fragment !== url.hash) { url.hash = fragment; changed = true; }
            return changed ? url.href : value;
        } catch { return syncRedactText(value); }
    }

    function syncRedactValue(value) {
        if (Array.isArray(value)) return value.map(syncRedactValue);
        if (typeof value === 'string') return /^https?:\/\//i.test(value) ? syncRedactUrl(value) : syncRedactText(value);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
            [key, sensitiveSyncField.test(key) ? '[redacted]' : syncRedactValue(entry)]));
    }

    function syncTextBody(text, mime, enabled, encoded = false) {
        if (!enabled) return {state: 'disabled'};
        if (encoded || !(mime && /^(?:text\/|application\/(?:[a-z0-9.-]+\+)?(?:json|xml|javascript|graphql|x-www-form-urlencoded)(?:\s*;|$))/i.test(mime))) {
            return {state: 'omitted'};
        }
        if (typeof text !== 'string') return {state: 'unavailable'};
        let redacted = text;
        if (/json/i.test(mime)) {
            try {
                const parsed = JSON.parse(text);
                const original = JSON.stringify(parsed);
                const cleaned = JSON.stringify(syncRedactValue(parsed));
                if (cleaned !== original) redacted = cleaned;
            } catch { redacted = syncRedactText(text); }
        } else if (/x-www-form-urlencoded/i.test(mime)) {
            const fields = new URLSearchParams(text);
            for (const key of new Set(fields.keys())) {
                if (sensitiveSyncField.test(key)) fields.set(key, '[redacted]');
            }
            const cleaned = fields.toString();
            if (cleaned !== new URLSearchParams(text).toString()) redacted = cleaned;
            else redacted = syncRedactText(text);
        } else redacted = syncRedactText(text);
        const bytes = new TextEncoder().encode(redacted);
        return {state: bytes.length > syncBodyLimit ? 'truncated' : (redacted !== text ? 'redacted' : 'retained'),
            redacted: redacted !== text, text: new TextDecoder().decode(bytes.slice(0, syncBodyLimit))};
    }

    globalThis.observatronSyncRedaction = {syncRedactText, syncRedactUrl, syncRedactValue, syncTextBody};
})();
