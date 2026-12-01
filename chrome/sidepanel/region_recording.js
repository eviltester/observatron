'use strict';

let mcpVideoControls;

{
    const startButton = document.getElementById('start-region-recording');
    const startControls = document.getElementById('start-recording-actions');
    const activeButton = document.getElementById('record-active-element');
    const selectedButton = document.getElementById('record-selected-element');
    const stopButton = document.getElementById('stop-region-recording');
    const withNote = document.getElementById('recording-with-note');
    const spinner = document.getElementById('region-recording-spinner');
    const status = document.getElementById('region-recording-status');
    let recording;
    let preparing = false;

    function showStatus(text = '', action = '', saving = false) {
        status.textContent = text;
        status.hidden = !text;
        startControls.hidden = Boolean(action);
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
        showStatus(`Saving ${run.source} recording…`, 'Stop and Save', true);
        if (run.recorder.state !== 'inactive') run.recorder.stop();
        const blob = await run.result;
        releaseSources(run);
        if (!blob.size) {
            recording = undefined;
            startButton.disabled = false;
            showStatus('Chrome did not produce any video frames.');
            return;
        }
        const video = URL.createObjectURL(blob);
        let filename;
        try {
            ({filename} = await sendPanelAction('saveRegionRecording', run.tab, {video, recordingSource: run.source}));
        } catch (error) {
            run.phase = 'readyToSave';
            showStatus(`Could not save the ${run.source} recording. ${error.message}`, 'Retry Save');
            return;
        } finally {
            URL.revokeObjectURL(video);
        }
        recording = undefined;
        startButton.disabled = false;
        const label = run.source === 'element' ? 'Element' : 'Region';
        const reason = run.stopReason ? run.stopReason + ' ' : '';
        if (run.withNote) {
            showStatus(reason + label + ' recording saved as WebM and added to the note draft.');
            await addRecordingToNoteDraft(filename, run.tab.url, label);
        } else {
            showStatus(reason + label + ' recording saved as WebM.');
        }
        return filename;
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
            if (run.phase !== 'recording') return;
            if (message?.action === 'bounds' && run.source === 'element') run.rect = message.rect;
            if (message?.action === 'stop') {
                run.stopReason = message.reason;
                void finish(run);
            }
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

    async function begin(run, {id, documentId, rect, viewport}, signal) {
        signal?.throwIfAborted();
        const {tab, video} = run;
        const element = run.source === 'element';
        run.rect = rect;
        run.selectionId = id;
        run.target = {tabId: tab.id, documentIds: [documentId]};
        const [{result: prepared} = {}] = await chrome.scripting.executeScript({
            target: run.target, args: [id, tab.url, viewport, element],
            func: (selectionId, url, selectionViewport, followElement) =>
                globalThis.observatronRegionTools.prepareRecording(selectionId, url, selectionViewport, followElement)
        });
        if (!prepared || run.sourceChanged) throw new Error(`The page or viewport changed. Select the ${run.source} again.`);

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
        signal?.throwIfAborted();
        if (run.sourceChanged) throw new Error(`The page or viewport changed. Select the ${run.source} again.`);
        const pixels = regionVideoBounds(rect, viewport, video.videoWidth, video.videoHeight);
        if (!pixels) throw new Error(`Chrome did not provide a video frame for the selected ${run.source}.`);

        const canvas = document.createElement('canvas');
        canvas.width = pixels.width;
        canvas.height = pixels.height;
        const context = canvas.getContext('2d');
        const draw = () => {
            const crop = regionVideoBounds(run.rect, viewport, video.videoWidth, video.videoHeight);
            if (!crop) return;
            const scale = Math.min(canvas.width / crop.width, canvas.height / crop.height);
            const width = crop.width * scale;
            const height = crop.height * scale;
            if (element) {
                context.fillStyle = 'black';
                context.fillRect(0, 0, canvas.width, canvas.height);
            }
            context.drawImage(video, crop.left, crop.top, crop.width, crop.height,
                element ? (canvas.width - width) / 2 : 0, element ? (canvas.height - height) / 2 : 0,
                element ? width : canvas.width, element ? height : canvas.height);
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
        draw();
        run.output.getVideoTracks()[0].requestFrame();
        run.phase = 'recording';
        function nextFrame() {
            if (run.phase !== 'recording') return;
            draw();
            run.frame = video.requestVideoFrameCallback(nextFrame);
        }
        nextFrame();
        // Static tabs may stop sending frames. Keep their hold time in the WebM.
        run.idleFrames = setInterval(draw, 250);
        showStatus(element ? 'Recording element…' : 'Recording region…', 'Stop and Save');
        void chrome.scripting.executeScript({target: run.target, args: [id, rect],
            func: (selectionId, bounds) => globalThis.observatronRegionTools?.showRecording(selectionId, bounds)
        }).catch(() => {});
    }

    async function start(expectedTab, saveWithNote, readElement, signal) {
        signal?.throwIfAborted();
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
        if (recording) throw new Error('A recording is already in progress.');
        const run = {tab, phase: 'selecting', withNote: saveWithNote, source: readElement ? 'element' : 'region'};
        recording = run;
        showStatus(readElement ? 'Preparing the element…' : 'Select a region to record.');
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
                    throw new Error(readElement
                        ? 'Click the Observatron toolbar icon on this page to grant access, then try Record Element again.'
                        : 'In this tab, right-click the Observatron toolbar icon and choose Tools → Start Region Recording to grant access.');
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
            signal?.throwIfAborted();
            if (run.sourceChanged) throw new Error('The tab changed before recording could start.');
            if (readElement) {
                const element = await readElement(tab);
                const id = crypto.randomUUID();
                const {documentId} = await sendPanelAction('prepareElementRecording', tab, {element, recordingId: id});
                const target = {tabId: tab.id, documentIds: [documentId]};
                await chrome.scripting.executeScript({target, files: ['javascript/region_selection.js']});
                const [{result} = {}] = await chrome.scripting.executeScript({target, args: [id, tab.url],
                    func: (selectionId, url) => globalThis.observatronRegionTools.elementSelection(selectionId, url)});
                signal?.throwIfAborted();
                if (!result || run.sourceChanged) throw new Error('The element is no longer visible on the target page.');
                await begin(run, {...result, id, documentId}, signal);
            } else await selectPageRegion(tab, selection => begin(run, selection, signal), signal);
        } finally {
            if (run.phase === 'selecting') {
                releaseSources(run);
                recording = undefined;
                showStatus();
            }
        }
    }

    async function requestStart(tab, readElement, button = startButton) {
        if (preparing || recording || button.disabled) return;
        preparing = true;
        const warning = warningForAction(button);
        startButton.disabled = true;
        for (const control of [activeButton, selectedButton]) panelActionsInProgress.add(control);
        updateElementActionButtons();
        withNote.disabled = true;
        warning.clearWarning();
        try {
            await start(tab, withNote.checked, readElement);
        } catch (error) {
            warning.showWarning(error.message);
        } finally {
            preparing = false;
            startButton.disabled = Boolean(recording);
            for (const control of [activeButton, selectedButton]) panelActionsInProgress.delete(control);
            updateElementActionButtons();
            withNote.disabled = Boolean(recording);
        }
    }

    startButton.addEventListener('click', () => { void requestStart(); });
    activeButton.addEventListener('click', () => { void requestStart(undefined, activeElementForPanel, activeButton); });
    selectedButton.addEventListener('click', () => { void requestStart(undefined, selectedElementForPanel, selectedButton); });
    stopButton.addEventListener('click', () => { if (recording) void finish(recording); });

    mcpVideoControls = {
        async start(tab, saveWithNote, readElement, signal) {
            if (preparing) throw new Error('A recording is already being prepared.');
            try {
                await start(tab, saveWithNote, readElement, signal);
                if (recording?.phase !== 'recording') throw new Error('Recording selection was cancelled.');
                return {state: 'recording', source: recording.source};
            } catch (error) {
                warningForAction(startButton).showWarning(error.message);
                throw error;
            }
        },
        async stop(tab) {
            if (recording?.tab.id !== tab.id || !['recording', 'readyToSave'].includes(recording.phase)) {
                throw new Error('There is no recording to stop or save on this page.');
            }
            const filename = await finish(recording);
            if (!filename) throw new Error(status.textContent || 'Could not save the recording.');
            return {filename};
        }
    };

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
