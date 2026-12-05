// TODO: when update options, refresh code in each current tab
// https://stackoverflow.com/questions/10994324/chrome-extension-content-script-re-injection-after-upgrade-or-install/11598753#11598753

  // Import other scripts
 importScripts('observatron_options.js', 'context_menu.js', 'filenames.js', 'shared.js', 'traffic_rules.js',
   'capture_report.js', 'capture_worker.js', 'accessibility_scan.js', 'hud_status.js', 'actions_history.js', 'recent_activity.js',
   'sync_outbox.js', 'sync_redaction.js', 'sync_proxy.js', 'session_sync.js', 'sync_network.js', 'browser_channel.js');

 // Import testable utility functions
 importScripts('note_parser.js', 'geometry_utils.js', 'worker_screenshot_utils.js');

console.log("Service worker started/reloaded");

var options = new Options();
var engagedDomain = null;
var sideBarSide= "left";
var sidepanelShown = false;
let optionsLoaded = false;
let sessions = [];

const optionsReady = restoreOptions();
void optionsReady.then(() => globalThis.observatronSync?.restore());
let engagementChange = optionsReady;
let sessionWrite = optionsReady;
let optionsWrite = optionsReady;
let trafficRulesWrite = Promise.resolve();
let noteWrite = Promise.resolve();
let lastNoteId = 0;
const pendingHtmlCommentReports = new Map();
const pendingAccessibilityReviews = new Map();
const pendingBrokenAssetReviews = new Map();
const pendingReviewNotes = new Map();
const brokenAssetOptions = {
  Link: {enabled: 'reportBrokenLinks', output: 'brokenLinksOutput'},
  Image: {enabled: 'reportBrokenImages', output: 'brokenImagesOutput'}
};
 
/*
   STORAGE
   */



// https://developer.chrome.com/extensions/storage
chrome.storage.onChanged.addListener((changes, namespace) => {
  optionsReady.then(() => {
    storageHasChanged(changes, namespace);
    if (namespace === 'local' && changes.observatron && typeof publishBrowserOptions === 'function') publishBrowserOptions();
    if (namespace === 'local' && changes.observatron_notes) {
      const {oldValue, newValue} = changes.observatron_notes;
      void globalThis.observatronSync?.notes(oldValue, newValue);
    }
    if (namespace === 'local' && changes.observatron && globalThis.observatronSync?.target()) {
      void globalThis.observatronSyncNetwork?.refresh();
    }
    if (namespace === 'session') {
      globalThis.observatronSync?.reviewChanges(changes);
      notifyHudAfterReportChanges(changes);
      const limit = actionsHistoryLimit(options.actionsHistoryLimit);
      if (limit !== 0 && Object.keys(changes).some(key => !key.startsWith(actionsHistoryKeyPrefix))) {
        void trimActionsHistory().catch(error => console.warn('Could not trim Actions History:', error.message));
      }
    }
  });
});


// TODO: add and remove listeners based on options, not just soft toggle on variables

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'observatronReadSelectedElement' || request.type === 'observatronTrackElementDevtools' ||
      request.type === 'observatronElementDevtoolsReady') return false;
  if (request.method === 'observatronCapture') return handleCaptureCommand(request, sender, sendResponse);
  if (request.method === 'openObservatronHudDestination') {
    if (!isHudPage(sender) || (request.destination !== 'autoNotes' && !Object.hasOwn(hudMonitorDestinations, request.destination))) return false;
    if (optionsLoaded && !isPageInObservedScope(sender.tab.pendingUrl || sender.url, options)) {
      sendResponse({error: 'This domain is not monitored by Observatron.'});
      return false;
    }
    openHudDestination(sender.tab.id, request.destination).then(
      () => sendResponse({success: true}), error => sendResponse({error: error.message})
    );
    return true;
  }
  if (request.method === 'scanResponsiveAccessibility') {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
    const {tabId, pageUrl} = request;
    if (!Number.isInteger(tabId) || !/^https?:\/\//i.test(pageUrl || '')) return false;
    optionsReady.then(() => requireObservedPanelTab(tabId, pageUrl)).then(() => scanResponsiveAccessibility(tabId, pageUrl)).then(
      report => {
        globalThis.observatronSync?.review('responsive accessibility', tabId, report);
        sendResponse({success: true, report});
      }, error => sendResponse({error: error.message})
    );
    return true;
  }
  if (optionsLoaded) return requestMethodHandler(request, sender, sendResponse);

  optionsReady.then(() => {
    if (!requestMethodHandler(request, sender, sendResponse)) sendResponse();
  });
  return true;
});


if (chrome && chrome.runtime && chrome.runtime.onSuspend) {
  chrome.runtime.onSuspend.addListener(() => {
    console.log("Service worker is being suspended/unloaded");
  });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  void chrome.sidePanel.open({tabId: tab.id}).catch(error => {
    console.warn('Could not open the Observatron side panel:', error.message);
  });
});

chrome.webNavigation.onCompleted.addListener(details => {
  optionsReady.then(() => configuredOnPageLoad(details));
});

chrome.webNavigation.onBeforeNavigate.addListener(({tabId, frameId, url}) => {
  if (frameId === 0) {
    updateCapturePage(tabId, url);
    if (globalThis.observatronSyncNetwork && (globalThis.observatronSync?.target() || captureSessions.get(tabId)?.syncCapture)) {
      void globalThis.observatronSyncNetwork?.tab(tabId, url, true)?.catch(() => {});
    }
  }
});
chrome.webNavigation.onCommitted.addListener(({tabId, frameId, url}) => {
  if (frameId !== 0) return;
  updateCapturePage(tabId, url);
  const sync = globalThis.observatronSync;
  if (sync?.target(url)) {
    void sync.record('page', {title: 'Page navigation', url}, {tabId});
    void globalThis.observatronSyncNetwork?.tab(tabId, url)?.catch(() => {});
  }
  void chrome.storage.session.remove([performanceReportKey(tabId), htmlValidationReportKey(tabId), compatibilityReportKey(tabId)]).catch(() => {});
});
chrome.webNavigation.onErrorOccurred.addListener(({tabId, frameId}) => {
  if (frameId === 0 && captureSessions.has(tabId)) {
    void chrome.tabs.get(tabId).then(tab => updateCapturePage(tabId, tab.pendingUrl || tab.url)).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
   optionsReady.then(() => {
     configuredOnPageUpdated(tabId, changeInfo, tab);
     manageSidepanelOnTabUpdate(tabId, changeInfo, tab);
     if (changeInfo.url && globalThis.observatronSyncNetwork &&
         (globalThis.observatronSync?.target() || captureSessions.get(tabId)?.syncCapture)) {
       void globalThis.observatronSyncNetwork?.tab(tabId, changeInfo.url)?.catch(() => {});
     }
     if (changeInfo.url !== undefined) notifyHud(tabId, 'observatronHudVisibilityChanged');
   });
});

chrome.tabs.onCreated.addListener(function(tab) {
   optionsReady.then(() => manageSidepanelOnTabCreate(tab));
});

chrome.tabs.onActivated.addListener(function(activeInfo) {
   optionsReady.then(() => manageSidepanelOnTabActivate(activeInfo.tabId));
});

chrome.tabs.onRemoved.addListener(tabId => {
  pendingHtmlCommentReports.delete(tabId);
  pendingAccessibilityReviews.delete(tabId);
  const assetKeys = Object.keys(brokenAssetOptions).map(type => brokenAssetReportKey(tabId, type));
  for (const key of assetKeys) pendingBrokenAssetReviews.delete(key);
  const reviewKeys = [htmlCommentsReportKey(tabId), accessibilityReportKey(tabId), performanceReportKey(tabId),
    htmlValidationReportKey(tabId), compatibilityReportKey(tabId)];
  const noteKeys = reviewKeys.map(reviewNotesActivityKey);
  for (const key of noteKeys) pendingReviewNotes.delete(key);
  Promise.allSettled([hudReads.get(tabId)]).then(() => chrome.storage.session.remove([
    ...reviewKeys, ...noteKeys, ...assetKeys, hudVisibilityKey(tabId), hudPositionKey(tabId), hudCountsKey(tabId), hudDestinationKey(tabId),
    regionRecordingRequestKey(tabId), noteLaunchPageKey(tabId)
  ])).catch(() => {});
});

// download any form submissions
// https://developer.chrome.com/extensions/webRequest#event-onBeforeRequest
chrome.webRequest.onBeforeRequest.addListener(
  details => { optionsReady.then(() => downloadPostForm(details)); },
  {urls: ["<all_urls>"]},["requestBody"] //"blocking", 
);

// https://developer.chrome.com/extensions/commands
chrome.commands.onCommand.addListener(function(command) {
  commandHandler(command);
});

// context menu
var contextMenus = new ContextMenus();

// Create context menus on install
chrome.runtime.onInstalled.addListener(() => {
  contextMenus.createMenus();
});

// Create context menus when service worker starts
chrome.runtime.onStartup.addListener(() => {
  contextMenus.createMenus();
});

/*

    Storage

*/

// TODO: this could be a message to set options on the backend

async function restoreOptions() {
  try {
    const saved = await chrome.storage.local.get(['observatron', 'observatronEngagedDomain', 'observatron_sessions']);
    sessions = saved.observatron_sessions || [];
    engagedDomain = saved.observatronEngagedDomain || null;
    const migrated = migratePageReviewOptions(saved.observatron);
    if (migrated.observedDomains === undefined && engagedDomain) migrated.observedDomains = engagedDomain;
    options = Object.assign(new Options(), migrated, {engaged: Boolean(engagedDomain)});

    if (saved.observatron?.engaged !== options.engaged || (engagedDomain && saved.observatron?.observedDomains === undefined)) {
      await chrome.storage.local.set({observatron: options});
    }
    await updateActionStatus();
  } catch (error) {
    console.error('Could not restore Observatron options:', error);
  } finally {
    optionsLoaded = true;
  }
}

async function readSessionEnvironment() {
  const agent = globalThis.navigator;
  const hints = agent?.userAgentData;
  const [versions, platform] = await Promise.all([
    hints?.getHighEntropyValues(['fullVersionList']).catch(() => undefined),
    chrome.runtime.getPlatformInfo?.().catch(() => undefined)
  ]);
  const brands = versions?.fullVersionList ?? hints?.brands ?? [];
  const browser = ['Microsoft Edge', 'Google Chrome', 'Chromium']
    .map(name => brands.find(brand => brand.brand === name)).find(Boolean);
  const chromeVersion = /Chrome\/([\d.]+)/.exec(agent?.userAgent || '')?.[1];
  const osNames = {win: 'Windows', mac: 'macOS', linux: 'Linux', cros: 'ChromeOS', android: 'Android', fuchsia: 'Fuchsia'};
  return {
    browser: browser?.brand ?? (chromeVersion ? 'Chrome' : undefined),
    browserVersion: browser?.version ?? chromeVersion,
    os: osNames[platform?.os] ?? hints?.platform
  };
}

async function saveSession({method, label, charter, sessionId, applicationEnvironment, applicationBuild, syncSession, captureBodies, saveEventFiles}) {
  if (typeof charter !== 'string') throw new Error('Enter a valid charter.');
  const application = {};
  if (typeof applicationEnvironment === 'string') application.applicationEnvironment = applicationEnvironment.trim().slice(0, 120);
  if (typeof applicationBuild === 'string') application.applicationBuild = applicationBuild.trim().slice(0, 120);
  let next;
  const previous = activeObservatronSession(sessions);
  if (method === 'startSession') {
    const now = new Date();
    const startDate = localSessionDate(now);
    const name = nextSessionName(typeof label === 'string' ? label : '', now, sessions, options.sessionName);
    const environment = {...await readSessionEnvironment(), ...application};
    const serverSync = await globalThis.observatronSync?.newTarget(syncSession, captureBodies, saveEventFiles);
    const history = previous ? [...sessions.slice(0, -1), {...previous, endedAt: now.toISOString()}] : sessions;
    next = [...history, {id: `${startDate}/${name}`, name, startDate, startedAt: now.toISOString(), charter, environment,
      ...(serverSync ? {serverSync} : {})}];
  } else {
    if (!sessions.some(session => session.id === sessionId)) throw new Error('This session could not be found.');
    next = sessions.map(session => session.id === sessionId
      ? {...session, charter, environment: {...session.environment, ...application}} : session);
  }
  await chrome.storage.local.set({observatron_sessions: next});
  sessions = next;
  if (method === 'startSession') await globalThis.observatronSync?.changeSession(previous && next.at(-2), next.at(-1));
  else await globalThis.observatronSync?.sessionEdit(next.find(session => session.id === sessionId));
  return next;
}

async function endObservatronSession(sessionId, endedAt = new Date().toISOString()) {
  const current = sessions.at(-1);
  if (!current || current.id !== sessionId) throw new Error('The active session changed. Select the session again.');
  if (current.endedAt) return sessions;
  await globalThis.observatronSync?.endSession(current, endedAt);
  const next = [...sessions.slice(0, -1), {...current, endedAt}];
  await chrome.storage.local.set({observatron_sessions: next});
  sessions = next;
  if (typeof publishSyncStatus === 'function') publishSyncStatus();
  return sessions;
}

async function enableCurrentSessionSync({sessionId, captureBodies, saveEventFiles}) {
  const current = activeObservatronSession(sessions);
  if (!current || current.id !== sessionId) throw new Error('The current session changed. Select the session again.');
  if (current.serverSync) return sessions;
  const sync = globalThis.observatronSync;
  const serverSync = await sync.newTarget(true, captureBodies, saveEventFiles);
  if (!serverSync) throw new Error('Pair Observatron Server in Options first.');
  const updated = {...current, serverSync};
  const next = [...sessions.slice(0, -1), updated];
  await chrome.storage.local.set({observatron_sessions: next});
  sessions = next;
  await sync.changeSession(current, updated);
  await noteWrite;
  const {observatron_notes = []} = await chrome.storage.local.get('observatron_notes');
  await sync.notes([], observatron_notes.filter(note => note.sessionId === current.id));
  return sessions;
}

function sessionSavesEventFiles(session) {
  return session?.serverSync?.saveEventFiles !== false;
}

async function setSessionEventFiles({sessionId, saveEventFiles}) {
  const current = activeObservatronSession(sessions);
  if (!current?.serverSync || current.id !== sessionId || typeof saveEventFiles !== 'boolean') {
    throw new Error('Select the active synced session before changing its event-file setting.');
  }
  const updated = {...current, serverSync: {...current.serverSync, saveEventFiles}};
  const next = [...sessions.slice(0, -1), updated];
  await chrome.storage.local.set({observatron_sessions: next});
  sessions = next;
  await globalThis.observatronSync.sessionEdit(updated);
}

async function updateSavedTrafficRules(action, rules) {
  if (!['add', 'remove'].includes(action) || !Array.isArray(rules) || !rules.length ||
      !rules.every(rule => typeof rule?.name === 'string' && rule.name.trim() &&
          typeof rule.text === 'string' && rule.text &&
          (rule.mode === undefined || rule.mode === 'regex'))) throw new Error('Invalid traffic rules.');

  const selected = rules.map(({name, text, mode}) => mode === 'regex' ? {name, text, mode} : {name, text});
  if (action === 'add') selected.forEach(compileTrafficPattern);
  const saved = await getSavedTrafficRules();
  const selectedKeys = new Set(selected.map(trafficRuleKey));
  const next = action === 'add'
    ? uniqueTrafficRules([...saved, ...selected])
    : saved.filter(rule => !selectedKeys.has(trafficRuleKey(rule)));
  if (next.length !== saved.length) await chrome.storage.local.set({[savedTrafficRulesKey]: next});
}

function storageHasChanged(changes, namespace) {
  if(namespace === "local"){
    if(changes.hasOwnProperty("observatron")){
      options = Object.assign(new Options(), migratePageReviewOptions(changes.observatron.newValue), {engaged: Boolean(engagedDomain)});
      const {oldValue, newValue} = changes.observatron;
      const historyLimit = actionsHistoryLimit(newValue?.actionsHistoryLimit);
      if (historyLimit !== actionsHistoryLimit(oldValue?.actionsHistoryLimit)) {
        void trimActionsHistory(historyLimit === 0).catch(error => console.warn('Could not trim Actions History:', error.message));
      }
      if (['limitObservedDomains', 'observedDomains', 'onClickEvents', 'onInputChanges', 'onPageMutation']
          .some(key => oldValue?.[key] !== newValue?.[key])) notifyEngagementChanged();
    }
  }
}

function notifyEngagementChanged(){
  // Notify all content scripts of the engagement status change
  chrome.tabs.query({}, function(tabs) {
    tabs.forEach(function(tab) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, {
          method: 'observatronStatusChanged',
          engaged: isTabOnEngagedDomain(tab.pendingUrl || tab.url),
          domain: engagedDomain,
          onPageMutation: options.onPageMutation,
          onInputChanges: options.onInputChanges,
          onClickEvents: options.onClickEvents
        }).catch(() => {
          // Ignore errors for tabs that don't have content scripts
        });
      }
    });
  });
}




/*
      Message Handling
*/

// useful info
//https://stackoverflow.com/questions/13141072/how-to-get-notified-on-window-resize-in-chrome-browser
function requestMethodHandler(request, sender, sendResponse){

  if (request.method === 'observatronSync') {
    if (![chrome.runtime.getURL('sidepanel/sidepanel.html'), chrome.runtime.getURL('options/options_page.html')].includes(sender.url)) return false;
    globalThis.observatronSync.ui(request).then(sendResponse, error => sendResponse({error: error.message}));
    return true;
  }

  if (request.method === 'saveObservatronOptions') {
    if (![chrome.runtime.getURL('sidepanel/sidepanel.html'), chrome.runtime.getURL('options/options_page.html')].includes(sender.url)) return false;
    writeObservatronOptions(current => ({...current, ...request.edits})).then(
      next => sendResponse({success: true, options: next}), error => sendResponse({error: error.message})
    );
    return true;
  }

  if (request.method === 'readActionsHistory') {
    if (![chrome.runtime.getURL('sidepanel/sidepanel.html'), chrome.runtime.getURL('options/options_page.html')].includes(sender.url)) return false;
    readActionsHistory(request.offset, request.summary === true).then(sendResponse, error => sendResponse({error: error.message}));
    return true;
  }

  if (request.method === 'recordPageActions') {
    recordActionsHistory(request.entries, sender).then(
      () => sendResponse({success: true}), error => sendResponse({error: error.message})
    );
    return true;
  }

  if (request.method === 'publishPerformanceReport') {
    if (!isHudPage(sender) || request.report?.url !== sender.url) return false;
    const {id: tabId} = sender.tab;
    requireObservedPanelTab(tabId, sender.url).then(async () => {
      const frame = await chrome.webNavigation.getFrame({tabId, frameId: 0});
      if (frame?.documentId !== sender.documentId) return;
      await chrome.storage.session.set({[performanceReportKey(tabId)]: request.report});
    }).then(() => sendResponse({success: true}), () => sendResponse({success: false}));
    return true;
  }

  if (request.method === 'readCompatibilityScripts') {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
    const {tabId, pageUrl} = request;
    requireObservedPanelTab(tabId, pageUrl).then(() => readCompatibilityScripts(tabId, pageUrl)).then(
      report => sendResponse({success: true, report}), error => sendResponse({error: error.message})
    );
    return true;
  }

  if (request.method === 'getObservatronHud' || request.method === 'closeObservatronHud') {
    if (!isHudPage(sender)) return false;
    const response = request.method === 'getObservatronHud'
      ? readHud(sender.tab.id, sender.url, isPageInObservedScope(sender.tab.pendingUrl || sender.url, options))
      : setHudVisibility(sender.tab.id, false).then(() => ({success: true}));
    response.then(sendResponse, error => sendResponse({error: error.message}));
    return true;
  }

  if (request.method === 'saveObservatronHudPosition') {
    if (!isHudPage(sender) || !request.position) return false;
    saveHudPosition(sender.tab.id, request.position).then(
      () => sendResponse({success: true}), error => sendResponse({error: error.message})
    );
    return true;
  }

  if (request.method === 'setObservatronHudVisibility') {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html') || typeof request.visible !== 'boolean') return false;
    const requireTab = request.visible ? requireObservedPanelTab : requireMatchingPanelTab;
    requireTab(request.tabId, request.pageUrl).then(tab => setHudVisibility(tab.id, request.visible))
      .then(() => sendResponse({success: true}), error => sendResponse({error: error.message}));
    return true;
  }

  if (request.method === 'changeObservation') {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html') ||
        !['start', 'stop'].includes(request.action)) return false;
    changeObservation(request.action, () => requireMatchingPanelTab(request.tabId, request.pageUrl)).then(
      () => sendResponse({success: true}), error => sendResponse({error: error.message})
    );
    return true;
  }

  if (request.method === 'addObservedDomain') {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
    const change = engagementChange.then(async () => {
      const tab = await requireMatchingPanelTab(request.tabId, request.pageUrl);
      await saveObservedDomain(observedHostname(tab.url), Boolean(engagedDomain));
      if (isObservatronEngaged()) configuredOnPageLoad({frameId: 0, tabId: tab.id, url: tab.url});
    });
    engagementChange = change.catch(() => {});
    change.then(() => sendResponse({success: true}), error => sendResponse({error: error.message}));
    return true;
  }

  if (['startSession', 'editSessionCharter', 'endSession'].includes(request.method)) {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
    const write = sessionWrite.then(() => request.method === 'endSession'
      ? endObservatronSession(request.sessionId) : saveSession(request));
    sessionWrite = write.catch(() => {});
    write.then(sessions => sendResponse({success: true, sessions}), error => sendResponse({error: error.message}));
    return true;
  }

  if (request.method === changeSavedTrafficRulesMethod) {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html') &&
        sender.url !== chrome.runtime.getURL('options/options_page.html')) return false;

    const write = trafficRulesWrite.then(() => updateSavedTrafficRules(request.action, request.rules));
    trafficRulesWrite = write.catch(() => {});
    write.then(() => sendResponse({success: true}), () => sendResponse({success: false}));
    return true;
  }

  // Handle update options request
  if (request.action === 'updateOptions') {
    options = Object.assign(new Options(), migratePageReviewOptions(request.options), {engaged: Boolean(engagedDomain)});
    sendResponse({success: true});
    return true;
  }

   // Handle brokenLinksFound regardless of engagement status
   if (request.method === 'brokenLinksFound') {
     if (isTabOnEngagedDomain(sender.tab?.pendingUrl || sender.tab?.url) && brokenAssetOutput('Link') === 'notes') {
       void handleBrokenAssets(request.links, 'Link', sender.tab.id);
     }
     return false;
   }

   // Handle brokenImagesFound regardless of engagement status
   if (request.method === 'brokenImagesFound') {
     if (isTabOnEngagedDomain(sender.tab?.pendingUrl || sender.tab?.url) && brokenAssetOutput('Image') === 'notes') {
       void handleBrokenAssets(request.images, 'Image', sender.tab.id);
     }
     return false;
   }

   if (['startBrokenAssetReview', 'clearBrokenAssetReview'].includes(request.method)) {
     const {tabId, assetType} = request;
     if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html') ||
         !Object.hasOwn(brokenAssetOptions, assetType) || !Number.isInteger(tabId)) return false;
     if (request.method === 'clearBrokenAssetReview') {
       const key = brokenAssetReportKey(tabId, assetType);
       pendingBrokenAssetReviews.delete(key);
       chrome.storage.session.remove(key).then(() => sendResponse({success: true}), error => sendResponse({error: error.message}));
     } else {
       requireObservedPanelTab(tabId, request.pageUrl).then(tab => {
         void reviewBrokenAssets(tab, assetType);
         sendResponse({success: true});
       }, error => sendResponse({error: error.message}));
     }
     return true;
   }


  // Handle status requests
  if (request.method === 'getStatus') {
    const tabUrl = sender.tab?.pendingUrl || sender.tab?.url;
    sendResponse({engaged: tabUrl ? isTabOnEngagedDomain(tabUrl) : options.engaged, domain: engagedDomain,
      onClickEvents: options.onClickEvents, onInputChanges: options.onInputChanges, onPageMutation: options.onPageMutation});
    return true;
  }

    if (request.method === 'saveRegionRecording') {
        if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html') ||
            typeof request.video !== 'string' || !request.video.startsWith(`blob:${chrome.runtime.getURL('')}`)) return false;
        const output = currentOutput();
        const source = request.recordingSource === 'element' ? 'element' : 'region';
        const filename = outputFilename(`${source}_recording_${nextNoteId()}`, 'webm', output);
        downloadObservedEvidence({url: request.video, filename}, output, {tabId: request.tabId}, downloadPanelFile).then(
            () => sendResponse({success: true, filename}), error => sendResponse({error: error.message})
        );
        return true;
    }

    if (['saveNote', 'takeScreenshot', 'savePage', 'takeElementScreenshot',
      'capturePanelElementScreenshot', 'captureScreenshotRegion', 'prepareElementRecording'].includes(request.method)) {
        if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
        handlePanelPageAction(request).then(
            result => sendResponse({success: true, ...result}),
            error => sendResponse({error: error.message})
        );
        return true;
    }

    if (['changeNoteType', 'setNoteStatus'].includes(request.method)) {
      if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
      updateNotes(notes => updateSavedNote(notes, request)).then(
        () => sendResponse({success: true}), error => sendResponse({error: error.message})
      );
      return true;
    }

    // all methods above can be triggered manually
    // below, is automated and the observatron needs to be engaged
  if (!isTabOnEngagedDomain(sender.tab?.pendingUrl || sender.tab?.url)) {
    return false;
  }

  if (request.method === 'logUserEvent') {
    console.log(request);
    console.log(sender);
    console.log(sendResponse);
    logEvent(request.event);
    if (request.event?.eventType === 'domMutation') {
      const pageUrl = sender.tab?.url || sender.url;
      void globalThis.observatronSync?.record('page', {...request.event, pageUrl, title: 'DOM mutation'}, {tabId: sender.tab?.id});
    }
    sendResponse({success: true});
    return true;
  }

  if (request.method === 'resize') {
    if(options.onResizeEvent){
      console.log("shot on resize");
      void takeScreenshotIfWeCareAboutPage(sender.tab.id);
      return false;
    }
  }

  if (request.method === 'screenshotdbl') {
    if(options.onDoubleClickShot){
      console.log("shot on doubleclick");
      void takeScreenshotIfWeCareAboutPage(sender.tab.id);
      return false;
    }
  }

   if (request.method === 'scrolled') {
     if(options.onScrollEvent === true){
       console.log("shot on scrolled");
       void takeScreenshotIfWeCareAboutPage(sender.tab.id);
       return false;
     }
   }

    if (request.method === 'htmlCommentsFound') {
      void handleHtmlComments(request.comments, request.url, sender.tab.id).catch(error => console.warn('Could not log HTML comments:', error.message));
      return false;
    }



   return false;

}


function isObservatronEngaged(){
  return options.engaged;
}

function isTabOnEngagedDomain(taburl) {
  return isObservatronEngaged() && isPageInObservedScope(taburl, options);
}




function changeObservation(action, getTab) {
  const change = engagementChange.then(async () => {
    const start = action === 'start';
    if (start !== isObservatronEngaged()) await setObserving(start ? await getTab() : null);
  });
  engagementChange = change.catch(() => {});
  return change;
}

async function setObserving(tab) {
  const domain = tab ? observedHostname(tab.url) : null;
  if (tab !== null && !domain) {
    throw new Error('Open an HTTP or HTTPS page to start observing.');
  }

  await chrome.storage.session.set({
    htmlCommentHashes: [],
    brokenLinkQueue: [],
    brokenLinkHashes: [],
    brokenImageQueue: [],
    brokenImageHashes: []
  });
  const engaged = Boolean(domain);
  await saveObservedDomain(domain, engaged, {observatronEngagedDomain: domain});

  engagedDomain = domain;
  options.engaged = engaged;
  notifyEngagementChanged();
  await updateActionStatus();

  if (engaged) {
    await showSidePanel().catch(error => console.warn('Could not enable the side panel:', error.message));
    configuredOnPageLoad({frameId: 0, tabId: tab.id, url: tab.url});
  }
}

async function saveObservedDomain(host, engaged, additional = {}) {
  if (host === '') throw new Error('Open an HTTP or HTTPS page to add its domain.');
  options = await writeObservatronOptions(current => ({...current, engaged,
    observedDomains: host ? observedDomainPatterns(`${current.observedDomains}\n${host}`).join('\n') : current.observedDomains}), additional);
}

function writeObservatronOptions(edit, additional = {}) {
  const write = optionsWrite.then(async () => {
    const {observatron} = await chrome.storage.local.get('observatron');
    const next = edit({...getDefaultOptions(), ...migratePageReviewOptions(observatron)});
    await chrome.storage.local.set({observatron: next, ...additional});
    return next;
  });
  optionsWrite = write.catch(() => {});
  return write;
}

function updateActionStatus(){
  contextMenus.setObserving(Boolean(engagedDomain));
  const icon = engagedDomain ? 'icons/green.png' : 'icons/red.png';
  return chrome.action.setIcon({path: chrome.runtime.getURL(icon)});
}

function configuredOnPageLoad(anObject){

  if(!isObservatronEngaged()){
    return;
  }

  if(anObject === undefined){
    return;
  }

    console.log("page load code");
    //console.log(options);
    //console.log(anObject);

  if(options.onPageLoad || options.onPageLoadDetectHtmlComments || options.onPageLoadAccessibilityReview ||
      options.reportBrokenLinks || options.reportBrokenImages){

    if(!anObject.hasOwnProperty('frameId')){
      return;
    }

    if(anObject.frameId!=0){
      // todo: this should be configurable 0 is page root, others are 'parts' of page loaded dynamically and frames
      return;
    }

    if(!anObject.hasOwnProperty('tabId')){
      return;
    }

     // Check if the navigation is on the engaged domain
     chrome.tabs.get(anObject.tabId, function(tab) {
       if (tab && isTabOnEngagedDomain(tab.pendingUrl || tab.url) && (!anObject.url || anObject.url === tab.url)) {
         if(options.onPageLoad){
           console.log("page load");
           downloadAsLog( "url", anObject, "url");
           saveAsMhtml(anObject.tabId);
           void takeScreenshotIfWeCareAboutPage(anObject.tabId);
         }

          if (options.onPageLoadDetectHtmlComments && options.htmlCommentsOutput === 'notes') {
            if (!anObject.url || anObject.url === tab.url) void scanHtmlCommentsForNotes(tab, anObject.documentId);
          } else if (options.onPageLoadDetectHtmlComments && (!anObject.url || anObject.url === tab.url)) {
            void scanHtmlCommentsForReport(tab, anObject.documentId);
          }

          if (options.onPageLoadAccessibilityReview && (!anObject.url || anObject.url === tab.url)) {
            void reviewAccessibilityOnPageLoad(tab, anObject.documentId);
          }

          if (!anObject.url || anObject.url === tab.url) {
            for (const type of Object.keys(brokenAssetOptions)) {
              const output = brokenAssetOutput(type);
              if (output === 'report') void reviewBrokenAssets(tab, type, anObject.documentId, true);
              if (output === 'notes') void collectBrokenAssetsForNotes(tab.id, type, anObject.documentId);
            }
          }
       }
     });

   }
}

async function showSidePanel(){
    await chrome.sidePanel.setOptions({
      path: 'sidepanel/sidepanel.html',
      enabled: true
      }
    );

    sidepanelShown = true;
}

function configuredOnPageUpdated(tabId, changeInfo, tab){

   // https://developer.chrome.com/extensions/tabs#event-onUpdated
   if (!isTabOnEngagedDomain(tab.pendingUrl || tab.url)) return;

   if(options.onPageUpdated){

     showSidePanel().catch(() => {});

     if(changeInfo.hasOwnProperty("url")){
       downloadAsLog( "url", changeInfo, "url");
     }

     if (changeInfo.status == 'complete') {
       saveAsMhtml(tabId);
       void takeScreenshotIfWeCareAboutPage(tabId);
     }
   }
}

function manageSidepanelOnTabUpdate(tabId, changeInfo, tab) {
   if (!isObservatronEngaged()) {
     return;
   }

   if (sidepanelShown && isTabOnEngagedDomain(tab.url)) {
     showSidePanel().catch(() => {});
   }
}

function manageSidepanelOnTabCreate(tab) {
   if (!isObservatronEngaged()) {
     return;
   }

   if (sidepanelShown) {
     if (isTabOnEngagedDomain(tab.url)) {
       showSidePanel().catch(() => {});
     }
   }
}

function manageSidepanelOnTabActivate(tabId) {
   if (!isObservatronEngaged() || !sidepanelShown) {
     return;
   }

   chrome.tabs.get(tabId, function(tab) {
     if (chrome.runtime.lastError) {
       console.warn('Error getting tab:', chrome.runtime.lastError);
       return;
     }
     if (isTabOnEngagedDomain(tab.url)) {
       showSidePanel().catch(() => {});
     }
   });
}




// using promises https://stackoverflow.com/questions/10413911/how-to-get-the-currently-opened-tabs-url-in-my-page-action-popup
function getCurrentTab(){
  return new Promise(function(resolve, reject){
    chrome.tabs.query(
      { currentWindow: true, active: true}
      , function(tabs) {
      resolve(tabs[0]);
    });
  });
}

function commandHandler(command){
  if(command === "log-a-note"){
    void logANote().catch(error => console.warn(error.message));
  }else{
    console.log("unexpected command " + command);
  }
}

async function logANote(tab) {
  const source = tab ?? await getCurrentTab();
  const pageUrl = noteUrl(source?.url);
  const editor = chrome.runtime.getURL('sidepanel/sidepanel.html');
  const windowOptions = source?.windowId === undefined ? {} : {windowId: source.windowId};
  if (!pageUrl) return chrome.tabs.create({url: editor, ...windowOptions});

  // Save source context before the editor loads, keeping its message sender URL unchanged.
  const noteTab = await chrome.tabs.create({url: 'about:blank', active: false, ...windowOptions});
  const context = {pageUrl, tabId: source.id, ...await readNoteViewport(source.id, pageUrl)};
  await chrome.storage.session.set({[noteLaunchPageKey(noteTab.id)]: context}).catch(error => console.warn(error.message));
  return chrome.tabs.update(noteTab.id, {url: editor, active: true});
}

function nextNoteId() {
    lastNoteId = Math.max(Date.now(), lastNoteId + 1);
    return lastNoteId;
}

async function saveNoteFromMessage(noteText, {screenshots = [], noteId = nextNoteId(), source, locators = readNoteLocators(noteText),
  recordings = [], pages = [], output = currentOutput(), pageUrl, resourceUrl, metadata, recentActivity, tabId, requestedAt = Date.now()} = {}) {

  // is it a special note?
  // ? question
  // ! bug
  // - todo
  // * checkpoint
  // @type

  var noteToLog = getSpecialNoteTypeFromString(noteText);
   noteToLog.id = noteId.toString();
   noteToLog.timestamp = new Date(noteToLog.type === 'checkpoint' ? requestedAt : Date.now()).toISOString();
   // Set default status: closed for notes and non-closable types, open for closable types
   noteToLog.status = isClosableNoteType(noteToLog.type) ? 'open' : 'closed';

  noteToLog.screenshots = screenshots;
  noteToLog.pageUrl = noteUrl(pageUrl) ?? storedNotePageUrl({locators});
  const relatedUrl = noteUrl(resourceUrl);
  if (relatedUrl) noteToLog.resourceUrl = relatedUrl;
  Object.assign(noteToLog, noteMetadata(await metadata ?? {}));
  if (output.session) noteToLog.sessionId = output.session.id;
  const syncTab = output.session?.serverSync && globalThis.observatronSync?.tab(tabId);
  if (syncTab) noteToLog.syncTab = syncTab;
  if (recordings.length) noteToLog.recordings = recordings;
  if (pages.length) noteToLog.pages = pages;
  if (locators.length) noteToLog.locators = locators;
  if (source === 'monitor') noteToLog.source = 'monitor';
  if (recentActivity) noteToLog.recentActivity = recentActivity;

  let activityWarning;
  try {
    await updateNotes(notes => notes.push(noteToLog));
  } catch (error) {
    if (!recentActivity || !/quota/i.test(error.message)) throw error;
    delete noteToLog.recentActivity;
    await updateNotes(notes => notes.push(noteToLog));
    activityWarning = 'Could not attach recent activity. The attachment exceeded the available note storage.';
  }
  downloadAsLog(noteToLog.type+"_"+noteToLog.id, noteToLog, undefined, output);
  return activityWarning;
}

function updateNotes(edit) {
    // Keep user edits and findings from concurrent page-load checks in the same collection.
    const saved = noteWrite.then(async () => {
        const {observatron_notes = []} = await chrome.storage.local.get('observatron_notes');
        if (edit(observatron_notes) === false) return;
        await chrome.storage.local.set({observatron_notes});
    });
    noteWrite = saved.catch(() => {});
    return saved;
}

function updateSavedNote(notes, request) {
    const note = notes.find(note => note.id === request.noteId);
    if (!note) throw new Error('This note is no longer in the collection.');

    if (request.method === 'setNoteStatus') {
        if (!isClosableNoteType(note.type) || !['open', 'closed'].includes(request.status)) {
            throw new Error('This note cannot change status.');
        }
        note.status = request.status;
        if (note.status === 'closed') note.closingNote = typeof request.closingNote === 'string' ? request.closingNote.trim() || undefined : undefined;
        return;
    }

    if (note.status !== 'open' || note.type === 'note') throw new Error('Open the note before changing its type.');
    let type = request.noteType;
    if (request.customType) {
        const name = typeof type === 'string' ? type.trim().replace(/^@/, '') : '';
        if (!name.replace(/\[\]$/, '') || /\s/.test(name)) throw new Error('Enter a custom type with no spaces.');
        type = getSpecialNoteTypeFromString(`@${name}`).type;
    } else if (!standardNoteTypes.includes(type) && !notes.some(note => note.type === type)) {
        throw new Error('Select a note type.');
    }
    note.type = type;
    note.status = isClosableNoteType(type) ? 'open' : 'closed';
}

function simpleHash(str) {
   let hash = 5381;
   for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash) + str.charCodeAt(i);
   }
   return hash;
}

// Shared functions for broken assets (links/images)
function brokenAssetOutput(assetType) {
    const {enabled, output} = brokenAssetOptions[assetType];
    return options[enabled] ? options[output] : undefined;
}

async function collectBrokenAssetsForNotes(tabId, assetType, documentId) {
    try {
        const hashKey = `broken${assetType}Hashes`;
        const hashes = await chrome.storage.session.get(hashKey);
        await chrome.tabs.sendMessage(tabId, {method: `scanBroken${assetType}s`, checkedHashes: hashes[hashKey] || []},
            documentId ? {documentId} : {frameId: 0});
    } catch {
        // The page may have navigated while getting the observation settings.
    }
}

async function reviewBrokenAssets(tab, assetType, documentId, automatic = false) {
    const key = brokenAssetReportKey(tab.id, assetType);
    const report = {id: crypto.randomUUID(), url: tab.url, findings: [], checked: 0, total: 0, running: true, error: ''};
    pendingBrokenAssetReviews.set(key, report.id);
    const isLatest = () => pendingBrokenAssetReviews.get(key) === report.id;
    const canContinue = () => isLatest() && isPageInObservedScope(tab.url, options) && (!automatic ||
        (brokenAssetOutput(assetType) === 'report' && isTabOnEngagedDomain(tab.url)));
    const publish = () => chrome.storage.session.set({[key]: report});

    try {
        await publish();
        if (!canContinue()) return;
        const result = await chrome.tabs.sendMessage(tab.id, {method: `scanBroken${assetType}s`, review: true},
            documentId ? {documentId} : {frameId: 0}).catch(() => undefined);
        if (!result) throw new Error('Open or reload an HTTP or HTTPS page and try again.');
        if (result.url !== tab.url) throw new Error('The target page changed. Run the check again.');
        const {assets} = result;
        Object.assign(report, await readNoteViewport(tab.id, tab.url));
        report.total = assets.length;
        if (canContinue() && report.total) await publish();

        for (const asset of assets) {
            if (!canContinue()) break;
            await requireObservedPanelTab(tab.id, tab.url);
            if (!canContinue()) break;
            const {headStatus, getStatus, broken, delay} = await checkBrokenAsset(asset.url, assetType);
            if (!canContinue()) break;
            report.checked++;
            if (broken) report.findings.push({...asset, headStatus, getStatus, observedAt: new Date().toISOString()});
            if (report.checked < report.total) {
                await publish();
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
        if (automatic && isLatest() && !canContinue()) report.error = 'Review stopped by the current options.';
    } catch (error) {
        report.error = error.message;
    } finally {
        if (isLatest()) {
            report.running = false;
            await publish().catch(error => console.warn('Could not save the broken resource review:', error.message));
            if (isLatest()) pendingBrokenAssetReviews.delete(key);
        }
    }
}

function assetCheckFailed(status) {
    return status === 'error' || status === 'timeout' || status >= 400;
}

async function checkBrokenAsset(url, assetType) {
    const timeout = options[`reportBroken${assetType}sTimeoutMs`] || 10000;
    const {headStatus, getStatus} = await checkAsset(url, timeout);
    return {
        headStatus, getStatus,
        broken: assetCheckFailed(headStatus) && assetCheckFailed(getStatus),
        delay: options[`reportBroken${assetType}sCheckDelayMs`] || 1000
    };
}

async function checkAsset(url, timeoutMs = 10000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let headResponse = null;
    let headStatus = null;
    try {
        console.log('Observatron: Sending HEAD request to:', url);
        headResponse = await fetch(url, { method: 'HEAD', signal: controller.signal });
        headStatus = headResponse.status;
        console.log('Observatron: HEAD response status:', headStatus);
        if (headResponse.redirected) {
            console.log('Observatron: Redirect detected:', url, '->', headResponse.url);
        }
    } catch (error) {
        if (error.name === 'AbortError') {
            headStatus = 'timeout';
            console.log('Observatron: HEAD request timed out');
        } else {
            headStatus = 'error';
            console.log('Observatron: HEAD request failed:', error.message);
        }
    }
    clearTimeout(timeoutId);

    let getStatus = null;
    if (assetCheckFailed(headStatus)) {
        // Try GET
        const getController = new AbortController();
        const getTimeoutId = setTimeout(() => getController.abort(), timeoutMs);
        try {
            console.log('Observatron: Sending GET request to:', url);
            const getResponse = await fetch(url, { method: 'GET', signal: getController.signal });
            getStatus = getResponse.status;
            console.log('Observatron: GET response status:', getStatus);
            if (getResponse.redirected) {
                console.log('Observatron: Redirect detected:', url, '->', getResponse.url);
            }
        } catch (error) {
            if (error.name === 'AbortError') {
                getStatus = 'timeout';
                console.log('Observatron: GET request timed out');
            } else {
                getStatus = 'error';
                console.log('Observatron: GET request failed:', error.message);
            }
        }
        clearTimeout(getTimeoutId);
    }

    return { headStatus, getStatus };
}

async function createBrokenAssetNote(assetType, {source, url, text, tabId}, headStatus, getStatus) {
    console.log('Observatron: Asset is broken, creating note');
    const assetName = assetType.toLowerCase();
    const noteText = `! Broken ${assetName} found on ${source}\n- ${url}\n- "${text}"\n- HEAD status: ${headStatus}\n- GET status: ${getStatus}`;
    const observedAt = new Date().toISOString();
    const metadata = {findingSource: `broken-${assetName}s`, observedAt, ...await readNoteViewport(tabId, source)};
    return saveNoteFromMessage(noteText, {pageUrl: source, resourceUrl: url, metadata, tabId});
}

async function handleBrokenAssets(assets, assetType, tabId) {
    console.log('Observatron: Handling broken', assetType + 's, received count:', assets.length);
    const queueKey = `broken${assetType}Queue`;
    const hashesKey = `broken${assetType}Hashes`;

    // Load existing queue and checked hashes
    const result = await chrome.storage.session.get([queueKey, hashesKey]);
    let queue = result[queueKey] || [];
    const checkedHashes = new Set(result[hashesKey] || []);

    console.log('Observatron: Existing queue length:', queue.length, 'checked hashes:', checkedHashes.size);

    // Add new assets to queue if not already checked
    let added = 0;
    for (const asset of assets) {
        if (!checkedHashes.has(asset.hash)) {
            queue.push({...asset, tabId});
            checkedHashes.add(asset.hash);
            added++;
        }
    }

    console.log('Observatron: Added', added, 'new', assetType + 's to queue. New queue length:', queue.length);

    // Save updated queue and hashes
    const update = {};
    update[queueKey] = queue;
    update[hashesKey] = Array.from(checkedHashes);
    chrome.storage.session.set(update);

    // Start processing if not already running
    processBrokenAssetQueue(assetType);
}

async function processBrokenAssetQueue(assetType) {
    const queueKey = `broken${assetType}Queue`;

    const result = await chrome.storage.session.get([queueKey]);
    let queue = result[queueKey] || [];

    console.log('Observatron: Processing broken', assetType, 'queue, current length:', queue.length);

    if (queue.length === 0) {
        console.log('Observatron: Queue empty, stopping processing');
        return;
    }

    const asset = queue.shift(); // Process first item
    const tab = await chrome.tabs.get(asset.tabId).catch(() => undefined);
    if (brokenAssetOutput(assetType) !== 'notes' || !isTabOnEngagedDomain(asset.source) ||
        (tab?.pendingUrl || tab?.url) !== asset.source) {
        await chrome.storage.session.set({[queueKey]: queue});
        return processBrokenAssetQueue(assetType);
    }
    console.log('Observatron: Processing', assetType + ':', asset.url, 'from', asset.source);

    const {headStatus, getStatus, broken, delay} = await checkBrokenAsset(asset.url, assetType);

    if (broken && brokenAssetOutput(assetType) === 'notes' && isTabOnEngagedDomain(asset.source)) {
        await createBrokenAssetNote(assetType, asset, headStatus, getStatus)
            .catch(error => console.warn('Could not log a broken resource:', error.message));
    } else {
        console.log('Observatron: Asset is OK');
    }

    // Save updated queue
    const update = {};
    update[queueKey] = queue;
    chrome.storage.session.set(update);
    console.log('Observatron: Saved updated queue, new length:', queue.length);

    // Schedule next check after delay
    console.log('Observatron: Scheduling next check in', delay, 'ms');
    setTimeout(() => processBrokenAssetQueue(assetType), delay);
}

async function handleHtmlComments(comments, url, tabId) {
    if (!options.onPageLoadDetectHtmlComments || options.htmlCommentsOutput !== 'notes') return;
    const observedAt = new Date().toISOString();
    // Load existing seen hashes
    const result = await chrome.storage.session.get(['htmlCommentHashes']);
    const seenHashes = new Set(result.htmlCommentHashes || []);

    // Comments received are already filtered to be new
    for (const comment of comments) {
       const hash = simpleHash(comment);
       seenHashes.add(hash);
    }

    // Save all new comments in a single note
    if (comments.length > 0) {
       const noteText = `@AutoNote HTML Comments (${comments.length}) found at URL ${url} :\n\n- ${comments.join('\n- ')}`;
       const metadata = {findingSource: 'html-comments', observedAt, ...await readNoteViewport(tabId, url)};
       await saveNoteFromMessage(noteText, {pageUrl: url, metadata, tabId});
    }

    // Save updated hashes
    chrome.storage.session.set({htmlCommentHashes: Array.from(seenHashes)});
}

function scanHtmlCommentsForReport(tab, documentId) {
    return runPageLoadReport(tab, htmlCommentsReportKey(tab.id), pendingHtmlCommentReports,
        () => options.onPageLoadDetectHtmlComments && options.htmlCommentsOutput === 'report',
        () => chrome.tabs.sendMessage(tab.id, {method: 'scanCommentsForSave'}, documentId ? {documentId} : {frameId: 0}));
}

function scanHtmlCommentsForNotes(tab, documentId) {
    return runReviewNotes(tab, htmlCommentsReportKey(tab.id), async isCurrent => {
        const {htmlCommentHashes = []} = await chrome.storage.session.get('htmlCommentHashes');
        const result = await chrome.tabs.sendMessage(tab.id, {
            method: 'scanHtmlComments', detectEnabled: true, seenHashes: htmlCommentHashes, returnResult: true
        }, documentId ? {documentId} : {frameId: 0});
        if (isCurrent() && result?.url === tab.url && isTabOnEngagedDomain(tab.url)) {
            await handleHtmlComments(result.comments, result.url, tab.id);
        }
    });
}

function reviewAccessibilityOnPageLoad(tab, documentId) {
    if (options.accessibilityOutput === 'report') {
        return runPageLoadReport(tab, accessibilityReportKey(tab.id), pendingAccessibilityReviews,
            () => options.onPageLoadAccessibilityReview && options.accessibilityOutput === 'report',
            () => scanPageAccessibility(tab.id, documentId));
    }

    return runReviewNotes(tab, accessibilityReportKey(tab.id), async isCurrent => {
        const report = await scanPageAccessibility(tab.id, documentId, false);
        if (isCurrent() && report.url === tab.url && options.onPageLoadAccessibilityReview &&
            options.accessibilityOutput === 'notes' && isTabOnEngagedDomain(tab.url)) {
            globalThis.observatronSync?.review('accessibility', tab.id, report);
            await logAccessibilityAutoNote(report, tab.id);
        }
    });
}

async function runReviewNotes(tab, reportKey, run) {
    const key = reviewNotesActivityKey(reportKey);
    const revision = Symbol();
    const isCurrent = () => pendingReviewNotes.get(key) === revision;
    pendingReviewNotes.set(key, revision);
    try {
        await chrome.storage.session.set({[key]: {url: tab.url}});
        if (isCurrent()) await run(isCurrent);
    } catch (error) {
        console.debug('Could not save findings from the page-load review:', error.message);
    } finally {
        if (isCurrent()) {
            pendingReviewNotes.delete(key);
            await chrome.storage.session.remove(key).catch(() => {});
        }
    }
}

async function runPageLoadReport(tab, key, pending, enabled, run) {
    const revision = Symbol();
    pending.set(tab.id, revision);
    const isCurrent = () => pending.get(tab.id) === revision;
    const isEnabled = () => enabled() && isTabOnEngagedDomain(tab.url);
    try {
        await chrome.storage.session.set({[key]: {url: tab.url, running: true}});
        if (!isCurrent()) return;
        const report = isEnabled() ? await run() : undefined;
        if (report?.url === tab.url) {
            report.observedAt ??= new Date().toISOString();
            if (!report.viewport) Object.assign(report, await readNoteViewport(tab.id, tab.url));
        }
        if (!isCurrent()) return;
        if (!isEnabled()) {
            await chrome.storage.session.remove(key);
            return;
        }
        if (report?.url !== tab.url) throw new Error('The scanned page is no longer available.');
        await chrome.storage.session.set({[key]: report});
    } catch (error) {
        if (isCurrent()) {
            await chrome.storage.session.set({[key]: {url: tab.url, error: error.message}}).catch(() => {});
        }
    } finally {
        if (isCurrent()) pending.delete(tab.id);
    }
}

function logAccessibilityAutoNote({url, violations, needsReview, observedAt, viewport, zoom}, tabId) {
    if (!violations.length && !needsReview.length) return;
    const findings = [`@AutoNote Axe Accessibility Review`, `Page: ${url}`];
    for (const [label, rules] of [['Issues', violations], ['Needs Manual Review', needsReview]]) {
        if (!rules.length) continue;
        findings.push(`\n${label} (${rules.length})`);
        for (const {help, id, elements} of rules) {
            findings.push(`- ${help} (${id})`);
            for (const element of elements) {
                findings.push(formatNoteLocator(accessibilityNoteLocator(url, element)));
                if (element.guidance) findings.push(`  - ${element.guidance.replace(/\s+/g, ' ')}`);
            }
        }
    }
    return saveNoteFromMessage(findings.join('\n'), {pageUrl: url, tabId, metadata: {findingSource: 'axe', observedAt, viewport, zoom}});
}

function logEvent(event) {
  var eventId = Math.floor(Date.now());
  console.log(event);
  downloadAsLog("userEvent"+"_"+eventId, event);
}


async function saveComments(tab) {
  await requireObservedPanelTab(tab?.id, tab?.url);
  const response = await chrome.tabs.sendMessage(tab.id, {method: 'scanCommentsForSave'}, {frameId: 0});
  if (response?.url === tab.url) await saveCommentsAsMarkdown(response.comments, response.url);
}


function saveAsMhtml(tabId, output = currentOutput()) {
  void (async () => {
    const tab = tabId === undefined ? await getCurrentTab() : await chrome.tabs.get(tabId);
    const saveLocal = sessionSavesEventFiles(output.session);
    if (tab && (saveLocal || automaticCaptureTarget(output, tab.url))) {
      await captureObservedPageFile(tab.id, output, saveLocal);
    }
  })().catch(error => console.warn('MHTML capture failed:', error.message));
}

async function captureObservedPageFile(tabId, output, saveLocal = true) {
  const blob = await chrome.pageCapture.saveAsMHTML({tabId});
  if (!blob?.size) throw new Error('Chrome returned an empty MHTML snapshot.');
  const filename = outputFilename('mhtmldata', 'mhtml', output);
  if (!saveLocal) {
    await downloadObservedEvidence({filename}, output, {tabId}, downloadPanelFile, blob, false);
    return filename;
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 12288) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 12288))));
  }
  await downloadObservedEvidence({url: 'data:multipart/related;base64,' + chunks.join(''), filename}, output, {tabId},
    downloadPanelFile, blob);
  return filename;
}

async function downloadPostForm(details) {
  if (!isObservatronEngaged() || !options.onPostSubmit || details.method !== 'POST' ||
      !details.requestBody || details.tabId < 0) return;
  const tab = await chrome.tabs.get(details.tabId).catch(() => undefined);
  if (!tab || !options.onPostSubmit || !isTabOnEngagedDomain(details.type === 'main_frame'
    ? details.url : tab.pendingUrl || tab.url)) return;
  const output = currentOutput();
  if (sessionSavesEventFiles(output.session)) {
    downloadAsLog('form_post', {url: details.url, method: details.method, formData: details.requestBody.formData}, undefined, output);
  } else {
    const pageUrl = details.type === 'main_frame' ? details.url : tab.url;
    const target = automaticCaptureTarget(output, pageUrl);
    if (target) void globalThis.observatronSync.record('page', {
      title: 'Form submitted', eventType: 'formPost', method: details.method, url: details.url, pageUrl
    }, {tabId: tab.id, time: details.timeStamp}, target);
  }
}

function downloadAsLog(fileNameAppend, objectToWrite, attribute, output = currentOutput()){

  // https://developer.mozilla.org/en-US/docs/Web/API/Blob

  if(objectToWrite === undefined || !sessionSavesEventFiles(output.session)){
    return;
  }
  

  var outputObject = {};
  if(attribute!==undefined){
    if(!objectToWrite.hasOwnProperty(attribute)){
      return;
    }
    outputObject[attribute] = objectToWrite[attribute];
  }else{
    outputObject=objectToWrite;
  }

  var jsonString = JSON.stringify(outputObject);
  var dataURL = 'data:application/json;charset=utf-8,' + encodeURIComponent(jsonString);

  const downloadFileName = outputFilename(fileNameAppend, 'json', output);

  chrome.downloads.download(
        {
          url: dataURL,
          filename: downloadFileName
        },function(downloadId){
      console.log(downloadFileName);
      console.log("download begin, the download is:" + downloadFileName);
  });
  
}

async function takeScreenshotIfWeCareAboutPage(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active && isTabOnEngagedDomain(tab.pendingUrl || tab.url)) {
      const output = currentOutput();
      const saveLocal = sessionSavesEventFiles(output.session);
      if (!saveLocal && !automaticCaptureTarget(output, tab.url)) return;
      const asset = panelScreenshotAsset(await capturePanelTab(tabId, tab.url, 'jpeg'), '', output);
      await downloadObservedEvidence(asset, output, {tabId}, undefined, undefined, saveLocal);
    }
  } catch (error) {
    console.debug('Could not capture the observed page:', error.message);
  }
}

function automaticCaptureTarget(output, url) {
  const target = globalThis.observatronSync?.target(url);
  return target?.sessionId === output.session?.serverSync?.sessionId ? target : undefined;
}









async function requireMatchingPanelTab(tabId, pageUrl) {
  if (!Number.isInteger(tabId) || typeof pageUrl !== 'string' || !pageUrl) {
    throw new Error('The target page URL is unavailable.');
  }
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== pageUrl || (tab.pendingUrl && tab.pendingUrl !== pageUrl)) {
    throw new Error('The target page changed. Try again on the current page.');
  }
  return tab;
}

async function requireObservedPanelTab(tabId, pageUrl) {
  const tab = await requireMatchingPanelTab(tabId, pageUrl);
  if (!isPageInObservedScope(tab.url, options)) throw new Error('This domain is not monitored by Observatron.');
  return tab;
}

async function capturePanelTab(tabId, pageUrl, format, {prepare, verify} = {}) {
  const tab = await requireObservedPanelTab(tabId, pageUrl);
  if (!tab.active) throw new Error('Activate the target page before taking its screenshot.');

  let switched = false;
  const onActivated = active => {
    if (active.windowId === tab.windowId && active.tabId !== tabId) switched = true;
  };
  chrome.tabs.onActivated.addListener(onActivated);
  try {
    if (prepare) await prepare();
    if (switched) throw new Error('The active tab changed during capture. Try again.');
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {format});
    if (verify) await verify();
    const current = await requireObservedPanelTab(tabId, pageUrl);
    if (switched || !current.active) throw new Error('The active tab changed during capture. Try again.');
    return {dataUrl, tab};
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated);
  }
}

async function captureScreenshotRegion(tabId, pageUrl, selection, downloadRegion, output) {
  const {id, documentId, rect, viewport} = selection || {};
  if (!id || !documentId || !rect || !viewport) throw new Error('Select a region in the current page first.');
  const target = {tabId, documentIds: [documentId]};
  async function check(method) {
    const [{result} = {}] = await chrome.scripting.executeScript({
      target, args: [method, id, pageUrl, viewport],
      func: (action, captureId, url, expected) => globalThis.observatronRegionTools?.[action](captureId, url, expected)
    }).catch(() => []);
    if (!result) throw new Error('The page or viewport changed before the region was captured. Select the region again.');
  }

  let dataUrl;
  try {
    ({dataUrl} = await capturePanelTab(tabId, pageUrl, 'png', {
      prepare: () => check('prepare'), verify: () => check('verify')
    }));
  } finally {
    await chrome.scripting.executeScript({target, args: [id],
      func: captureId => { globalThis.observatronRegionTools?.restore(captureId); }
    }).catch(() => {});
  }
  const {image, pixels} = await cropRegionScreenshot(dataUrl, rect, viewport);
  if (!downloadRegion) return {image, width: pixels.width, height: pixels.height};

  const timestamp = new Date().toISOString();
  const filename = outputFilename(`region_screenshot_${nextNoteId()}`, 'png', output);
  await downloadObservedEvidence({url: image, filename}, output, {tabId}, downloadPanelFile);
  const event = {eventType: 'regionScreenshot', url: pageUrl, timestamp, rect, pixels, screenshot: filename};
  if (!sessionSavesEventFiles(output.session)) {
    const target = automaticCaptureTarget(output, pageUrl);
    if (target) void globalThis.observatronSync.record('page', {...event, title: 'Region screenshot'}, {tabId}, target);
    return {filename, eventFileSaved: false};
  }
  const json = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(event))}`;
  try {
    await downloadPanelFile({url: json, filename: filename.replace(/\.png$/, '.json')});
  } catch (error) {
    return {filename, warning: `Region PNG saved. Could not save the event JSON. ${error.message}`};
  }
  return {filename};
}

async function downloadPanelFile(asset) {
  const id = await chrome.downloads.download(asset);
  return new Promise((resolve, reject) => {
    function finish(state, error) {
      if (state === 'in_progress') return;
      chrome.downloads.onChanged.removeListener(onChanged);
      if (state === 'complete') resolve();
      else reject(new Error(error ? `Chrome interrupted the download (${error}).` : 'Chrome did not finish the download.'));
    }
    function onChanged(change) {
      if (change.id === id && change.state?.current) finish(change.state.current, change.error?.current);
    }
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({id}).then(([item]) => finish(item?.state, item?.error), () => finish());
  });
}

async function selectedElementBounds(tabId, pageUrl, element, recordingId) {
  await requireObservedPanelTab(tabId, pageUrl);
  if ((!element?.selector && !element?.finding && !element?.selectors?.length) || element.pageUrl !== pageUrl) {
    throw new Error('Select an element on the target page first.');
  }
  if (element.inShadowRoot) throw new Error(recordingId ? 'This element is inside a shadow root. Use Start Region Recording.'
    : 'This element is inside a shadow root. Use Take Screenshot to capture the page.');
  const {rect, problem, documentId} = await new Promise(resolve => getUpdatedRect(element.selector || '', tabId,
    (rect, problem, documentId) => resolve({rect, problem, documentId}), {
    pageUrl, elementUrl: element.elementUrl, inFrame: element.inFrame, finding: element.finding,
    selectors: element.selectors, singleMatch: element.singleMatch, recordingId
  }));
  if (problem) throw new Error(problem);
  if (!rect) throw new Error(element.inFrame
    ? 'Could not find a visible element in the frame. Element capture supports direct, same-origin frames.'
    : 'The selected element has no visible area on the target page. Select a visible element and try again.');
  return {rect, documentId};
}

async function captureSelectedElement(tabId, pageUrl, element) {
  const {rect, documentId} = await selectedElementBounds(tabId, pageUrl, element);
  const {dataUrl} = await capturePanelTab(tabId, pageUrl, 'png');
  const cropped = await new Promise(resolve => cropElementScreenshot(dataUrl, rect, tabId, resolve, documentId));
  if (!cropped) throw new Error('Could not crop the selected element screenshot.');
  return cropped;
}

function currentOutput() {
  const {filepath, fileprefix, folderStructure, sessionName} = options;
  return {filepath, fileprefix, folderStructure, sessionName, session: activeObservatronSession(sessions)};
}

function outputFilename(name, extension, {filepath, fileprefix, folderStructure, sessionName, session} = currentOutput()) {
  return getFileName(filepath, fileprefix, name, extension, session?.name ?? sessionName, folderStructure, session?.startDate);
}

function panelScreenshotAsset({dataUrl, tab}, suffix, output) {
  const dimensions = tab.width && tab.height ? '-' + tab.width + 'x' + tab.height : '';
  return {url: dataUrl, filename: outputFilename('screenshot' + dimensions + suffix, 'jpg', output)};
}

async function downloadObservedEvidence(asset, output, details, download = asset => chrome.downloads.download(asset), blob, saveLocal = true) {
  const target = output.session?.serverSync;
  const result = saveLocal ? await download(asset) : undefined;
  if (target) await globalThis.observatronSync?.attachment({...asset, blob}, target, details);
  return result;
}

async function handlePanelPageAction({method, tabId, pageUrl, noteText, withScreenshot, withElementScreenshot, capturePageScreenshot, recordingId,
  element, source, selection, downloadRegion, regionAttachments = [], captureLocatorScreenshots, locatorFindings, recordings,
  notePageUrl = pageUrl, noteResourceUrl, captureSavedPage, noteTabId = tabId, metadata, recentActivity: activityOptions}) {
  const output = currentOutput();
  if (method === 'prepareElementRecording') {
    if (typeof recordingId !== 'string' || !/^[a-f\d-]{36}$/i.test(recordingId)) throw new Error('This recording selection is unavailable.');
    const {documentId} = await selectedElementBounds(tabId, pageUrl, element, recordingId);
    if (!documentId) throw new Error('The target document is unavailable.');
    return {documentId};
  }
  if (method === 'captureScreenshotRegion') return captureScreenshotRegion(tabId, pageUrl, selection, downloadRegion === true, output);
  if (method === 'savePage') {
    await requireObservedPanelTab(tabId, pageUrl);
    return {filename: await captureObservedPageFile(tabId, output)};
  }
  if (method === 'takeScreenshot') {
    const asset = panelScreenshotAsset(await capturePanelTab(tabId, pageUrl, 'jpeg'), '', output);
    await downloadObservedEvidence(asset, output, {tabId});
    return {filename: asset.filename};
  }
  if (method === 'takeElementScreenshot' || method === 'capturePanelElementScreenshot') {
    const url = await captureSelectedElement(tabId, pageUrl, element);
    const filename = outputFilename('element_screenshot', 'png', output);
    await downloadObservedEvidence({url, filename}, output, {tabId});
    return {filename};
  }

  const requestedAt = Date.now();
  const noteId = nextNoteId();
  const locators = readNoteLocators(noteText);
  const screenshots = [];
  const pages = [];
  const attachmentErrors = [];
  let recentActivity;
  if (activityOptions) {
    try {
      const activity = await collectRecentActivity(activityOptions);
      if (activity.events.length) recentActivity = activity;
      else attachmentErrors.push('No recent activity matched your selection.');
    } catch (error) {
      attachmentErrors.push(`Could not attach recent activity. ${error.message}`);
    }
  }
  async function attachScreenshot(label, makeAsset, download = asset => chrome.downloads.download(asset)) {
    try {
      const asset = await makeAsset();
      await downloadObservedEvidence(asset, output, {tabId}, download);
      screenshots.push(asset.filename);
    } catch (error) {
      attachmentErrors.push(`Could not attach the ${label} screenshot. ${error.message}`);
    }
  }
  if (capturePageScreenshot || withScreenshot) {
    await attachScreenshot('page', async () =>
      panelScreenshotAsset(await capturePanelTab(tabId, pageUrl, 'jpeg'), '_note_' + noteId, output));
  }
  if (withElementScreenshot || element) {
    await attachScreenshot('element', async () => ({
      url: await captureSelectedElement(tabId, pageUrl, element),
      filename: outputFilename('element_screenshot_note_' + noteId, 'png', output)
    }));
  }
  if (captureLocatorScreenshots) {
    let capturedOrAttempted = capturePageScreenshot || withScreenshot || withElementScreenshot || Boolean(element);
    for (const [index, locator] of locators.entries()) {
      const label = `locator (${locator.selectors.join(' → ')})`;
      await attachScreenshot(label, async () => {
        if (locator.pageUrl !== pageUrl) throw new Error(`Open ${locator.pageUrl} to capture this locator.`);
        // Chrome permits two visible-tab captures per second.
        if (capturedOrAttempted) await new Promise(resolve => setTimeout(resolve, 550));
        capturedOrAttempted = true;
        const url = await captureSelectedElement(tabId, pageUrl, {
          ...locator, elementUrl: pageUrl, finding: locatorFindings?.[formatNoteLocator(locator)]
        });
        return {url, filename: outputFilename(`locator_screenshot_${index + 1}_note_${noteId}`, 'png', output)};
      }, downloadPanelFile);
    }
  }
  for (const [index, url] of regionAttachments.entries()) {
    await attachScreenshot(`region ${index + 1}`, async () => {
      if (typeof url !== 'string' || !url.startsWith(`blob:${chrome.runtime.getURL('')}`)) {
        throw new Error('The captured image is no longer in the draft.');
      }
      return {url, filename: outputFilename(`region_screenshot_${index + 1}_note_${noteId}`, 'png', output)};
    }, downloadPanelFile);
  }
  if (captureSavedPage) {
    try {
      await requireObservedPanelTab(tabId, pageUrl);
      pages.push(await captureObservedPageFile(tabId, output));
    } catch (error) { attachmentErrors.push('Could not attach the saved page. ' + error.message); }
  }
  const activityWarning = await saveNoteFromMessage(noteText, {screenshots, noteId, source, locators, recordings, pages, output,
    pageUrl: notePageUrl, resourceUrl: noteResourceUrl, metadata, recentActivity, tabId: noteTabId, requestedAt});
  if (activityWarning) attachmentErrors.push(activityWarning);
  return {attachmentErrors};
}
