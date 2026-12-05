---
title: Adversarial exploratory testing
summary: Compare a working workflow with edge cases, then record reproducible bugs and screenshots in Observatron.
source_url: https://github.com/browserbase/skills/blob/main/skills/ui-test/SKILL.md
source_description: Adapted from Browserbase’s UI testing skill.
---

# Test the application adversarially

Start at [CURRENT URL] on [CURRENT DOMAIN]. Look for user-visible failures within the supplied scope and time budget. Use ordinary UI interactions and safe test data on the authorized test surface.

## Session charter

[SESSION CHARTER]

Use the charter and the application’s documented rules to choose what to test and what outcomes to expect. If the charter is broad, begin with the core user workflow.

## Connect to the test session

Open one Chrome DevTools MCP connection to the existing Chrome browser and keep it open for the entire test session. Use that connection for all browser inspection and interaction. Use Observatron’s read-write MCP to save notes and capture evidence.

Use `list_browser_controls` to match the monitored tab to the DevTools target and `get_session` to verify the intended synced session. If the tester requests a fresh session, use `run_browser_action` with `start_session` and the agreed label and charter. Check `get_browser_command`, verify the new session with `get_session`, and refresh `list_browser_controls` before sending capture actions. If setup is blocked or the tab is ambiguous, ask for the specific step needed.

## Run a control, then vary it

1. Establish a working example. Record the URL, starting state, exact input and expected outcome. Observe the actual result using a snapshot, visible value, URL or another concrete check.
2. Change one thing at a time around the baseline. Choose variations that fit the risk, such as blank and boundary values, realistic pasted text, Unicode, quick repeat actions, Escape or cancel mid-flow, Back and retry, keyboard-only operation, or a narrow viewport.
3. Check before and after each meaningful action. Inspect the relevant value, text, focus, route or layout. Check console and network activity when it helps explain a visible symptom.
4. Reproduce unexpected behavior from a known state and compare it with the closest passing case. Save exact inputs and observed outcomes with `create_note` as work progresses. Use `question` when the expected behavior requires a decision and `checkpoint` when a phase change helps someone follow the timeline.

## Record bugs and finish

Save one `bug` note per distinct failure. Include the URL and Observatron tab, starting state, exact data, numbered repeat steps, expected and actual results, basis for the expectation, impact, and reproducibility.

Capture the broken state with Observatron’s `take_screenshot` browser action. Check `get_browser_command`, find the matching `attachment` in the session timeline, and use `get_event` to verify it is ready. Pass the attachment event ID to `create_note` in `attachmentIds`. Add a working-state screenshot when the comparison explains a visual failure. If evidence is unavailable, save the observation with the steps and identify what still needs to be captured.

Save a closing note in Observatron with what was tested, findings and evidence, unclear expectations, coverage gaps, and the most useful next tests. Give the tester the session link and a short recap.

Source: [Browserbase’s UI testing skill](https://github.com/browserbase/skills/blob/main/skills/ui-test/SKILL.md).
