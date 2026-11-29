'use strict';

{
    const startButton = document.getElementById('start-region-recording');
    const stopButton = document.getElementById('stop-region-recording');
    const withNote = document.getElementById('recording-with-note');
    const spinner = document.getElementById('region-recording-spinner');
    const status = document.getElementById('region-recording-status');
    const startWarning = warningForAction(startButton);
    let recording;

    function showStatus(text = '', action = '', saving = false) {
        status.textContent = text;
        status.hidden = !text;
        startButton.hidden = Boolean(action);
        stopButton.hidden = !action;
        stopButton.textContent = action;
        stopButton.disabled = saving;
        withNote.disabled = Boolean(recording);
        spinner.hidden = !saving;
    }

    function releaseSources(run) {
        if (run.frame !== undefined) run.video.cancelVideoFrameCallback(run.frame);
        clearInterval(run.idleFrames);
        run.guard?.disconnect();
        if (!run.guard && run.target) {
            void chrome.scripting.executeScript({target: run.target, args: [run.selectionId],
                func: id => globalThis.observatronRegionTools?.restore(id)}).catch(() => {});
        }
        run.input?.getTracks().forEach(track => track.stop());
        run.output?.getTracks().forEach(track => track.stop());
        if (run.video) run.video.srcObject = null;
    }

    async function finish(run) {
        if (recording !== run || run.phase === 'saving' || run.phase === 'selecting') return;
        run.phase = 'saving';
        showStatus('Saving region recording…', 'Stop and Save', true);
        if (run.recorder.state !== 'inactive') run.recorder.stop();
        releaseSources(run);
        const blob = await run.result;
        if (!blob.size) {
            recording = undefined;
            startButton.disabled = false;
            showStatus('Chrome did not produce any video frames.');
            return;
        }
        const video = URL.createObjectURL(blob);
        let filename;
        try {
            ({filename} = await sendPanelAction('saveRegionRecording', undefined, {video}));
        } catch (error) {
            run.phase = 'readyToSave';
            showStatus(`Could not save the region recording. ${error.message}`, 'Retry Save');
            return;
        } finally {
            URL.revokeObjectURL(video);
        }
        recording = undefined;
        startButton.disabled = false;
        if (run.withNote) {
            showStatus('Region recording saved as WebM and added to the note draft.');
            await addRecordingToNoteDraft(filename, run.tab.url);
        } else {
            showStatus('Region recording saved as WebM.');
        }
    }

    function stopForTab(tabId) {
        if (recording?.tab.id !== tabId) return;
        recording.sourceChanged = true;
        if (recording.phase === 'recording') void finish(recording);
    }

    chrome.webNavigation.onBeforeNavigate.addListener(({tabId, frameId}) => {
        if (frameId === 0) stopForTab(tabId);
    });
    chrome.tabs.onUpdated.addListener((tabId, change) => {
        if (change.url !== undefined && change.url !== recording?.tab.url) stopForTab(tabId);
    });
    chrome.tabs.onRemoved.addListener(stopForTab);
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.observatron && recording &&
            !isPageInObservedScope(recording.tab.url, changes.observatron.newValue)) stopForTab(recording.tab.id);
    });
    chrome.runtime.onConnect.addListener(port => {
        const run = recording;
        if (!run?.selectionId || port.name !== `observatron-region-recording:${run.selectionId}` ||
            port.sender?.tab?.id !== run.tab.id) return;
        run.guard = port;
        port.onMessage.addListener(message => {
            if (message?.action === 'stop' && run.phase === 'recording') void finish(run);
        });
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            run.sourceChanged = true;
            if (run.phase === 'recording') void finish(run);
        });
    });
    window.addEventListener('pagehide', () => {
        if (recording) releaseSources(recording);
    });

    async function begin(run, {id, documentId, rect, viewport}) {
        const {tab, video} = run;
        run.selectionId = id;
        run.target = {tabId: tab.id, documentIds: [documentId]};
        const [{result: prepared} = {}] = await chrome.scripting.executeScript({
            target: run.target, args: [id, tab.url, viewport],
            func: (selectionId, url, selectionViewport) =>
                globalThis.observatronRegionTools.prepareRecording(selectionId, url, selectionViewport)
        });
        if (!prepared || run.sourceChanged) throw new Error('The page or viewport changed. Select the region again.');

        let readinessTimeout;
        try {
            const ready = await Promise.race([run.ready, new Promise(resolve => {
                readinessTimeout = setTimeout(() => resolve(false), 5000);
            })]);
            if (!ready) throw new Error(run.playbackError || 'Chrome did not provide video for this tab.');
        } finally {
            clearTimeout(readinessTimeout);
        }

        // Use a fresh frame after the selector has closed and the HUD has been hidden.
        await new Promise(resolve => {
            const frame = video.requestVideoFrameCallback(() => {
                clearTimeout(fallback);
                resolve();
            });
            const fallback = setTimeout(() => {
                video.cancelVideoFrameCallback(frame);
                resolve();
            }, 500);
        });
        if (run.sourceChanged) throw new Error('The page or viewport changed. Select the region again.');
        const pixels = regionVideoBounds(rect, viewport, video.videoWidth, video.videoHeight);
        if (!pixels) throw new Error('Chrome did not provide a video frame for the selected region.');

        const canvas = document.createElement('canvas');
        canvas.width = pixels.width;
        canvas.height = pixels.height;
        const context = canvas.getContext('2d');
        const draw = () => {
            const crop = regionVideoBounds(rect, viewport, video.videoWidth, video.videoHeight);
            if (crop) context.drawImage(video, crop.left, crop.top, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
        };
        draw();
        run.output = canvas.captureStream(30);
        const mimeType = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm']
            .find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error('Chrome cannot encode WebM in this session.');
        run.recorder = new MediaRecorder(run.output, {mimeType});
        run.result = new Promise(resolve => {
            const chunks = [];
            run.recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
            run.recorder.addEventListener('stop', () => resolve(new Blob(chunks, {type: 'video/webm'})), {once: true});
        });
        run.recorder.addEventListener('error', () => { void finish(run); }, {once: true});
        run.recorder.start(1000);
        run.phase = 'recording';
        function nextFrame() {
            if (run.phase !== 'recording') return;
            draw();
            run.frame = video.requestVideoFrameCallback(nextFrame);
        }
        nextFrame();
        // Static tabs may stop sending frames. Keep their hold time in the WebM.
        run.idleFrames = setInterval(draw, 250);
        showStatus('Recording region…', 'Stop and Save');
        void chrome.scripting.executeScript({target: run.target, args: [id, rect],
            func: (selectionId, bounds) => globalThis.observatronRegionTools?.showRecording(selectionId, bounds)
        }).catch(() => {});
    }

    async function start(expectedTab, saveWithNote) {
        if (recording) throw new Error('Save the current recording before starting another.');
        if (selectingRegion) throw new Error('Finish or cancel the current region selection first.');
        const tab = await requirePanelTab();
        if (expectedTab && (tab.id !== expectedTab.id || tab.url !== expectedTab.url)) {
            throw new Error('The target tab changed before recording could start.');
        }
        if (!tab.active) throw new Error('Activate the target page before starting a recording.');
        const {observatron} = await chrome.storage.local.get('observatron');
        if (!isPageInObservedScope(tab.pendingUrl || tab.url, observatron)) {
            throw new Error('This domain is not monitored by Observatron.');
        }
        if (recording) throw new Error('A region recording is already in progress.');
        const run = {tab, phase: 'selecting', withNote: saveWithNote};
        recording = run;
        showStatus('Select a region to record.');
        try {
            const [{result: size} = {}] = await chrome.scripting.executeScript({
                target: {tabId: tab.id}, args: [tab.url], func: url => {
                    if (document.hidden || location.href !== url) return null;
                    return {width: Math.round(window.innerWidth * window.devicePixelRatio),
                        height: Math.round(window.innerHeight * window.devicePixelRatio)};
                }
            });
            if (!size || run.sourceChanged) throw new Error('The tab changed before recording could start.');
            const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tab.id}).catch(error => {
                if (/not been invoked|activeTab/i.test(error.message)) {
                    throw new Error('In this tab, right-click the Observatron toolbar icon and choose Tools → Start Region Recording to grant access.');
                }
                throw error;
            });
            run.input = await navigator.mediaDevices.getUserMedia({audio: false, video: {
                mandatory: {chromeMediaSource: 'tab', chromeMediaSourceId: streamId, maxWidth: size.width, maxHeight: size.height}
            }});
            run.input.getVideoTracks()[0].addEventListener('ended', () => stopForTab(tab.id), {once: true});
            run.video = document.createElement('video');
            run.video.muted = true;
            run.video.srcObject = run.input;
            run.ready = run.video.play().then(() => true, error => {
                run.playbackError = error.message;
                return false;
            });
            if (run.sourceChanged) throw new Error('The tab changed before recording could start.');
            await selectPageRegion(tab, selection => begin(run, selection));
        } finally {
            if (run.phase === 'selecting') {
                releaseSources(run);
                recording = undefined;
                showStatus();
            }
        }
    }

    async function requestStart(tab) {
        if (startButton.disabled) return;
        startButton.disabled = true;
        withNote.disabled = true;
        startWarning.clearWarning();
        try {
            await start(tab, withNote.checked);
        } catch (error) {
            startWarning.showWarning(error.message);
        } finally {
            startButton.disabled = Boolean(recording);
            withNote.disabled = Boolean(recording);
        }
    }

    startButton.addEventListener('click', () => { void requestStart(); });
    stopButton.addEventListener('click', () => { if (recording) void finish(recording); });

    if (panelInspectedTabId === undefined) {
        let lastRequest;
        watchPanelPageReport(regionRecordingRequestKey, async request => {
            if (!request || request.id === lastRequest) return;
            lastRequest = request.id;
            const tab = shownPanelTab;
            const key = regionRecordingRequestKey(tab.id);
            await chrome.storage.session.remove(key).catch(() => {});
            if (!await showPanelView('tools-tab')) return;
            await requestStart(tab);
        });
    }
}
