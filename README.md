# Observatron

Observatron is a Chrome extension for gathering evidence while you explore and test web applications. It can take screenshots, save MHTML page snapshots, log browser events, and organise notes, bugs, questions, and todos.

The side panel has page checks for broken links, broken images, HTML comments, and accessibility. Traffic Monitor searches HTTP request and response bodies, Network Errors collects failed requests, and Console Monitor collects console messages and JavaScript errors. You can add findings to your notes alongside your other session evidence.

Use the **Report** tab to preview a testing session and export selected notes and evidence to Markdown or HTML. See [Session Reporting](#session-reporting).

The **Monitors** tab also includes Core Web Vitals, resource size alerts, HTML validation, and ES Check for target browsers. See [Performance and Page Quality](#performance-and-page-quality).

You can download this from the Chrome Store:

- [The Observatron Chrome Store Page](https://chrome.google.com/webstore/detail/test-observer-the-observa/gdiemnbjpblghfbejnbohdnnmodbknoe)

### Install from a GitHub release

1. Download `observatron-v-<version>.zip` from **Assets** on the [releases page](https://github.com/eviltester/observatron/releases) and extract it.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.

If you cloned this repository, select the `chrome` folder to load the extension directly.

## Automated Observation

Click the Observatron toolbar icon to open the side panel. Use **Start Observing** and **Stop Observing** above the sidebar tabs to control automated observation. The toolbar icon and the indicator above the tabs turn green while observing and red when stopped.

Automated events follow the observed-domain list. Starting observation adds the current tab’s hostname. You can write a manual note from the Notes view on any page.

Right-click the toolbar icon for **Show Side Panel**, the **Tools** submenu, or the observation controls. Chrome displays the split red-and-green extension icon beside the panel title. Stopping keeps the side panel open.

As you browse and test, you will see files download based on the configured options.

These will be in a `\observatron` folder in your downloads folder.

You will see screenshots and .mhtml files.

- screenshots are taken when you load a page, and when you scroll
- `.mhtml` files are extracted when you load a page

`.mhtml` files can be opened in a browser and are the packaged css, and html of the page at the time.

screenshots are what was shown on the screen.

If you right click on the icon and choose options then you can configure the extension.

- [ ] On Scroll (take a screenshot when you finish scrolling)
- [ ] On Resize (take a screenshot after you resize the browser window)
- [ ] On Page Load (take a screenshot and save an mhtml when the page loads)
- [ ] On Page Updated (take a screenshot and save an mhtml when the page updates)
- [ ] Screenshot On Double click (take a screenshot when you double click on the page)
- [ ] Log POST form contents to a file (should log form Posts to a json file - off by default) 

You can also configure the folder (within dowloads to save the files e.g. change it to match the feature you are testing). Also the file prefix. And the timeouts the system uses for checking if you are still scrolling or still resizing.

## Double Click Screenshots

If the observatron is engaged and you have configured "Double Click Screenshots" then you can take a screenshot by double clicking on the page.

## Instant Functions

Some functionality is available regardless of the engaged state of the observatron.

The context menu's **Tools** submenu has these actions:

- **Take Screenshot Now**
- **Save as MHTML Now**
- **Take Note**
- **Save Comments**

"Take Note" is also mapped to a key, by default this is "Ctrl+Shift+L" or "Cmd+Shift+L" on Mac

You can configure key mappings using [chrome://extensions/configureCommands](chrome://extensions/configureCommands)

## Taking Notes

Initiate a note taking using the separate web page by:
- using the context menu
- the keyboard short cut

In the side panel, select **Notes → New Note**. You can also expand **Notes** on the **Observatron** tab and select **New Note** there.

Or use the Observatron panel in the dev tools.

When faced with the dialog:

> Add Note to log 
> (? question, ! bug, - todo, * checkpoint, @customtype)

You can type in text and it will be logged to a json file in your download folder.

By default it will be saved as type "note".

If you prefix the text with "?" then it will be saved as a question e.g. "? should the system do this?"

e.g. Saved as "obs_2019-02-20-11-32-57-208-question_1550662375417.json"

~~~~~~~~
{"type":"question","text":"should the system do this?","id":"1550662375417"}
~~~~~~~~

Choose **Include screenshot** to capture the visible page with the note, or **Include element screenshot** to attach a crop. Then click **Save Note**.

Type of notes are:

- "?" `question`
- "!" `bug`
- "-" `todo`
- "@anythingyouwant" where "anythingyouwant" is the type you want

In **Saved Notes**, each row shows the date and local time. Expand a note to see its contents and actions. Use **Change Type** on an open note to choose a built-in or custom type. A custom type ending in `[]` supports both statuses.

New notes store the source page in a separate `pageUrl` field. A draft keeps its starting page as you switch tabs. Findings can also carry a `resourceUrl` for the affected request, link, or image. Expand a saved note to see these URLs. JSON and text exports include them when available. For older notes, Observatron can recover the page from a single explicit page line or an element locator.

Finding notes include the review or monitor that produced them and the time the finding was observed. Notes also show the viewport in CSS pixels and browser zoom when those values are available. Responsive Axe findings keep the viewport used during the scan. Live monitor findings record the viewport and zoom when you open the note draft, if the source page is still available. Expand a saved note to see these details, or export them as JSON or text.

When saving a note with **Include element screenshot**, choose the last clicked element or the selection in DevTools. The note links to the cropped image when capture succeeds. If a screenshot fails, Observatron saves the note and shows the reason below **Save Note**.

When you save a screenshot it will have `_note_noteid` at the end of the filename.

e.g. "obs_2019-02-20-11-32-57-314-screenshot-1201x1104_note_1550662375417.jpg"

This can help you cross-reference screenshots to notes, although the timestamping should mean that the screenshot is the next file saved after the note.

## Testing Sessions

Click **New Session** in the session row and review the download folder. Enter an optional label and a charter describing what you want to test, then click **Start Session**. The default name uses the local start time, for example `session-14-30-52`. A label like `Checkout` gives `checkout-14-30-52`. Observatron adds a number if the name is already in use that day. The folder uses the session's start date for captures made after midnight.

Observatron records the browser version and operating system when you start a session. You can enter the application environment and build when creating or editing it. Expand **Session details** to see the current charter and environment. Click **Edit** in the session row to update them, or choose an earlier session in the editor. In the Notes Collection, choose **This Session** for notes saved during the active session or **All Sessions** to include earlier notes.

The session row in **Observatron** and **Notes** shows the active session and the folder where its files are saved. When the row says **No active session**, notes still appear in **Saved Notes** and their JSON files go to the dated folder shown in the panel.

## Session Reporting

Open **Report** and choose a session to preview its charter, environment and notes. The session picker marks the most recently started session as **Active**. **Notes without a saved session** includes notes created before you started a session and imported notes whose session is absent from this Chrome profile. Expand **Notes in report** to choose what to include. The preview lists pages referenced by the selected notes and groups saved findings by check. Open bugs and other open findings appear first. Select a note's saved or observed date to open it in **Notes**. Add an optional outcome while the panel is open.

Click **Authorize Screenshot Folder** in **Report** and select the main Observatron output folder in Downloads. Observatron remembers it and loads screenshots as you switch sessions. If Chrome asks you to renew access, use **Reconnect Screenshot Folder**. Use **Change Folder** if you move your captures or change the output folder in Options.

**Export Markdown** and **Export HTML** download the report to the session folder and show screenshots inline. Recordings are linked. Keep the report and evidence in the same folder structure when sharing them.

## Local Server and Dashboard

1. In the Observatron repository, run `npm install`, then `npm run server` with Node.js 24 or newer.
2. Open the local dashboard at `http://127.0.0.1:37685` or select **Open Sync Dashboard** in Observatron, Report, or **Options → Local Server**. Under **Extension pairing**, generate a pairing key or show the existing one, then select **Copy key**.
3. In **Options → Local Server**, enter the server address and paste the key, then select **Pair server**.
4. When prompted, choose **Start session syncing** to send saved notes and capture new activity for your current session. Choose **Not now** to stay paired and start syncing later from Options or Observatron. You can also create a **New Session** with **Sync to server** checked. **Capture HTTP text bodies** is selected by default. Evidence captured before sync started is in your local Downloads.
5. The dashboard home page shows totals and five recent sessions. Select **View all sessions** to open the archive at `/sessions`. Each entry links to its own `/session/<id>` page with **Timeline**, **Traffic**, and **Notes & Report**.

The timeline brings together browser actions, navigation, console messages, reviews, monitor findings, notes, and evidence. Filter by event type, tab, URL, text, or time. Traffic shows requests, redirects, failures, headers, timings, and any captured bodies. Review notes alongside their evidence and nearby events from the same tab. Select the notes for a report, then download a ZIP with a Markdown or HTML report and its evidence. Use Observatron to edit notes.

Recording uses **Observation scope**. It includes third-party requests made by tabs in scope, and keeps traffic from different tabs separate even if their page URLs match. It records what Chrome exposes while capture is attached. If Chrome ends capture on a tab, the timeline shows a gap. Pause and resume the recording to retry the connection to that tab.

Text bodies are capped at 128 KiB each after redaction. Observatron masks common credential fields in URLs, headers and captured text. Binary bodies and response bodies beyond Chrome's capture buffer are omitted. Check screenshots, recordings, saved pages and free-text notes for sensitive test data before sharing a report.

In **Options → Local Server** or **Observatron**, use **Pause session syncing** to suspend automatic capture, **Start session syncing** to resume, and **Finish session syncing** to end capture for the session. Starting another session also finishes the previous capture. Saved notes and pending uploads can still sync while automatic capture is paused. Outgoing data is queued in Chrome if the server goes offline and retried automatically. If the queue reaches 512 MiB, capture pauses. Use **Retry sync** to send pending data and resume after space is available.

Select **Also save event files** in **Session syncing** to write event logs and automatic evidence to the local session folder as well as syncing them. New synced sessions leave it unchecked by default. Existing sessions keep their previous local saving behaviour until you change it. Notes remain available in the extension, and files you explicitly capture or export still download. When sync is paused with local saving off, automatic capture resumes when you restart syncing.

The server listens only on `127.0.0.1` and keeps sessions in `.observatron-server` in your home directory. Finished sessions remain available until you delete them from the dashboard. To change the location or port, use `npm run server -- --data-dir <folder> --port <port>`.

After a session finishes syncing, open it and select **Archive session**. The server writes and verifies a full ZIP before removing the live timeline and evidence from the database and evidence folder. The ZIP contains session metadata, every synced event, and completed evidence uploads. Open **Archives** to download it. An unfinished evidence upload prevents archiving so it can complete first.

From **Archives**, select **Restore session** for a stored archive, or choose a downloaded ZIP and select **Preview import**. Check the session name, dates, and counts before confirming. A restored session opens as a finished snapshot with its evidence. Importing the same snapshot again opens the existing session. Choose **Import a separate copy** if the archive conflicts with an existing session ID.

Each session page shows **Sync health** with the last successful upload, the extension's last check-in, pending events and files, and the number of tabs capturing traffic and console messages. Select **Show capture gaps** to review why capture paused or ended. The dashboard distinguishes an offline extension from a connected session waiting for its first capture. A finished session stays live while the extension reports pending uploads.

Session pages label when a session started and when it finished. Capture gaps show when Chrome lost capture or when the proxy detected an error. Observatron shows a duration when it recorded recovery. Otherwise it shows the next relevant captured request or the time remaining before the session finished, when available.

Use **End Session** in the Observatron panel to end the current session. In the server dashboard, **Stop Session** ends the selected session even if its Chrome profile is offline or has moved on to another session. Pending uploads remain eligible to sync. The read-write MCP tool `end_session` has the same server-side behavior.

Open a session’s **Triage** view to see open bugs and grouped HTTP failures, console errors and warnings, review findings, and monitor findings. Filter the groups by category or text, then expand a group for links to the individual timeline entries.

Save a note such as `* before checkout` to mark a checkpoint. In the synced session, open **Checkpoints**, select the note, and choose **Show activity since this note**. The timeline starts just after the checkpoint and shows activity from its original tab when available. Choose **Show full timeline** to return to the session timeline.

Open **Saved Queries** on a session to name and save filters for reuse. For example, save **Checkout server errors** with a URL containing `/checkout` and HTTP status `5xx`. Choose **Whole session** or **Between checkpoints**, then select **Run query**. A range shows activity strictly between the checkpoints. When both checkpoints belong to the same tab, the query uses that tab. Otherwise it searches across tabs. Saved queries are shared across sessions on the local server.

Use **Search** to find text across captured events, including request URLs, retained HTTP bodies, console messages, and notes. Filter by session or event type and open the matching timeline entry. Use **Compare** to select a baseline and candidate session and see new, recurring, or resolved findings alongside capture counts. Resolved means a finding appeared in the baseline and was absent from the candidate’s capture. Restore a session from its ZIP to search or compare its archived data.

### MCP access

Select **MCP access** in the dashboard to choose **Read-only** or **Read and write** and copy its key. Add the displayed URL to an MCP client that supports Streamable HTTP. The default URL is `http://127.0.0.1:37685/mcp`. Set the `Authorization` header to `Bearer <key>`. The two keys grant different access at the same local endpoint. The extension pairs using its own key.

Clients can list sessions, read charters and timelines, search captured events, inspect an event, list checkpoints, compare sessions, and run existing saved queries across a whole session or between two checkpoints. `get_event` can include captured HTTP text bodies when requested. A completed attachment can be downloaded using the returned URL and the same bearer key. The endpoint gives the client read access to synced and restored session data, so share the key with clients you trust.

Use `get_options` to read the general Options settings from connected Chrome profiles. A read-only key is sufficient. With the write key and browser controls enabled, `update_options` accepts a `targetId` and an `options` object containing the fields to change, such as `{"sidepanelTheme":"dark","onPageLoadAccessibilityReview":true}`. Check `get_browser_command` for completion. Changes appear in the extension's Options and persist across restarts.

Use the write key to create or update a note in a synced session. `create_note` saves directly to the server, even with Chrome closed, and can link completed screenshots, recordings, or saved pages from that session. Enter a `requestId` to safely retry the same creation. `update_note` can change the text, type, or status. The paired extension receives changes over WebSocket and catches up on reconnect. Restored sessions are snapshots and remain read-only.

To let the MCP client trigger browser actions, keep **Enable MCP controls** selected when pairing in **Options → Local Server**. You can change it there at any time. Options shows the paired address and whether the server is reachable. The checkbox starts off for existing pairings until you enable it.

MCP follows the active monitored tab. `list_browser_controls` supplies the target ID and supported actions. The target changes when the page, tab, or session changes. MCP can start a new synced session or change Options before session syncing begins. Open the Observatron side panel for actions that use it, such as recordings and reviews. `run_browser_action` returns a command ID, and `get_browser_command` reports its result.

Supported browser actions include screenshots and saved pages, region and element recordings, page reviews, live monitors, the HUD, observation, and session management. Region capture asks you to drag on the page. Element capture uses your last clicked element or the DevTools selection. Click the Observatron toolbar icon on the target tab to grant Chrome's video capture access. Pass `saveWithNote` when starting a recording to add the file to the browser note draft when it is saved. To create a server note with the recording instead, find the completed attachment in the session timeline and pass its event ID in `attachmentIds`. [Chrome tab capture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)

### AI Prompts

Open **AI Prompts** in the Observatron sidebar or the **Test Observatron** DevTools panel. Expand a prompt to read its Markdown and edit the values for the next copy, or use **Copy prompt** directly from the list. Paste the prompt into an AI client connected to Observatron's read-write MCP. Prompts that drive the test page also use Chrome DevTools MCP.

Copy fills in the current hostname, the full page URL including the query string and fragment, and the active session's saved charter. Edits in any expanded prompt apply to the next prompt you copy that uses those fields. A successful copy clears the overrides it used. **Reset fields** restores the defaults before copying.

The [bundled Markdown prompts](chrome/prompts) cover exploratory testing, focused feature testing, reconnaissance, specification-based testing, pair testing, coaching, and session wrap-up. Several testing prompts adapt the [TrowserKit examples](https://github.com/Trowser/Trowser/tree/main/trowserkit) to record test progress and bug evidence directly in Observatron. **Finish exploratory session** turns the notes and evidence already in a session into a handoff with follow-up actions and suggested charters.

**Adversarial exploratory testing** compares a working workflow with edge cases and saves reproducible bugs with screenshots. It adapts the before-and-after checks and evidence-driven reporting from the [Browserbase UI testing skill](https://github.com/browserbase/skills/blob/main/skills/ui-test/SKILL.md).

**Start a new session** appears first, followed by **Finish exploratory session**. Expand the start prompt to fill in the new session name before copying. The prompt asks the agent to verify both MCP connections, close open notes in the outgoing session, finish its capture, and verify the new synced session.

### Capture traffic with mitmproxy

Install [mitmproxy](https://docs.mitmproxy.org/stable/overview/installation/) on the machine running Observatron Server. If `mitmdump` is outside the server's PATH, start the server with `npm run server -- --mitmdump <path-to-mitmdump>`. For HTTPS capture, set up trust for the mitmproxy certificate in Chrome. [mitmproxy certificates](https://docs.mitmproxy.org/stable/concepts/certificates/)

Chrome grants proxy access when you install or update Observatron. In **Options → Local Server → Traffic source**, turn on **Use mitmproxy for traffic**, choose a mode, and select **Apply traffic settings**. Use a separate Chrome profile for testing if you want to keep everyday tabs and web apps out of the capture. Chrome’s usual loopback bypass keeps the sync dashboard and other localhost connections direct.

- **Import after capture** stages redacted request entries on the server. Staged entries appear in the session when capture stops, including when you pause or finish syncing.
- **Collect traffic live** adds each completed or failed request to the session as it is captured.
- **Also send traffic from Observatron** includes both sources. Use **Source** in the dashboard’s **Traffic** view to review them separately. With this option off, raw Chrome traffic stays out of sync while the extension’s Traffic and Network Errors monitors continue to report findings.

With both sources enabled, select **Match requests across sources** in the session’s **Traffic** view. A unique pair with the same HTTP method and URL within 500 ms appears as one entry with the Observatron tab. Open the entry for links to both original captures. Ambiguous requests remain separate. The matching option applies to the Traffic view.

The proxy runs while the session is syncing. Pausing or finishing sync clears the Chrome setting and stops the proxy. Check the Local Server settings and the session dashboard for startup and capture errors. Proxy requests come from the regular Chrome profile, so they have no tab ID and appear in all-tab traffic and timeline views. The session’s HTTP text body setting and credential redaction apply to both sources.

### Tools to consider for server integration

- **buttonmash** runs seeded UI exploration with Playwright and exposes a JavaScript API. Observatron could import findings with the run seed and action trace so a tester can revisit them from a session. [buttonmash programmatic API](https://github.com/cj-vana/buttonmash#programmatic-api)
- **ClickMonkey** explores browser workflows and records steps that can be replayed. Observatron could attach replay logs and screenshots to session findings. [ClickMonkey README](https://github.com/morkeleb/clickmonkey#readme)
- **assay** runs deterministic QA checks on local web pages and can generate HTML reports with screenshots. Observatron could attach reports to a session for review alongside manual test notes. [assay README](https://github.com/awss1i/assay#readme)

## Observed Domains

**Options → Observation scope** limits page checks, network monitoring, and page tools to listed hostnames by default. Enter one hostname or hostname fragment per line. The match is case-insensitive and applies anywhere in the hostname, so `eviltester.com` matches `testpages.eviltester.com` while `testpages.eviltester.com` does not match `eviltester.com`. Third-party requests made by an allowed tab are still scanned.

**Start Observing** adds the current tab’s full hostname, including any subdomain. An excluded page shows an **Add Domain** button and disables page actions. Running monitors pause while that tab is outside the list and resume when it returns. Clear **Limit observation to listed domains** to allow all HTTP and HTTPS pages.

## On-page HUD

Click **Show HUD** in **Tools** or in the **Tools** section of **Observatron** to display a floating summary in the target tab. The header shows whether Observatron is observing the page. Drag the header to move the HUD, or focus the header and use the arrow keys. Click the header to collapse it. Use **×** on the HUD or **Hide HUD** in the side panel to close it.

Select a scanner or monitor count in the HUD to open its report in the side panel. Select **AutoNotes saved** to open **Saved Notes**. Numbers change colour when their values change. The HUD stays open in the same position when you navigate to another web page in that tab. On an excluded domain it shows **Outside scope** and disables the report links.

## Page Checks

Open the Observatron side panel or the **Test Observatron** panel in Chrome DevTools.

Expand **Monitors** on the **Observatron** page to see the **Axe**, **Comments**, **Links**, **Images**, **Traffic**, **Network**, and **Console** subtabs. On-demand reviews and live monitors are grouped separately. The section starts collapsed. Its heading lists each monitor, its count when it has results, and a spinner while a review runs. The dedicated **Monitors** tab opens directly to the same subtabs and shows their combined total. The counts change colour when new results arrive.

The URL below the tabs shows which page Observatron is targeting. Hover over it to see the full address. The copy button copies the full URL, and **Note for URL** adds it to the note draft. The URL row is hidden in **Options**. The sidebar follows the active browser tab. The DevTools panel stays with the tab it is inspecting.

**Add to Note Draft** on a monitor finding opens the note editor over the report, with the usual screenshot and element screenshot options. **Notes from Monitors** lists the notes saved from findings with their open or closed status. Select a link to open the Notes tab, scroll to the saved note, and expand it.

Under **Add Element Note**, **Active in page** becomes available after you click an element that is still on the target page. **Selected in Dev Tools** is available while DevTools is open for that tab and uses the selection from **DevTools → Elements**. Both actions include the source URL in your draft. The **Element** group in **Tools** also has a **By CSS Selector** option for selectors that match one element in the main document. Warnings appear below the action and clear after 15 seconds or when you click **×**.

Under **Tools → Region**, select **Capture Region**, then drag across the visible page and release. Press **Esc** to cancel. Observatron saves the selected PNG and an event JSON file. Tick **Save with note** before capturing to open the note editor with the region attached.

For a fixed video crop, select **Tools → Video recording → Start Region Recording**, drag the rectangle, and release to start. For an element, use **Record Element → Active in Page** after clicking it, or **Selected in DevTools** after selecting it in **Elements**. The element crop follows the visible element as it moves and saves the recording if the element leaves the viewport or is removed.

A red and green outline marks the recorded area. An on-page **Stop** button appears outside the crop when space permits. In Tools, **Stop and Save** replaces the start controls and shows a spinner while Chrome saves the WebM. If Chrome needs permission to capture the tab, click the Observatron toolbar icon on the target page. For a region you can also right-click the icon and use **Tools → Start Region Recording**. Keep the side panel open while recording. A change to the source page or viewport saves the frames already captured.

Check **Save with note** in **Video recording** before you start. After the WebM downloads, Observatron attaches it to your note draft and fills in the source page URL. Edit the draft and select **Save Note** to keep the recording with the note. The WebM is already downloaded when you remove it from the draft or cancel the note.

In the note editor, select **Attach Region Screenshot** to capture one or more regions. Each preview is captured when you release the pointer and stays with the draft when you scroll or navigate. **Save Note** downloads the PNGs and adds them to the note. Remove individual previews with **Remove**, or use **Cancel** to discard the draft’s captures.

- Select **Links** or **Images** and run the check to see failed URLs and their HTTP results. Use **Add to Note Draft** on any finding you want to record or **Clear Results** to empty the review. Both checks can also run during automated observation when enabled in Options.
- Select **Comments** and click **Scan For HTML Comments** to see the comments on the page. **Add to Note Draft** copies an individual comment to your draft, and **Save to Markdown** exports the full scan. **Clear Results** clears the review.
- Select **Axe** and click **Check Accessibility** to run axe-core on the current page's main document. The heading shows the number of confirmed issues. Expand a finding to see its affected elements. **Needs Review** lists checks axe could not decide, with the rule ID, guidance, and elements to inspect. **Show on Page** scrolls to an element and outlines it for five seconds. **Take Screenshot** crops the element from the scan while it is still on the page, including for a page-load report. Expand an element’s selector to see its captured HTML. Use **Add to Note Draft** for the whole finding or **Add Element to Note Draft** for one element. **Clear Results** clears the review while preserving your draft.
- A draft containing element locators automatically selects **Include element screenshots from note locators**. Saving captures each element on the active page and records the locators in the note JSON even if you uncheck the option. If a capture fails, Observatron saves the note and reports which element it could not capture. To add a locator by hand, put it on its own line, for example `Element locator: {"pageUrl":"https://example.com/form","selectors":["#submit"]}`. For an element inside an open shadow root, list the host selector first and the element selector last.
- Select **Axe → Check Responsive** to run axe-core at 360, 768, and 1280 CSS pixels wide. The check temporarily resizes the current tab's viewport and restores it when the scan finishes. Use the **Viewport** picker to review confirmed issues and manual checks at each width. Expand a finding to see its selector and HTML, or add it to a note draft with the viewport width.

In **Options → Reviews on page load**, enable a review for HTML comments, accessibility, broken links, or broken images to check pages as you browse an observed domain. Each defaults to populating its review section. A spinner appears on the review tab while the check runs, including in AutoNotes mode. Select **AutoNotes** to save findings automatically.

## Performance and Page Quality

- **Performance** shows Core Web Vitals, navigation timing and a resource list sortable by size or duration. Click **Measure Page** or enable **Measure performance on page load** under **Options → Performance and compatibility**. INP becomes available after a measured interaction. Observatron shows when measurement started after the document began loading.
- **Resource size alerts** use the limits you set for images, JSON, JavaScript, CSS, fonts, media and other resources. Limits are in KiB. Leave a limit blank to disable that type of alert. The comparison uses the compressed response body size when Chrome exposes it. Resource sizes Chrome withholds appear as **Unknown**. Add a resource or alert to a note from its row.
- **HTML Validation** runs bundled `html-validate` on the current rendered page. Expand a result to see its rule, line, column and markup snippet, or add it to a note.
- **Compatibility → Run ES Check** reads the main page scripts Chrome makes available at the time of the scan, including available modules loaded as you interact with the page. In **Options → Performance and compatibility**, choose the oldest release you support from the dated browser dropdowns. Select **Skip this browser** to exclude it. Reports show potential issues, the affected versions and how many scripts were checked or skipped. Use the target browser to verify findings.

The default compatibility targets are Chrome 132, Edge 132, Firefox 134, and Safari 18.3 on macOS and iOS. Observatron keeps your saved targets. Click **Use January 2025 defaults** to restore these five targets.

Run `npm run build:page-audits` after updating the bundled page-check libraries or their entry points.

## Traffic Monitor

Traffic Monitor brings the request and response text checks from [CDP Test Support](https://github.com/eviltester/cdptestsupport) into Observatron. Use it to find unexpected destinations for synthetic test data or to catch server messages you did not see in the UI.

Turn on **Traffic monitoring** in **Options → Live monitors** to start the monitor for the panel's target tab using the saved rules. Its button reads **Monitoring On - configure via options**. Switch the option off to stop automatic monitoring and use the manual controls.

**Log as Traffic Report** lists matches in the monitor and is the default. **Log traffic findings as AutoNotes** saves each new match to **Saved Notes**. AutoNotes include the match location and request URL without its query string, following the same format as **Add to Note Draft**.

1. Open the Observatron side panel, or select **Test Observatron** in Chrome DevTools. Both panels show the same report for the monitored tab.
2. Select **Traffic** and add temporary rules under **Session-only rules**, one rule per line. **Use saved rules from Options** is checked by default. Uncheck it to run only the session rules.
3. Click **Start Monitoring**, then exercise the feature. The monitor checks completed HTTP and HTTPS requests from that tab, including requests to other domains. The Traffic tab shows the match count and changes colour as matches arrive.
4. Tick the matches whose rules you want to reuse and click **Save Selected Rules to Options**. Manage these rules under **Options → Live monitors → Saved Traffic Rules**, where you can also add rules directly. Manual runs load saved rules when you click **Start Monitoring**. Automatic runs pick up changes as you save them.
5. Expand **Match details** to see the request URL, including query parameters, and a short excerpt highlighting the first occurrence in the request or response body. **Add to Note Draft** records the resource path and match location. **Clear Matches** empties the list, and **Stop Monitoring** ends the run.

Use the same rule syntax in Traffic Monitor and **Options → Live monitors → Saved Traffic Rules**.

```text
Checkout email = qa+checkout@example.test
Padded value = " padded value   "
Quoted value = ""ok""
Whole word * \btodo\b
```

`=` finds a case-sensitive literal substring. Double quotes around the value preserve every character inside them, including spaces and inner quotes. `Quoted value = ""ok""` matches `"ok"` with the quotes. `*` takes a JavaScript regular expression with whitespace on both sides of the separator. Enter the pattern directly, without slash delimiters. A whole-word regex such as `\btodo\b` matches `todo` as a word.

Matching covers request bodies and text response bodies that Chrome makes available after a request completes. Headers, URL parameters, binary data, and WebSocket messages are outside its scope. Start before exercising the page so the monitor can see the traffic you want to check.

The monitor reports the rule name, request or response, HTTP method, resource URL, and time. Note drafts include the URL through the resource path and the line and column of the first match. Query parameters and body excerpts are available in the report. Saving a rule writes its name and exact search text to this browser profile. Use synthetic values as markers.

## Network Errors

Select **Network** and click **Start Monitoring** to collect HTTP 4xx and 5xx responses and failed network requests independently of any Traffic rules. Expand an error for the request URL, HTTP method, page or frame URL, resource type, error, and time. Use **Add to Note Draft** to keep an error or **Clear Results** to empty the report.

In **Options → Live monitors**, turn on **Network errors** to start it automatically for the panel's target tab. **Log as Network Errors Report** is the default. Select **Log network findings as AutoNotes** to save new findings to **Saved Notes** as they occur.

Set **Slow requests over (ms)** in **Options → Live monitors** to flag completed requests that exceed the limit. The monitor measures from request start until the response finishes and shows the duration and limit on each **Slow** finding. URL ignore rules apply to both errors and slow requests. Leave the limit blank to disable slow request alerts.

### Ignoring request URLs

Use **Ignore URLs** in **Traffic** or **Network** to add patterns for that tab’s manual run. For reusable patterns, set each monitor’s list in **Options → Live monitors → URL Ignore Lists**. Saved patterns apply to manual and automatic monitoring. Changes to a saved list take effect while the monitor runs.

Enter one case-sensitive pattern per line. Patterns are matched against the request URL as shown in the result details, including any query string.

- `https://example.com/health` matches the full URL.
- `"https://example.com/health"` matches exactly, preserving the text inside the quotes.
- `?/health` matches `/health` anywhere in the URL.
- `* ^https://[^/]+/health$` matches URLs using a JavaScript regular expression.

## Console Monitor

Select **Console** and click **Start Monitoring** to collect page console messages and uncaught JavaScript errors as you test. Expand an entry for its full message, location, and stack trace when available. Click **Add to Note Draft** to keep an entry, or **Clear Results** to empty the review. Turn on **Console logging** in **Options → Live monitors** to start it automatically for the panel's target tab.

**Log as Console Report** lists entries in the monitor and is the default. **Log console findings as AutoNotes** saves new console messages and uncaught errors to **Saved Notes**. Changes to the Traffic or Console output setting apply to new findings while the monitor runs.

Traffic, Network Errors, and Console have separate controls and share one debugger connection per tab. Chrome shows its debugging banner while the debugger is attached. Stopping all monitors releases the connection. Each report keeps the latest 100 results for that tab. Capture continues when you switch tabs or close the panel, and closing the monitored tab discards its temporary rules and reports. The monitors' start and stop controls are separate from automated observation.

## Keyboard Shortcuts

To create a note:

- "default": "Ctrl+Shift+L",
- "mac": "Command+Shift+L"


---

## Context Menu

Right-click the Observatron toolbar icon. **Show Side Panel** comes first, followed by a separator and **Tools**. **Start Observing**, **Stop Observing**, and **Options** are also on this menu. Use **Options** to configure event logging, output paths, and timings.

---

## Options Screen

The sidebar's **Options** tab saves settings when you switch to another tab. On the standalone Options page, opened from the extension menu or `chrome://extensions`, click **Save** to apply changes.

Under **Side panel appearance**, choose **System**, **Light**, or **Dark**. Use a text-size preset, enter a custom percentage from 50% to 300%, or select **Follow active tab zoom**. At 100%, the custom setting uses the default side-panel text size.

![Earlier standalone Options layout](release/options-screenshot-1280x800.png)


---

Copyright 2019-2025 Compendium Developments Ltd, Alan Richardson


https://eviltester.com
https://compendiumdev.co.uk


---

## Detailed Description

The Observatron supports Exploratory testing by taking screenshots and creating .mhtml files as you test. It also logs urls and form submissions. All logging is performed in your downloads folder so that you have control over the information. No information is sent to external servers.

Logging and screenshots saved when:

- when a page loads
- when a page updates
- when you double click on the page
- when you resize the page
- when you scroll through the page
- when you submit a form

All of the above can be switched on and off from the options.

All images are stored in your downloads folder so you can easily find them and see them being saved.

You can also save logs of: bugs, todos, questions, or any custom information. To do this:

- From the context menu, choose **Tools → Take Note**, or select **Notes → New Note** in the sidebar.
- Write your note and choose any screenshots to include.
- Click **Save Note** to save the note and its attachments to your downloads.

Notes take the format:

- "? question text to output as the note"
- "! description of the bug to output as the note"
- "- todo text to output"
- `* before checkout` to mark a checkpoint
- "@type text to output as custom type"

Screenshots saved with a note have `_note_<noteid>` at the end of the filename. The note records the paths to its saved screenshots.

e.g. "obs_2019-02-20-11-32-57-314-screenshot-1201x1104_note_1550662375417.jpg"

This extension is open source.

Copyright 2019-2025 Compendium Developments Ltd, Alan Richardson


---

## Actions History

Open **Actions History** to see recent clicks, double-clicks, drags, input changes, scrolls, and resizes across observed tabs. Entries show the time, page URL, and CSS locator when an element is involved. Each action also records the originating tab ID, so separate tabs on the same URL can be distinguished. Actions inside a frame also show its URL. A drag is recorded as a single entry with start and end coordinates and the available source and destination locators. Rapid input, scroll, and resize events are grouped, and input entries identify the field. Use **Older** and **Newer** to browse the timeline.

**Input** marks an edit. **Input changed** marks a browser change event or an edited field losing focus. Under **Options → Actions History**, enable **Include final input values in Actions History and synced sessions** to save the final value with future **Input changed** events and see it in the server timeline. Observatron omits values from password and file inputs and fields it recognizes as credentials. The setting is off by default.

The history runs on observed domains independently of file logging and keeps recent actions in memory across tabs, including after a tab closes. It automatically drops the oldest actions as Chrome session storage fills, leaving 10% of the quota available for monitors and reports. **Options → Actions History** shows current storage use and estimates how many more actions fit, based on the average size of the recorded actions. Leave **Maximum actions across tabs** blank for automatic capacity, set a lower limit, or enter zero to turn off and clear the history. Reloading the extension or restarting Chrome also clears the history.

In the note editor, select **Add recent activity** to save a snapshot of the retained activity across observed tabs. Choose **Number of events** (50 by default) or **Time range** (3 minutes by default). Both values are editable. Select user events, traffic matches, network errors and slow requests, or console and JavaScript messages. The note and report exports include the selected activity in time order.

## Capabilities, ToDos

### Does not:

- capture keypresses
    - it captures 'input' events
    - i.e. changing checkbox, input field, etc.
- log alert creation, display or interaction
- save a full HTTP traffic archive. Traffic Monitor reports matches from the inspected tab, and the separate POST option logs form submissions when enabled.
    - does capture form posts as post events

### Does:

- limit automatic capture to listed domains and scan third-party traffic from those tabs
- capture mutation events
    - e.g. text changing
    - buttons added
- save screenshots of visible screen area
    - on resize
    - on scroll
    - on double click
- save screenshots of selected element
    - use the sidebar view, select element, create a note with 'include element screenshot'
- capture form post events (when configured)
- save manual notes
show notes in side-bar
    - sequential based on time stamp
    - by type and status (open, closed)
        - question
        - bug
        - todo
        - custom
- save notes button
    - requires - tracking internally, not just event logging
- show options in sidebar to make easier to maintain
- add status to special note type (open, closed) (question, bug, etc.)
    - track status, open closed as event log
- session id configurable in options to create configurable subfolder (below date)
- option to - flatten folders into filename e.g. observatron/2025_12_27_sessionid
    - make flatten option the default
- limit the custom note type name length (15 chars)
- @custom[] (would allow opening and closing because it is a custom with a state - state == [])
- check for broken links in parallel to the user testing
- check for broken images in parallel to the user testing
- manual check for links or images is also done in parallel with user testing

### TODO:

- configurable data sizes (mutation text, clicked target text)
- resize log with screensize change, not just screenshot
- separate page load event i.e. track without saving screen details
- mouse events - move
- configurable auto save notes to file every (X minutes, after every note, config)
- possible custom user scripts before/after events - or just use TamperMonkey for that?
- report on the links that were checked during the session - list of URLS and their status - to show coverage
- check for links and images on mutation, not just page load, and scan if available (use manual scan for the moment)
- improve automated execution and condition coverage during build#
- allow saving a filtered list of notes e.g. all open items or any filter to a text, json file or clipboard e.g. easy end of session open tasks and bugs tracking
- when checking a link, if an error occurs, all the user sees is 'error' with no indication of what happened - improve this
- show a message when **Tools → Save Comments** finds no comments

### Build and Deploy

1. Update the version in `chrome/manifest.json` and `package.json`, then land the changes on `master`.
2. In GitHub, choose **Actions → Make Release → Run workflow** on `master`.
3. The workflow runs lint and tests, then publishes `v<version>` with generated release notes and `observatron-v-<version>.zip`.

`npm run build` creates the same ZIP locally under `release/`. Use that ZIP or download the release asset to submit it through the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/developer/dashboard).

## Similar Tools

- **Trowser** is a Windows browser for exploratory testing with built-in checks and script recording and playback. [Trowser repository](https://github.com/Trowser/Trowser)
- **Exploratory Testing Chrome Extension** captures notes, bugs, questions, and ideas with optional screenshots and exports the session as an HTML report. [Exploratory Testing Chrome Extension repository](https://github.com/morvader/ExploratoryTestingChromeExtension)
- **SelectorsHub Exploratory Tester** runs page checks for accessibility, forms, and SEO, highlights findings, and exports reports with screenshots. [SelectorsHub Exploratory Tester](https://www.selectorshub.com/exploratory-tester/)
- **Session Recorder by Proofline** captures browser activity, console and network events, and annotated screenshots for bug reports. [Session Recorder repository](https://github.com/prooflinedev/session-recorder-chrome-extension)
- **Exploratory Test Assistant (ETA)** (unmaintained) is an AutoIt tool for writing exploratory testing notes from templates and saving them to a text file or the clipboard. [Exploratory Test Assistant repository](https://github.com/eviltester/exploratoryTestAssistant)
  
---

# Versions

- 1.0.11
   - Added a separate MCP write key to create or update synced notes directly on the server and mirror them into the extension over WebSocket.
   - Added page-level MCP controls for screenshots, video, page reviews, live monitors, the HUD, observation, and session syncing.
- 1.0.10
   - Added **Also save event files** for synced sessions. New synced sessions use the server for automatic event files and evidence by default. Local copies can be enabled per session.
   - Added a [read-only MCP endpoint](#mcp-access) for sessions, events, checkpoints, searches, comparisons, and saved queries.
- 1.0.9
   - Capture HTTP traffic through mitmproxy with live collection or import after capture. Keep Observatron's traffic monitors running and choose whether to sync its raw traffic as well. Review capture status and errors in Observatron and on the session dashboard.
   - Match duplicate Observatron and mitmproxy requests in the dashboard’s **Traffic** view and filter matched entries by their originating Chrome tab.
   - Record the visible part of an active or DevTools-selected element as WebM. The crop follows the element on screen, and **Save with note** attaches the recording to a draft.
- 1.0.8
   - Added a [local server and dashboard](#local-server-and-dashboard) with a filterable session timeline for browser actions, HTTP traffic, console messages, reviews, notes, and evidence.
   - Added per-session sync with automatic retry when the server reconnects. Text HTTP bodies are captured by default with common credentials redacted. Body capture can be turned off per session.
   - Generate a pairing key in the dashboard and start, pause, or finish syncing from Observatron. **Sync health** shows the last upload, pending events and files, active capture tabs, and recording gaps.
   - **Actions History** records drag and drop as a single event with start and end coordinates and source and destination locators when available.
   - Review notes with screenshots, WebM recordings, and MHTML snapshots. Export selected notes and their evidence as a Markdown or HTML ZIP.
   - Archive a finished session to a verified ZIP that includes its timeline and evidence. Restore it from **Archives** or preview and import a ZIP from disk.
   - Use **Triage** to review open bugs, grouped HTTP failures, console errors and warnings, and review and monitor findings. Open individual occurrences in the timeline.
   - Use **Search** to find captured events across sessions and **Compare** to see new, recurring, and resolved findings between two sessions.
   - Save a **Checkpoint** note with `* before checkout` and open the timeline from that point in the dashboard.
   - Create named **Saved Queries** for text, URL, event type, HTTP status, or minimum transferred bytes. Reuse them across whole sessions or between two checkpoints.
- 1.0.7
   - Added **Actions History** across observed tabs. Clicks, double-clicks, input changes, scrolls, and resizes record the time, tab ID, page URL, and element locator when available. Options shows Chrome session storage usage and estimated capacity. History normally adjusts to available storage, with an optional lower cap.
   - Added **Add recent activity** to the note editor, with editable defaults of **50 events** or **3 minutes**. Select user actions, traffic matches, network errors and slow requests, or console messages. The snapshot follows the note into reports and exports.
   - Added a **Report** tab to preview selected session notes, charter, environment, and screenshots, and export Markdown or HTML. The active session is labelled in the sidebar and report picker. Select a note date in the preview to open that note in **Notes**.
   - Added reviews for Core Web Vitals, navigation timing, and configurable resource size alerts, plus rendered HTML validation and JavaScript compatibility checks for selected browser versions.
   - Added **AutoNotes** and report output choices for automatic Traffic and Console monitoring. Network Errors also flags completed requests above a configurable duration.
   - Made Options sections and subheadings easier to scan, with distinct groups for live monitors, URL ignore lists, and saved traffic rules. Updated headings in Tools, Notes, and performance results.
   - Improved element locators for duplicate IDs and made scroll listeners passive during observation and region capture.
- 1.0.6
   - Restyled the side panel with compact outlined tabs, subtle section dividers, and light and dark themes. Added text-size presets, custom scaling, and a mode that follows the active tab’s zoom.
   - Put the collapsible sections in the **Observatron** tab in **Tools → Monitors → Notes** order. Grouped capture tools by **Page**, **Region**, and **Element**, and grouped settings by task in **Options**.
   - Added **New Note** to open the editor on demand. Saved notes show their date, time, and status in expandable rows. **Note for URL** pre-fills the full active URL, and the URL row stays out of **Options**.
   - Grouped reviews separately from live monitors. Added compact tables for Axe, broken links and images, and network errors, with expandable evidence and **Clear Results** beside report headings.
- 1.0.5
   - Limit observation to configured hostnames and subdomains while keeping third-party requests from those tabs in scope. Traffic and Network Errors have separate saved and session URL ignore lists with exact, partial, and regular expression matches.
   - Added a draggable on-page HUD with observation status, live scanner and monitor counts, and an AutoNotes count. Its position survives navigation, and its counts open the corresponding sidebar views.
   - Edit and save notes directly from monitor findings. The monitor view lists those notes with their open or closed status and links to the Notes Collection.
   - Add a whole Axe finding or a single affected element to a note. Standard locator lines are saved in the note and automatically select element screenshots in the editor.
   - Capture visible regions as PNGs using a high-contrast drag selector. Save a capture with its event JSON or attach it to a note. The note editor supports multiple region screenshots.
   - Record a fixed region as WebM with an on-page outline and stop control. **Save with note** downloads the video and attaches it to the draft.
   - Click the toolbar icon to open the side panel. Tools are grouped into **Screenshots**, **Video recording**, and **Page export**, and **Save Page** explains the MHTML download on hover.
- 1.0.4
   - Added **Start Observing** and **Stop Observing** to the sidebar and toolbar menu. Put **Show Side Panel** first, grouped manual actions under **Tools**, and added the split red-and-green panel icon.
   - Added **Notes**, **Tools**, **Monitors**, and **Options** tabs. Sidebar Options save when you leave the tab. The sidebar opens at the top and shows a shortened page URL with copy and note actions for the full address.
   - Grouped Axe, HTML Comments, Links, Images, Traffic, Network Errors, and Console in the collapsible **Monitors** section and the dedicated **Monitors** tab. Added live counts, colour changes, and progress spinners.
   - Added sidebar traffic monitoring and console capture, with manual or automatic start, reviewable results, and actions to add findings to a draft. Traffic Monitor supports both saved rules and rules for the current session.
   - Added on-demand HTML comment, broken link, and broken image reports. Those checks and Axe can run on page load and show a report or save AutoNotes.
   - Added an independent **Network Errors** monitor with report and AutoNotes modes, and a **Responsive Accessibility** check that runs Axe at three viewport widths.
   - Added note and screenshot actions for the last clicked element or the DevTools selection. Element screenshots also support a CSS selector or the specific element from an Axe finding.
   - Added type changes for open notes. Notes save even when a screenshot fails, with a dismissible warning below the action.
- 1.0.3
   - Added Traffic Monitor to the DevTools panel. Search available HTTP request and response text for named strings, including traffic to third-party destinations. Add observations to your notes and save selected search rules in Options for reuse.
   - Show the rules and affected elements that need manual review in the Axe Accessibility Review.
- 1.0.2
   - Added a collapsible Axe Accessibility Review section for on-demand checks. Highlight affected elements on the page, expand their HTML snippets, add a finding to your note draft, or clear the results.
   - Fixed monitoring so the selected hostname is restored after the extension’s service worker restarts.
- 1.0.1
   - migrated html comment detection from Test Tool Hub
   - added more options to configure event checking
   - removed option setting from popup - need to use the options views now
   - background and manual trigger broken link check - based on link check in test tool hub
   - background and manual trigger broken image check
   - status rendering of background info - monitored domain (in image alt), and link and image checking queue length
- 1.0
  - added tests and build process
  - tidied logging
  - added event listeners only when enabled
- 0.99 bug fixes for enablement and element screenshots
- 0.98 session improvements
  - session id editable and used for folder name
  - flatten folder into single sub folder rather than nested e.g. 2025/12/27/session vs 2025-12-27-session (flat is default)
  - limit custom name length
  - allow custom types to be closed when created with `@name[]`
- 0.97 options and notes (released 20251227)
   - add the options to the notes screen for easier access
     - still available as Manage Extension options
   - improve note-taking
     - added note tracking in memory
     - save to disk as text report
     - save/load to disk from json
     - open/close questions, todos, bugs for local session tracking
     - filter notes in memory e.g. see open todos
- 0.96 more events and sidebar
   - notes:
     - removed notes input box and added page and sidebar and dev tools extension
     - add notes screen shows when adhoc "take note" used from context menu
     - sidebar can be shown from context menu - useful when you want to see which element you are screenshotting
     - devtools tab - useful when you want to do more manual note tracking for general testing
   - enabled domain
     - automated event generation and screenshots is only enabled for the domain that you start the observatron on
     - manual events can be created using notes for any domain without switching on the observatron
  - element screenshots
    - when creating a note, can select an element in the dev tools element view and output a screenshot of 'just the element' with the note.
    - required adding scripting permission
  - more event capture
    - mutation
    - click
    - input
- 0.95 updated to manifest v3 and added much more error handling - 20251222
- 0.92 initial version

