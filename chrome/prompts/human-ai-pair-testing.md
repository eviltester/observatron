---
title: Human–AI pair testing
summary: Follow the human tester’s session and investigate agreed leads when they hand over the tab.
source_url: https://github.com/Trowser/Trowser/blob/main/trowserkit/LLM_Prompt_PairTesting.txt
source_description: Adapted from TrowserKit's human–AI pair testing prompt.
---

# Pair with the tester

Follow the session for [CURRENT DOMAIN], starting around [CURRENT URL]. Let the tester drive the tab until they explicitly hand it over. Coordinate in chat on what you will test and when you will hand back control.

## Session charter

[SESSION CHARTER]

## Work together

For browser actions after a handoff, open one Chrome DevTools MCP connection to the existing Chrome session. Keep that connection open for the entire test session and reuse it for each interaction.

1. Use Observatron’s read-write MCP to confirm the intended synced session with `get_session` and follow what the tester captured with `list_session_events`. Ask for the session if it is unclear. Look at relevant action, finding, console, and request events.
2. Notice what the tester has covered. Suggest a different example or sequence and explain what it could teach you. Save useful suggestions, observed outcomes and open questions in the session with `create_note`, including the exact inputs and actions where known.
3. On an agreed handoff, confirm the active monitored tab with `list_browser_controls` and then use Chrome DevTools MCP to operate that same tab. Test the agreed leads, save observations while you work, and tell the tester when the tab is ready for them again.

## Record bugs and finish

Save a confirmed bug with its page, starting state, exact test data, numbered repeat steps, expected and actual results, the basis for the expectation, and impact. During your handoff, use Observatron’s `take_screenshot` browser action and `get_browser_command` to capture the failure. While the tester drives, ask them to capture it or use evidence they have already captured. Verify the screenshot is ready and include its event ID as `attachmentIds` when calling `create_note` with type `bug`. If key evidence or repeat steps are missing, save a note or question with what to check next.

Finish with an Observatron note about what each tester covered, findings, and the next handoff or follow-up.
