import {parse} from 'acorn';
import detectFeatures from 'es-check-feature-detector';

self.onmessage = ({data: {scripts, targets}}) => {
    const findings = [];
    let unparsed = 0;
    for (const {code, isModule, url, line} of scripts) {
        const sourceType = isModule ? 'module' : 'script';
        let ast;
        try {
            ast = parse(code, {ecmaVersion: 'latest', sourceType});
        } catch {
            unparsed++;
            continue;
        }
        try {
            // A latest-language baseline leaves the selected browser versions in charge of findings.
            detectFeatures(code, Infinity, sourceType, new Set(), {ast, targetBrowsers: targets, checkForPolyfills: true});
        } catch (error) {
            if (!error.features) {
                unparsed++;
                continue;
            }
            for (const feature of error.features) {
                const browsers = error.browserDetails[feature];
                if (browsers?.length) findings.push({url, line, feature, browsers});
            }
        }
    }
    self.postMessage({findings, checked: scripts.length - unparsed, unparsed});
};
