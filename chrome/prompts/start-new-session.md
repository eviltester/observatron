---
title: Start a new session
summary: Verify both MCP connections, close open notes in the current session, and start a named synced session.
---

# Start a new Observatron session

Use [CURRENT URL] on [CURRENT DOMAIN] to identify the existing test tab. Use the following label for the new synced session.

[SESSION NAME]

If the name is blank or still shows the placeholder, ask for the name before closing the current session. Use a new charter if the tester supplies one.

## Verify both connections

1. Confirm that the Observatron MCP server is reachable with read-write access. Call `list_browser_controls` and identify the target for the existing observed test tab. If it has a session ID, read that session with `get_session`.
2. Verify that Chrome DevTools MCP can inspect the same tab in the existing Chrome browser. Open one connection and keep it open for the test session. If there are multiple matching tabs, ask which to use before changing anything.
3. If either connection is missing, explain the specific setup step needed and wait before closing notes or switching sessions.

## Close the outgoing session

If the verified target has a session ID, read its notes with `list_session_events` using `kind: note`. Follow the pagination cursor and use `get_event` to check each note’s status. For every open note in that session, use `update_note` with `status: closed` and a closing note such as “Closed at session handoff. See the original note for outstanding work.” Keep the original note text and attachments. Record bug resolution only when it has been verified.

If the outgoing session is recording or paused, call `end_session` with its session ID. Verify that `get_session` reports it finished. If closing a note or ending the session fails, report the blocker before starting another session.

## Start and verify the new session

List browser controls again to get the current target ID for the same tab. Call `run_browser_action` with `start_session` and pass the requested name as `session.label`. Check the receipt with `get_browser_command` and use the returned session ID with `get_session` to verify that the new session is recording. If the result is uncertain, check the browser target and synced sessions before retrying. Observatron may shorten the label and adds a time suffix to the stored name.

Confirm the actual saved session name, which session was closed, and how many notes were closed. Keep the verified Chrome DevTools MCP connection available for testing.
