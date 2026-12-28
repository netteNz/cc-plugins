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

## The routing note

With routing rules filled in under `/config`, an agent row that breaks one says what it should have been:

```text
done Explore · should be sonnet · asked opus ✓
```

A rule is `parent=subagent`, both a model family: `opus`, `sonnet`, `haiku` or `fable`. Separate rules with commas, and alternatives with `|`: `opus=sonnet, fable=opus|sonnet`. A family with no rule is not checked. An entry that cannot be read is left out and listed in the pane; the others still apply.

- The parent is the agent's direct parent, so a nested agent is judged by the agent that spawned it, not by the main session.
- What is judged is the model the Agent call asked for, or, where that names no family, what the spawn said it would run on. What answered is the business of `✓` and `✗`.
- Forks are skipped: they always inherit. A resumed agent keeps the parent it was first spawned by.
- It only reports. No model is changed and no spawn is denied, and you may well have named the model yourself.

## The routing tally

Turn on **Tally subagent routing** in `/config` to count how often the main conversation's subagent picks match the rules, and to see whether that changes as its context grows:

```text
Routing matched
  this session   5 of 6
  all sessions   41 of 48 (85%)
  by context     <50k 20/21 · 50-100k 12/14 · 100-200k 6/8 · 200k+ 3/5
```

It needs the routing check on and at least one rule that can be read.

- A spawn is counted once, when it starts, and judged the same way as the routing note. The context is the input the response that made the pick was answered over; `unknown` is a spawn for which Claude Code gave no figure.
- Not counted, neither as matched nor as missed: nested agents, forks, resumed agents, workflow agents, agents another plugin starts, denied spawns, a parent with no rule, and a pick that names no model family.
- A model you named yourself counts like any other: "matched" says nothing about who chose.
- It shows a pattern, not a cause: long conversations may also hold different work.
- "this session" is kept with the conversation and starts over on `/clear`. "all sessions" is kept apart for each set of rules, however they are spelled or ordered.

## Settings

In `/config`:

| Setting | Values | Default |
| --- | --- | --- |
| Placement | `side`: docked pane. `band`: one line above the prompt. `off`: only when you run `/cost-pane` | `side` |
| Text contrast | `soft`: greys only. `normal`: colored accents. `high`: full-strength text. All three follow your theme | `high` |
| Pane background | `clear`: no fill. `default`: Claude Code's own pane color. `solid`: a painted block. The pane only, never the band | `clear` |
| Side pane width | The docked side pane only, never the band. Columns, 24 to 200; a number outside that is brought into range. A width you dragged by hand wins | Claude Code decides |
| Check subagent routing | Notes an agent row that breaks a routing rule. Off keeps your rules | on |
| Routing rules | Such as `opus=sonnet, fable=opus\|sonnet`. See [The routing note](#the-routing-note) | empty |
| Tally subagent routing | Counts matches with the rules, by context size. See [The routing tally](#the-routing-tally) | off |

Write the width in `settings.json` as a number: `40`, not `"40"`. Claude Code refuses text there, and then none of the plugin loads.

Claude Code chooses which side the pane docks on. A terminal pane cannot be partly transparent: with `clear`, the terminal's own background shows, so lower your terminal's opacity for a see-through pane. Neither background nor width changes the band.

## Notes

- Developed and tested on Claude Code 2.1.358. It is a hooks module (`hooks/register.tsx`), so Claude Code must be recent enough to support those.
- It has no dependencies. It makes no network calls. Costs, token counts, and model and agent names are kept with the conversation in its transcript, so resuming a session brings them back. It writes no files of its own unless the routing tally is on: then the counts, and the rules they belong to, are saved in the plugin's own store in the Claude Code configuration folder. Nothing else is saved there.
- A turn that reports no usage says why instead of naming a model: `interrupted`, `error` or `refused`. If Claude Code was killed mid-turn, the cost still waiting for a row gets its own `interrupted` row when you resume.
- Subagent cost is included in the session total and in the main turn it ran under or after, but is not itemized, so agent rows under "Recent turns" show `(agent)` instead of a price.
- An agent still running across `/clear` or `/resume` stays listed, and only what it uses afterward counts in the new conversation.
