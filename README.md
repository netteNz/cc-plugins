# cc-plugins

A marketplace of Claude Code plugins.

| Plugin | What it does |
| --- | --- |
| [cost-pane](plugins/cost-pane) | Docked pane showing live session cost, tokens, answering models, subagents and tool calls |

![cost-pane in a terminal (left) and in the desktop app (right), listing session cost, tokens, models, subagents, tool calls and recent turns](plugins/cost-pane/assets/cost-pane.png)

## Install

At the prompt of a terminal session:

```text
/plugin install cost-pane --marketplace netteNz/cc-plugins
```

Answer `y` to add the marketplace, then choose a scope. From a shell:

```sh
claude plugin install cost-pane --marketplace netteNz/cc-plugins
```

In the desktop app: **+** next to the prompt box → **Plugins** → **Add marketplace** with `netteNz/cc-plugins` → **Add plugin**.

## Update

Auto-update is off by default for marketplaces like this one. To turn it on, open `/plugin`, go to **Marketplaces**, select `nettenz-plugins` and enable auto-update.

To update by hand, from a shell:

```sh
claude plugin update cost-pane@nettenz-plugins
```

Then run `/reload-plugins` in an open session, or restart it.

## Develop

```sh
claude plugin validate .
claude plugin validate plugins/cost-pane
claude plugin test plugins/cost-pane
claude --plugin-dir plugins/cost-pane   # run from source
```

To add a plugin, create `plugins/<name>/` and list it in `.claude-plugin/marketplace.json`.

## License

[MIT](LICENSE)
