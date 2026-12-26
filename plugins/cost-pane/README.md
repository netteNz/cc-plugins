# cost-pane

A docked Claude Code pane that updates live with:

- estimated session cost in USD (the same ledger total as `/cost`), with the hourly burn rate and time since you started or resumed
- input, output, cache-read and cache-write tokens, across the main thread and subagents
- the models that actually answered, compared with the model each subagent was asked to use (✓ / ✗)
- model changes, recent tool calls and cost per recent turn

The pane opens when a session starts. Run `/cost-pane` to reopen it. In a narrow terminal it may wait until there is room to dock.

## Install

```text
/plugin install cost-pane --marketplace netteNz/cc-plugins
```

## Notes

- Developed and tested on Claude Code 2.1.358. It is a hooks module (`hooks/register.tsx`), so Claude Code must be recent enough to support those.
- It has no dependencies or settings. It makes no network calls and writes no files of its own. Costs, token counts, and model and agent names are kept with the conversation in its transcript, so resuming a session brings them back.
- Subagent cost is included in the session total and in the main turn it ran under or after, but is not itemized, so agent rows under "Recent turns" show `(agent)` instead of a price.
