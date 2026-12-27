# cost-pane

A docked Claude Code pane that updates live with:

- estimated session cost in USD (the same ledger total as `/cost`), with the hourly burn rate and time since you started, cleared or resumed
- input, output, cache-read and cache-write tokens, across the main thread and subagents
- the models that actually answered, compared with the model each subagent was asked to use (✓ / ✗)
- model changes, recent tool calls and cost per recent turn

![cost-pane in a terminal (left) and in the desktop app (right), listing session cost, tokens, models, subagents, tool calls and recent turns](assets/cost-pane.png)

*Left: terminal. Right: desktop app.*

The pane opens when a session starts. Run `/cost-pane` to reopen it, or `/cost-pane full` for the whole window (Escape leaves). In a narrow terminal it may wait until there is room to dock.

## Install

```text
/plugin install cost-pane --marketplace netteNz/cc-plugins
```

## Updating

```text
claude plugin update cost-pane@nettenz-plugins
```

Then run `/reload-plugins` in an open session, or restart it. To have updates fetched for you, open `/plugin`, go to Marketplaces, and turn on auto-update for `nettenz-plugins`: it is off by default for marketplaces like this one.

## The model marks

An agent row shows `asked <model>` when the Agent call named one:

- `✓`: what answered is what was asked for, or, for a name that says no model family, what the spawn said it would run on.
- `✗`: it is certainly not: another family (say an organization forcing one model on every agent), or another version of a model asked for by its full id.
- no mark: nothing was asked for (or `inherit`), or nothing can tell.

Provider prefixes such as `us.anthropic.` are left off names, and only the last part of an ARN is shown, so no account id appears. The pane lists six models and eight agents, and counts the rest.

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
- A turn that reports no usage says why instead of naming a model: `interrupted`, `error` or `refused`. If Claude Code was killed mid-turn, the cost still waiting for a row gets its own `interrupted` row when you resume.
- Subagent cost is included in the session total and in the main turn it ran under or after, but is not itemized, so agent rows under "Recent turns" show `(agent)` instead of a price.
- An agent still running across `/clear` or `/resume` stays listed, and only what it uses afterward counts in the new conversation.
