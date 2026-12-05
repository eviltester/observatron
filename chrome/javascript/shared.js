const htmlCommentsReportKey = tabId => `observatron-html-comments:${tabId}`;
const performanceReportKey = tabId => `observatron-performance:${tabId}`;
const htmlValidationReportKey = tabId => `observatron-html-validation:${tabId}`;
const compatibilityReportKey = tabId => `observatron-compatibility:${tabId}`;
const brokenAssetReportKey = (tabId, assetType) => `observatron-broken-${assetType.toLowerCase()}s:${tabId}`;
const reviewNotesActivityKey = reportKey => `${reportKey}:notes`;
const hudVisibilityKey = tabId => `observatron-hud:${tabId}`;
const hudPositionKey = tabId => `${hudVisibilityKey(tabId)}:position`;
const hudCountsKey = tabId => `${hudVisibilityKey(tabId)}:counts`;
const hudDestinationKey = tabId => `${hudVisibilityKey(tabId)}:destination`;
const regionRecordingRequestKey = tabId => `observatron-region-recording:${tabId}`;
const noteLaunchPageKey = tabId => `observatron-note-launch:${tabId}`;
const actionsHistoryKeyPrefix = 'observatron-action:';
const pageActionLabels = {click: 'Click', 'double-click': 'Double-click', drag: 'Drag and drop',
    input: 'Input', 'input-change': 'Input changed', scroll: 'Scroll', resize: 'Resize'};

function actionDragDetails({selectors, drag}) {
    if (!drag) return [];
    const describe = (point, chain) => [
        Array.isArray(chain) && chain.length && chain.join(' → '),
        Number.isFinite(point?.x) && Number.isFinite(point?.y) && `${point.x}, ${point.y} px`
    ].filter(Boolean).join(' · ');
    return [['From', describe(drag.start, selectors)],
        [drag.cancelled ? 'Cancelled at' : 'To', describe(drag.end, drag.targetSelectors)]];
}
const recentActivitySources = {user: 'User events', traffic: 'Traffic matches', 'network-errors': 'Network errors', console: 'Console'};
async function readTabZoom(tabId) {
    return chrome.tabs.getZoom?.(tabId).catch(() => undefined);
}

async function readNoteViewport(tabId, pageUrl) {
    if (!Number.isInteger(tabId) || !pageUrl) return {};
    try {
        const [[{result}], zoom] = await Promise.all([
            chrome.scripting.executeScript({target: {tabId}, func: () => ({
                url: location.href, width: window.innerWidth, height: window.innerHeight
            })}),
            readTabZoom(tabId)
        ]);
        if (result?.url !== pageUrl) return {};
        const current = await chrome.tabs.get(tabId);
        if (current.url !== pageUrl || (current.pendingUrl && current.pendingUrl !== pageUrl)) return {};
        return {viewport: {width: result.width, height: result.height}, zoom};
    } catch {
        return {};
    }
}

const hudMonitorDestinations = {
    axe: 'accessibility-review', comments: 'html-comments-review', links: 'broken-links-review',
    images: 'broken-images-review', traffic: 'traffic-monitor', networkErrors: 'network-errors-monitor',
    console: 'console-monitor'
};

async function saveCommentsAsMarkdown(comments, pageUrl) {
    if (comments.length === 0) {
        console.log('No HTML comments found on this page.');
        return;
    }

    const now = new Date();
    const dateTime = now.toLocaleString();

    let markdown = '# HTML Comments\n\n';
    markdown += `**URL:** ${pageUrl}\n\n`;
    markdown += `**Date:** ${dateTime}\n\n`;

    comments.forEach((comment, index) => {
        // Format multi-line comments with proper indentation
        const formattedComment = comment.replace(/\n/g, '\n   ');
        markdown += `${index + 1}. ${formattedComment}\n\n`;
    });

    const dataURL = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(markdown);
    const filename = `html_comments_${now.toISOString().split('T')[0]}.md`;

    await chrome.downloads.download({
        url: dataURL,
        filename: filename,
        saveAs: true
    });
}
