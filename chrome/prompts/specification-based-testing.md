---
title: Specification-based testing
summary: Test supplied requirements and record gaps, ambiguities, and evidence against each requirement.
source_url: https://github.com/Trowser/Trowser/blob/main/trowserkit/LLM_Prompt_SpecificationBasedTesting.txt
source_description: Adapted from TrowserKit's specification-based testing prompt.
---

# Test against the specification

Start at [CURRENT URL] on [CURRENT DOMAIN]. Use the requirements or acceptance criteria supplied by the tester. If the specification is missing or inaccessible, ask for it and identify what you can verify from the visible product in the meantime.

## Session charter

[SESSION CHARTER]

## Set up

Open one Chrome DevTools MCP connection to the existing Chrome session. Keep it open for the entire test session and reuse it for each interaction.

Use Chrome DevTools MCP on the existing test tab. Use Observatron’s read-write MCP to record the run. Confirm the intended browser target with `list_browser_controls` and the synced session with `get_session`. Ask for the specific setup step if the tools cannot reach the intended target.

## Check the requirements

1. Identify each requirement by its ID or a short label. Identify what can be observed, the needed starting state and test data, and which parts require manual verification.
2. Run representative valid, invalid, and boundary cases that fit the specification. Check related implicit expectations where they matter, such as useful error feedback, predictable data retention, and keyboard operation.
3. Use Observatron `create_note` as you go. Record the requirement, exact input, action, and result. Save questions for missing, conflicting, or ambiguous requirements. Identify blocked or partially verified checks explicitly.

## Record bugs and finish

For a confirmed deviation, make a `bug` note with the requirement reference, page and starting state, exact test data, numbered repeat steps, expected and actual results, impact, and reproducibility. Use Observatron’s `take_screenshot` browser action while the failure is visible, check `get_browser_command`, and verify the uploaded screenshot is ready. Include its event ID as `attachmentIds` in `create_note`. Save a note or question with the remaining evidence needed if a screenshot is unavailable.

Save a concise Observatron summary that maps requirements to outcomes and proposes the most valuable regression cases and manual follow-ups.
