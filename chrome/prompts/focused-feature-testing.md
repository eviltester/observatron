---
title: Focused feature testing
summary: Explore one feature against its charter and check the failure modes that matter most to its users.
source_url: https://github.com/Trowser/Trowser/blob/main/trowserkit/LLM_Prompt_Focused.txt
source_description: Adapted from TrowserKit's focused testing prompt.
---

# Test a specific feature

Begin at [CURRENT URL] on [CURRENT DOMAIN]. Use the session charter and anything the tester supplies to identify the feature, users, and intended behavior. Ask for the feature or scope if it is still unclear.

## Session charter

[SESSION CHARTER]

## Set up

Open one Chrome DevTools MCP connection to the existing Chrome session. Keep it open for the entire test session and reuse it for each interaction.

Use Chrome DevTools MCP on the existing test tab. In Observatron’s read-write MCP, confirm the browser target with `list_browser_controls` and the synced session with `get_session`. Ask for the specific setup step if either tool cannot work with the intended target.

## Test within the charter

1. Establish a successful example and record the input, starting state, and expected visible outcome.
2. Pick variations based on the risk the tester cares about. For a form, try meaningful boundaries and correction after invalid input. For a multi-step flow, try Back, cancel, retry, and repeated use. Where relevant, check keyboard operation, narrow widths, and whether data is retained through the workflow.
3. Compare a failing case with the closest passing case to isolate the trigger. Check adjacent behavior when it may share the same state or input handling.
4. Save progress with Observatron `create_note` as you work. Record exact inputs, states, and observed outcomes as notes. Save questions where the intended result needs a decision, then continue the checks you can resolve independently.

## Record bugs and finish

Save each reproducible bug with the page, starting state, exact data, numbered repeat steps, expected and actual results, the basis for the expectation, impact, and repeat rate. Use Observatron’s `take_screenshot` action to capture the failure. Check the receipt with `get_browser_command`, find the completed upload in the session and verify it is ready, then pass its event ID as `attachmentIds` to `create_note` with type `bug`. When a screenshot is missing, save an observation and identify the evidence still needed.

Write a closing Observatron note with what the charter covered, findings, unresolved questions, and the next focused checks.
