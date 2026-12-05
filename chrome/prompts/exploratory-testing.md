---
title: Exploratory testing
summary: Test core workflows, vary the inputs and sequences, and follow clues to reproducible bugs.
source_url: https://github.com/Trowser/Trowser/blob/main/trowserkit/LLM_Prompt_ExploratoryTesting.txt
source_description: Adapted from TrowserKit's exploratory testing prompt.
---

# Explore the application

Start at [CURRENT URL] on [CURRENT DOMAIN]. Use the tester’s scope and time budget if supplied. Begin with the core user workflows if the session has no charter.

## Session charter

[SESSION CHARTER]

## Set up

Open one Chrome DevTools MCP connection to the existing Chrome session. Keep it open for the entire test session and reuse it for each interaction.

Use Chrome DevTools MCP to inspect and operate the existing test tab. Use Observatron’s read-write MCP for notes and evidence. Confirm the tab and the intended synced session with `list_browser_controls` and `get_session` before testing. If setup is incomplete, ask for the specific step needed.

## Explore

1. Run a representative successful workflow. Establish what success looks like from product help, requirements, or comparable behavior.
2. Try different data and sequences. Consider empty, typical and boundary values, realistic pasted text, repeat actions, cancel and retry, keyboard navigation, and a narrow viewport. Choose variations that could reveal a different kind of failure.
3. Watch the visible result, URL, focus, console, and network around significant actions. Follow clues, repeat unexpected behavior from a known state, and change one thing at a time to see where it starts or stops happening.
4. As you go, call `create_note` in the session with type `note` for useful inputs, observations, and outcomes. Use `question` when expected behavior or the next check needs clarification. Link the page and tab when available.

## Record bugs and finish

For each confirmed bug, save a `bug` note with the URL, starting state, exact test data, numbered steps to repeat, expected and actual results, why you expected that result, user impact, and reproducibility. Capture a screenshot of the failure using Observatron’s `take_screenshot` browser action. Check `get_browser_command` for completion and use the uploaded screenshot’s event ID in `create_note` as `attachmentIds` after verifying that it is ready. If you cannot obtain evidence, save a note or question with the steps and the evidence still needed.

Save a final Observatron note with what you covered, useful comparisons, findings, gaps, and the best next tests. Give the tester a short chat recap and the session reference.
