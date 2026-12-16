# cc-plugins

A marketplace of Claude Code plugins.

| Plugin | What it does |
| --- | --- |
| [cost-pane](plugins/cost-pane) | Docked pane showing live session cost, tokens, answering models, subagents and tool calls |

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
