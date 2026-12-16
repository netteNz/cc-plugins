# cost-pane

A docked Claude Code pane that updates live with:

- session cost in USD (the same ledger total as `/cost`), hourly burn rate and elapsed time
- input, output, cache-read and cache-write tokens, across the main thread and subagents
- the models that actually answered, compared with the model each subagent was asked to use (✓ / ✗)
- model changes, recent tool calls and cost per recent turn

The pane opens when a session starts. Run `/cost-pane` to reopen it. In a narrow terminal it may wait until there is room to dock.

## Install

```text
/plugin install cost-pane --marketplace netteNz/cc-plugins
```

## Notes

- Developed and tested on Claude Code 2.1.348. It is a hooks module (`hooks/register.tsx`), so Claude Code must be recent enough to support those.
- It has no dependencies or settings. It makes no network calls and writes no files; its counts live in session state.
- Subagent cost is included in the session total but is not itemized, so agent rows under "Recent turns" show `(agent)` instead of a price.
