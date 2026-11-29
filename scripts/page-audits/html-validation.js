import {HtmlValidate} from 'html-validate/browser';

const validator = new HtmlValidate({extends: ['html-validate:recommended']});

window.addEventListener('message', async event => {
    if (event.source !== window.parent || !event.origin.startsWith('chrome-extension://')) return;
    const {id, markup} = event.data ?? {};
    if (typeof id !== 'string' || typeof markup !== 'string') return;
    try {
        const {results} = await validator.validateString(markup);
        const messages = results.flatMap(result => result.messages);
        const findings = messages.slice(0, 200).map(({ruleId, message, severity, line, column, offset, size, selector}) => ({
            ruleId, message, severity, line, column, selector,
            snippet: markup.slice(Math.max(0, offset - 50), offset + Math.min(size ?? 0, 180) + 50)
        }));
        event.source.postMessage({id, findings, total: messages.length}, event.origin);
    } catch (error) {
        event.source.postMessage({id, error: error.message}, event.origin);
    }
});
