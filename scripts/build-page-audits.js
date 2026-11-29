import {build} from 'esbuild';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';

const require = createRequire(import.meta.url);
const output = 'chrome/vendor/page-audits';
const esCheck = dirname(require.resolve('es-check'));
const browserData = require('@mdn/browser-compat-data');
const {metafile} = await build({
    entryPoints: ['compatibility', 'html-validation', 'web-vitals'].map(name => `scripts/page-audits/${name}.js`),
    alias: {'es-check-feature-detector': resolve(esCheck, 'core/detectFeatures.js')},
    outdir: output,
    entryNames: '[name].min',
    target: 'chrome120',
    platform: 'browser',
    format: 'iife',
    bundle: true,
    minify: true,
    legalComments: 'eof',
    metafile: true
});

const releases = Object.fromEntries(['chrome', 'edge', 'firefox', 'safari', 'safari_ios'].map(browser => [
    browser, Object.entries(browserData.browsers[browser].releases)
        .filter(([, release]) => release.release_date >= '2025-01-01' && ['retired', 'current', 'esr'].includes(release.status))
        .map(([version, release]) => [version, release.release_date])
        .sort(([, a], [, b]) => b.localeCompare(a))
]));
const releaseLists = Object.entries(releases).map(([browser, versions]) =>
    `    ${browser}: [\n${versions.map(entry => `        ${JSON.stringify(entry)}`).join(',\n')}\n    ]`);
await writeFile(`${output}/compatibility-releases.js`,
    `// Stable release dates from @mdn/browser-compat-data ${browserData.__meta.version}.\n` +
    `const compatibilityReleases = {\n${releaseLists.join(',\n')}\n};\n`);

const packages = new Set(['node_modules/@mdn/browser-compat-data']);
for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) packages.add(match[1]);
}
const notices = [];
for (const folder of [...packages].sort()) {
    const {name, version, license} = JSON.parse(await readFile(`${folder}/package.json`, 'utf8'));
    const files = (await readdir(folder)).filter(file => /^(LICEN[CS]E|NOTICE|COPYING)([.-].*)?$/i.test(file));
    const texts = await Promise.all(files.map(file => readFile(`${folder}/${file}`, 'utf8')));
    notices.push(`${name} ${version} (${license})\n\n${texts.map(text => text.trimEnd()).join('\n\n')}`.trimEnd());
}
await writeFile(`${output}/THIRD_PARTY_NOTICES.txt`, notices.join('\n\n---\n\n') + '\n');
