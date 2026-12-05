---
title: Finish exploratory session
summary: Summarize a completed test run and save prioritized follow-up actions and charters in Observatron.
---

# Finish the exploratory session

Use [CURRENT URL] on [CURRENT DOMAIN] as context. Review the existing Observatron session and leave a handoff that a tester can use to continue the work.

## Session charter

[SESSION CHARTER]

## Review the evidence

1. Use Observatron’s read-write MCP. Identify the intended synced session using the tester’s session reference or `list_browser_controls` and `list_sessions`. Confirm it with `get_session`. Ask which session to use if more than one fits.
2. Read the relevant notes, bugs, questions, and checkpoints with `list_session_events` and `get_event`. Look at the exact inputs, recorded outcomes, and related console or network events where they explain a finding. Check that any referenced attachments are ready.
3. Distinguish confirmed findings, one-off observations, and still-open questions. Explain the expectation or comparison that supports each important finding. Record coverage gaps and capture gaps that affect what you can conclude.

## Save the handoff

Use `create_note` with type `note` in the session. If a handoff already exists for this run, use `update_note` to extend it. Include:

- **Testing covered** — the charter, environment, important workflows and inputs tried, and representative results.
- **Findings and evidence** — user impact, links to existing bug and question notes, and the evidence still needed. Refer to screenshots already on the bug notes. If a completed attachment belongs on a new handoff note, pass its event ID in `attachmentIds`.
- **Follow-on actions** — the most useful decisions, reproductions, or regression checks in priority order. Include the exact known failing inputs and the expected outcome where available.
- **Ideas for the next session** — two or three focused charters based on today’s evidence. State the feature or risk, what to vary, and what to observe. Recommend which charter to run first and explain why.

Read the saved note back and give the tester a short recap with the session or note link. Treat finishing as writing the handoff. Change session syncing or start a new session only if the tester asks for that separately.
