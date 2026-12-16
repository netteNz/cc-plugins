import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { ActivityState, CostState, ModelStat } from '../types'

const PANE = 'cost-pane'
const TITLE = 'Session cost'
const empty: CostState = {
  usd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  turns: [],
  startedAt: 0,
}
const cost = atom({ plugin: 'cost-pane', key: 'cost' } as const, empty, { shape: 'cost-1' })

const idle: ActivityState = { loops: {}, models: {}, changes: [], calls: [], callCount: 0 }
const activity = atom({ plugin: 'cost-pane', key: 'activity' } as const, idle, { shape: 'activity-1' })

const MAIN = 'main'
const short = (m: string) => m.replace(/^claude-/, '')
const bump = (models: Record<string, ModelStat>, model: string, by: Partial<ModelStat>) => {
  const m = models[model] ?? { requests: 0, tools: 0, tokens: 0 }
  return {
    ...models,
    [model]: {
      requests: m.requests + (by.requests ?? 0),
      tools: m.tools + (by.tools ?? 0),
      tokens: m.tokens + (by.tokens ?? 0),
    },
  }
}
// Whether the model that answered is the one the Agent call asked for;
// undefined when the call named none.
const isAsAsked = (asked: string | undefined, ran: string) =>
  asked && asked !== 'inherit' ? ran.includes(asked.replace(/\[.*$/, '')) : undefined

const usd = (n: number) => (n >= 100 ? `$${n.toFixed(2)}` : n >= 1 ? `$${n.toFixed(3)}` : `$${n.toFixed(4)}`)
const num = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'cost-pane', description: 'Show the session cost pane' })
    const u = await $.session.usage()
    await update($, cost, s => ({ ...s, usd: u.cost?.usd ?? s.usd, startedAt: u.startedAt }))
    void $.ui.open({ id: PANE, title: TITLE })
    return next(e)
  })

  on('command.run', { command: 'cost-pane' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Session cost pane opened.' }
  })

  // Engine-pushed ledger total: same figure as /cost.
  on('session.measure', async ($, e, next) => {
    if (e.cost) {
      const total = e.cost.usd
      await update($, cost, s => {
        const delta = total - s.usd
        // A main turn gets its row only when it ends: hold its growth until then.
        if (s.isRunning) return { ...s, usd: total, pending: (s.pending ?? 0) + Math.max(0, delta) }
        const turns = s.turns.slice()
        const last = turns[turns.length - 1]
        // Between turns, late growth belongs to the turn that just ended.
        if (last && delta > 0) turns[turns.length - 1] = { ...last, usd: last.usd + delta }
        return { ...s, usd: total, turns }
      })
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) await update($, cost, s => ({ ...s, isRunning: true }))
    else {
      const startedAt = await $.clock.now()
      await update($, activity, s => ({
        ...s,
        loops: { ...s.loops, [id]: { ...(s.loops[id] ?? { type: 'agent' }), status: 'runs' as const, startedAt } },
      }))
    }
    return next(e)
  })

  // Every model request, main's and subagents'. `r.usage.model` is what answered.
  on('turn.step', async function* ($, e, next) {
    // A tool can start mid-stream, before the answer names its model: these ids
    // settle which model made which call. Chunks pass through untouched.
    const made = new Set<string>()
    const stream = next(e)
    for await (const chunk of stream) {
      if (chunk.kind === 'tool') made.add(chunk.id)
      yield chunk
    }
    const r = await stream.result
    const u = r.usage
    if (u) {
      const key = e.agentId ?? MAIN
      const t = u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
      await update($, activity, s => {
        const loop = s.loops[key] ?? { type: e.agentId ? 'agent' : MAIN }
        return {
          ...s,
          loops: { ...s.loops, [key]: { ...loop, model: u.model, tokens: (loop.tokens ?? 0) + t, tools: (loop.tools ?? 0) + made.size } },
          models: bump(s.models, u.model, { requests: 1, tokens: t, tools: made.size }),
          calls: s.calls.map(c => (made.has(c.id) ? { ...c, model: u.model } : c)),
          changes:
            loop.model === u.model
              ? s.changes
              : [...s.changes, { loop: key, from: loop.model, to: u.model }].slice(-30),
        }
      })
    }
    return r
  })

  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const id = r.agentId
    if (id !== undefined)
      await update($, activity, s => ({
        ...s,
        // Keep a model already seen: the first request may beat this write.
        loops: { ...s.loops, [id]: { ...s.loops[id], type: e.subagentType, asked: e.model, task: e.description } },
      }))
    return r
  })

  on('tool.call', async ($, e, next) => {
    const id = e.tool_use_id
    await update($, activity, s => {
      const loop = s.loops[e.agentId ?? MAIN]
      const model = loop?.model
      return {
        ...s,
        callCount: s.callCount + 1,
        calls: [
          ...s.calls,
          { id, tool: e.tool, loop: e.agentId ?? MAIN, model: model ?? '?', status: 'runs' as const },
        ].slice(-30),
      }
    })
    const settle = (status: 'done' | 'fail') =>
      update($, activity, s => ({ ...s, calls: s.calls.map(c => (c.id === id ? { ...c, status } : c)) }))
    try {
      const r = await next(e)
      await settle(r.deny !== undefined || r.isError ? 'fail' : 'done')
      return r
    } catch (err) {
      await settle('fail')
      throw err
    }
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const u = e.usage
    const isMain = e.agentId === undefined
    const id = e.agentId
    if (id !== undefined)
      await update($, activity, s => {
        const loop = s.loops[id]
        if (!loop) return s
        const status = e.reason === 'answer' ? ('done' as const) : ('fail' as const)
        return { ...s, loops: { ...s.loops, [id]: { ...loop, status, ms: e.durationMs } } }
      })
    const agent = e.agentId === undefined ? undefined : ((await read($, activity)).loops[e.agentId]?.type ?? 'agent')
    const t = u ? u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0
    await update($, cost, s => ({
      ...s,
      ...(isMain ? { isRunning: false, pending: 0 } : {}),
      tokens: u
        ? {
            input: s.tokens.input + u.input_tokens,
            output: s.tokens.output + u.output_tokens,
            cacheRead: s.tokens.cacheRead + u.cache_read_input_tokens,
            cacheWrite: s.tokens.cacheWrite + u.cache_creation_input_tokens,
          }
        : s.tokens,
      // An interrupted turn reports no usage, yet may have cost something.
      turns:
        u || (isMain && s.pending)
          ? [...s.turns, { usd: isMain ? (s.pending ?? 0) : 0, model: u?.model ?? 'interrupted', tokens: t, agent }].slice(-50)
          : s.turns,
    }))
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const s = await read($, cost)
    const k = s.tokens
    const total = k.input + k.output + k.cacheRead + k.cacheWrite
    const mins = s.startedAt ? Math.max(1, ((await $.clock.now()) - s.startedAt) / 60000) : 0
    const a = await read($, activity)
    // First-seen order, so rows hold still while counts move.
    const models = Object.entries(a.models).slice(0, 4)
    // Agents stay listed after they report back: running first, then newest.
    const agents = Object.entries(a.loops).filter(([id]) => id !== MAIN).map(([, l]) => l).reverse()
    const shown = [...agents.filter(l => l.status === 'runs'), ...agents.filter(l => l.status !== 'runs')].slice(0, 8)
    const shownModels = new Set(models.map(([m]) => m))
    const loose = shown.filter(l => !l.model || !shownModels.has(l.model))
    // A subagent's first model is on its own row: only real switches here.
    const changes = a.changes.filter(c => c.from).slice(-4).reverse()
    const calls = a.calls.slice(-5).reverse()
    // 13 fixed lines, then each new section's heading, rows (one if empty) and gap.
    const used = 13 + 6 + Math.max(1, models.length) + 2 * shown.length + Math.max(1, changes.length) + Math.max(1, calls.length)
    const room = Math.max(3, (e.viewport?.rows ?? 24) - used)
    const width = Math.max(10, e.props.bodyColumns)
    const agentRow = (l: (typeof shown)[number]) => {
      const ok = l.model ? isAsAsked(l.asked, l.model) : undefined
      const status = l.status ?? 'done'
      const asked = l.asked ? ` · asked ${short(l.asked)}${ok === undefined ? '' : ok ? ' ✓' : ' ✗'}` : ''
      const secs = status !== 'runs' && l.ms !== undefined ? ` · ${Math.round(l.ms / 1000)}s` : ''
      const color = ok === false || status === 'fail' ? 'red' : status === 'runs' ? 'yellow' : 'green'
      return (
        <Box flexDirection="column">
          <Text color={color}>{fit(`  ${status} ${l.type}${asked}${l.model ? '' : ' · no answer yet'}`)}</Text>
          <Text dimColor>{fit(`       ${l.tokens === undefined ? (status === 'runs' ? 'starting' : 'not recorded') : `${l.tools ?? 0} tools · ${num(l.tokens)} tok`}${secs}${l.task ? ` · ${l.task}` : ''}`)}</Text>
        </Box>
      )
    }
    const fit = (t: string) => (t.length > width ? `${t.slice(0, width - 1)}…` : t)
    const recent = s.turns.slice(-room).reverse()

    return (
      <Box flexDirection="column">
        <Text dimColor>Burnt this session</Text>
        <Text bold color="yellow">{usd(s.usd)}</Text>
        {mins > 0 && <Text dimColor>{usd((s.usd / mins) * 60)}/h · {Math.round(mins)} min</Text>}
        <Text> </Text>
        <Text bold>Tokens (main + agents) {num(total)}</Text>
        <Text>  in      {num(k.input)}</Text>
        <Text>  out     {num(k.output)}</Text>
        <Text>  cache r {num(k.cacheRead)}</Text>
        <Text>  cache w {num(k.cacheWrite)}</Text>
        <Text> </Text>
        <Text bold>Models that answered</Text>
        {models.length === 0 && <Text dimColor>No requests yet.</Text>}
        {models.map(([m, st]) => (
          <Box flexDirection="column">
            <Text bold color="cyan">{fit(`${short(m)} ${st.requests} req ${st.tools} tools ${num(st.tokens)}`)}</Text>
            {shown.filter(l => l.model === m).map(agentRow)}
          </Box>
        ))}
        {loose.map(agentRow)}
        <Text> </Text>
        <Text bold>Model changes</Text>
        {changes.length === 0 && <Text dimColor>None yet.</Text>}
        {changes.map(c => {
          const type = a.loops[c.loop]?.type ?? 'agent'
          return <Text color="cyan">{fit(`${type}: ${short(c.from ?? '')} → ${short(c.to)}`)}</Text>
        })}
        <Text> </Text>
        <Text bold>Tool calls {a.callCount}</Text>
        {calls.length === 0 && <Text dimColor>None yet.</Text>}
        {calls.map(c => (
          <Text dimColor={c.status === 'done'} color={c.status === 'fail' ? 'red' : undefined}>
            {fit(`${c.status} ${c.tool} · ${c.loop === MAIN ? '' : `${a.loops[c.loop]?.type ?? 'agent'} `}${short(c.model)}`)}
          </Text>
        ))}
        <Text> </Text>
        <Text bold>Recent turns</Text>
        {recent.length === 0 && <Text dimColor>No turns yet.</Text>}
        {recent.map(t => (
          <Text dimColor={t.usd === 0}>
            {fit(`${(t.agent ? '(agent)' : usd(t.usd)).padEnd(9)} ${num(t.tokens).padStart(6)} ${short(t.model)}${t.agent ? ` ${t.agent}` : ''}`)}
          </Text>
        ))}
      </Box>
    )
  })
}
