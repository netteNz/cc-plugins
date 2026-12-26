# cost-pane

A docked Claude Code pane that updates live with:

- estimated session cost in USD (the same ledger total as `/cost`), with the hourly burn rate and time since you started, cleared or resumed
- input, output, cache-read and cache-write tokens, across the main thread and subagents
- the models that actually answered, compared with the model each subagent was asked to use (✓ / ✗)
- model changes, recent tool calls and cost per recent turn

The pane opens when a session starts. Run `/cost-pane` to reopen it, or `/cost-pane full` for the whole window (Escape leaves). In a narrow terminal it may wait until there is room to dock.

## Install

```text
/plugin install cost-pane --marketplace netteNz/cc-plugins
```

## Settings

In `/config`:

| Setting | Values | Default |
| --- | --- | --- |
| Placement | `side`: docked pane. `band`: one line above the prompt. `off`: only when you run `/cost-pane` | `side` |
| Text contrast | `soft`: greys only. `normal`: colored accents. `high`: full-strength text. All three follow your theme | `high` |
| Pane background | `clear`: no fill. `default`: Claude Code's own pane color. `solid`: a painted block. The pane only, never the band | `clear` |
| Side pane width | The docked side pane only, never the band. Columns, 24 to 200; a number outside that is brought into range. A width you dragged by hand wins | Claude Code decides |

Write the width in `settings.json` as a number: `40`, not `"40"`. Claude Code refuses text there, and then none of the plugin loads.

Claude Code chooses which side the pane docks on. A terminal pane cannot be partly transparent: with `clear`, the terminal's own background shows, so lower your terminal's opacity for a see-through pane. Neither background nor width changes the band.

## Notes

- Developed and tested on Claude Code 2.1.358. It is a hooks module (`hooks/register.tsx`), so Claude Code must be recent enough to support those.
- It has no dependencies. It makes no network calls and writes no files of its own. Costs, token counts, and model and agent names are kept with the conversation in its transcript, so resuming a session brings them back.
- Subagent cost is included in the session total and in the main turn it ran under or after, but is not itemized, so agent rows under "Recent turns" show `(agent)` instead of a price.
- An agent still running across `/clear` or `/resume` stays listed, and only what it uses afterward counts in the new conversation.
