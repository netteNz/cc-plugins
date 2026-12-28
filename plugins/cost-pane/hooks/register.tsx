import { atom, read, update } from 'claude-code'
import type { EngineInterface, ModelUsage, Register } from 'claude-code'

import type { ActivityState, Count, CostState, Loop, ModelStat, Tokens } from '../types'
import { landing } from './kept'
import { lookOf } from './look'
import { asAsked, judge, routingOf, short, shouldBe } from './models'
import { isAmount, label, repair, tidy } from './repair'
import { addCount, bucketOf, keyOf, tallyFrom, tallyRows } from './tally'
import type { Bucket } from './tally'

const PANE = 'cost-pane'
const TITLE = 'Session cost'
const none: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const empty: CostState = { usd: 0, tokens: none, turns: [], models: {}, counted: {} }
const costRef = { plugin: 'cost-pane', key: 'cost' } as const
const cost = atom(costRef, empty, { shape: 'cost-2' })

const idle: ActivityState = { loops: {}, changes: [], calls: [], callCount: 0 }
const activity = atom({ plugin: 'cost-pane', key: 'activity' } as const, idle, { shape: 'activity-2' })

// Every cost write goes through here: one without `lasts` would stop a resume
// from bringing the value back. What stands is repaired before it is changed.
const keep = ($: EngineInterface, change: (s: CostState) => CostState) =>
  update($, cost, s => change(repair(s)), { lasts: 'transcript' })

const tokensOf = (u: ModelUsage): Tokens => ({
  input: u.input_tokens,
  output: u.output_tokens,
  cacheRead: u.cache_read_input_tokens,
  cacheWrite: u.cache_creation_input_tokens,
})
const merge = (a: Tokens, b: Tokens, fn: (x: number, y: number) => number): Tokens => ({
  input: fn(a.input, b.input),
  output: fn(a.output, b.output),
  cacheRead: fn(a.cacheRead, b.cacheRead),
  cacheWrite: fn(a.cacheWrite, b.cacheWrite),
})
const add = (a: Tokens, b: Tokens) => merge(a, b, (x, y) => x + y)
const lessen = (a: Tokens, b: Tokens) => merge(a, b, (x, y) => Math.max(0, x - y))
const sum = (k: Tokens) => k.input + k.output + k.cacheRead + k.cacheWrite

const MAIN = 'main'
// What a turn row with no usage says in place of a model.
const noUsage = { aborted: 'interrupted', error: 'error', refusal: 'refused', answer: '?' } as const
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
// Agents still at work go on into the next conversation, counted from zero there.
const carryOn = (loops: Record<string, Loop>): Record<string, Loop> =>
  Object.fromEntries(
    Object.entries(loops)
      .filter(([id, l]) => id !== MAIN && l.status !== 'done' && l.status !== 'fail')
      .map(([id, { type, asked, resolved, parent, task, model, status, tokens }]) => [
        id,
        { type, asked, resolved, parent, task, model, status, ...(tokens === undefined ? {} : { tokens: 0, tools: 0 }) },
      ]),
  )
// What `session.end` leaves the next conversation. Claude Code empties the state
// once that hook has run for a /clear, its own writes included, so this module
// remembers it too: `ended` in the state tells whether it is still there.
type Handover = Pick<ActivityState, 'loops' | 'carried' | 'cleared'> & { ended: number }
let handover: Handover | undefined
// Without `staleAt`: an emptied state holds no ended conversation, and its
// versions start over, so an old one could match a resumed value's.
const takeUp = (a: ActivityState): ActivityState =>
  !handover || a.ended === handover.ended
    ? a
    : { ...a, ...handover, loops: { ...handover.loops, ...a.loops } }
// Every write of the activity goes through here, and so meets the handover.
const alter = ($: EngineInterface, fn: (a: ActivityState) => ActivityState) => update($, activity, a => fn(takeUp(a)))

// Notes on tools and agents arrive many at once, each writing alone would miss
// the others' and `update` gives up after 64 misses. Those made while a write is
// under way go into the next, in order, through the first one's `$`.
type Note = (a: ActivityState) => ActivityState
let queued: Note[] = []
let batch: Promise<void> | undefined // the write not yet begun, open to more
let written: Promise<unknown> = Promise.resolve()
const jot = ($: EngineInterface, note: Note) => {
  queued.push(note)
  if (batch) return batch
  const mine = written.then(async () => {
    const notes = queued
    queued = []
    batch = undefined
    await alter($, a => notes.reduce((all, n) => n(all), a))
  })
  batch = mine
  written = mine.catch(() => {})
  return mine
}

// What was heard before the count began, folded into what the count starts from.
const fold = (base: CostState, held: CostState = empty): CostState => {
  const counted = { ...base.counted }
  for (const [turn, k] of Object.entries(held.counted)) counted[turn] = add(counted[turn] ?? none, k)
  return {
    ...base,
    counted,
    tokens: add(base.tokens, held.tokens),
    turns: [...base.turns, ...held.turns].slice(-50),
    models: Object.entries(held.models).reduce((all, [model, stat]) => bump(all, model, stat), base.models),
    ...(held.isRunning === undefined ? {} : { isRunning: held.isRunning }),
    pending: (base.pending ?? 0) + (held.pending ?? 0),
    ...(held.routing ? { routing: addCount(base.routing, held.routing) } : {}),
  }
}

// A process that died mid-turn leaves that turn's marks in the kept value: no
// turn runs now, and what waited for a row gets one before the next turn takes it.
const rested = (s: CostState): CostState => {
  const usd = s.pending ?? 0
  const row = { usd, model: 'interrupted', tokens: sum(Object.values(s.counted).reduce((all, k) => add(all, k), none)) }
  return { ...s, isRunning: false, counted: {}, pending: 0, turns: usd > 0 ? [...s.turns, row].slice(-50) : s.turns }
}

// Settling, ending and measuring each read, then write: run one at a time. The
// `state.set` hook runs inside these writes, so it must never wait here.
// Every `get` of a dispatch reads the moment of its first, until it writes: each
// job writes first, to see what the job before it left.
let tail: Promise<unknown> = Promise.resolve()
const inTurn = <T,>($: EngineInterface, job: () => Promise<T>) => {
  const run = tail.then(async () => {
    // Notes made before this job land first: after `session.end` they would
    // show in the next conversation.
    await written
    await alter($, a => a)
    return job()
  })
  tail = run.catch(() => {})
  return run
}

// Starts this process's count, once: takes the ledger's total as the base, drops
// a cost value left over from a conversation that ended (`staleAt`), and adds
// what was held meanwhile.
const settle = async ($: EngineInterface, total?: number) => {
  const { since, staleAt, held, cleared } = await read($, activity)
  if (since) return
  const heard = total ?? (await $.session.usage()).cost?.usd
  const usd = isAmount(heard) ? heard : 0
  const isStale = (await $.state.get(costRef)).version === staleAt
  // After /clear the ledger began again at $0: what it holds already was spent
  // since, and waits for a main turn's row.
  await keep($, s => {
    const all = fold(isStale ? empty : rested(s), held)
    return { ...all, usd, ...(cleared === undefined ? {} : { pending: (all.pending ?? 0) + usd }) }
  })
  const began = cleared === undefined ? { at: await $.clock.now(), usd } : { at: cleared, usd: 0 }
  await alter($, s =>
    s.since ? s : { ...s, since: began, staleAt: undefined, held: undefined, cleared: undefined },
  )
}

// A change to the cost value. Until the count has begun it is held aside: a
// write then could bring back the ended conversation, or stop a resume from
// bringing back its own.
const record = async ($: EngineInterface, change: (s: CostState) => CostState) => {
  if ((await read($, activity)).since) await keep($, change)
  else await alter($, a => ({ ...a, held: change(a.held ?? empty) }))
}

// The context the main loop's pick is made in.
const contextNow = async ($: EngineInterface): Promise<Bucket> => {
  try {
    return bucketOf((await $.session.usage()).context.tokens)
  } catch {
    return 'unknown'
  }
}

// Other sessions write the same key: a write that lost the race reads again.
const TRIES = 16
const addToStore = async ($: EngineInterface, key: string, bucket: Bucket, one: Count) => {
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const tally = tallyFrom(value)
    const { isSet } = await $.store.set(key, { ...tally, [bucket]: addCount(tally[bucket], one) }, { ifVersion: version })
    if (isSet) return
  }
}
// One after the other within this process, and apart from `tail`: a store that
// hangs holds up no other work.
let stored: Promise<unknown> = Promise.resolve()
const tallyUp = async ($: EngineInterface, key: string, bucket: Bucket, isMatch: boolean) => {
  const one = { matched: isMatch ? 1 : 0, total: 1 }
  // Not waited for: a spawn never waits on the store. A store read subscribes no
  // drawing, so the write is noted in the state to redraw the pane.
  stored = stored
    .then(async () => {
      await addToStore($, key, bucket, one)
      await jot($, a => ({ ...a, tallied: (a.tallied ?? 0) + 1 }))
    })
    .catch(() => {})
  await inTurn($, () => record($, s => ({ ...s, routing: addCount(s.routing, one) }))).catch(() => {})
}

// Undefined when the store cannot be read, or does not answer in time: the
// drawing does not wait on it for good.
const PATIENCE = 1000
const allSessions = async ($: EngineInterface, key: string, signal: AbortSignal) => {
  try {
    const late = $.clock.sleep(PATIENCE, { signal }).then(() => Promise.reject(new Error('store is late')))
    return tallyFrom(await Promise.race([$.store.get(key), late]))
  } catch {
    return undefined
  }
}

const MAX_LOOPS = 60
// Drops the oldest finished agents; main and running ones always stay.
const prune = (loops: Record<string, Loop>) => {
  const entries = Object.entries(loops)
  const extra = entries.length - MAX_LOOPS
  if (extra <= 0) return loops
  const old = new Set(entries.filter(([id, l]) => id !== MAIN && l.status !== 'runs').slice(0, extra).map(([id]) => id))
  return Object.fromEntries(entries.filter(([id]) => !old.has(id)))
}
const usd = (n: number) => (n >= 100 ? `$${n.toFixed(2)}` : n >= 1 ? `$${n.toFixed(3)}` : `$${n.toFixed(4)}`)
const num = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)
const fitTo = (width: number) => (t: string) => (t.length > width ? `${t.slice(0, width - 1)}…` : t)

// What was burnt since this process (or the last /clear) began, not since a
// resumed session's first launch, days ago perhaps.
const paceOf = async ($: EngineInterface, s: CostState, a: ActivityState) => {
  if (!a.since) return undefined
  const mins = Math.max(1, ((await $.clock.now()) - a.since.at) / 60000)
  return { mins, perHour: (Math.max(0, s.usd - a.since.usd) / mins) * 60 }
}
// The cost value as it stands: before the count begins, without an ended
// conversation's and with what is held.
const costNow = async ($: EngineInterface, a: ActivityState) => {
  const s = repair(await read($, cost))
  if (a.since) return s
  const isStale = a.staleAt !== undefined && (await $.state.get(costRef)).version === a.staleAt
  return fold(isStale ? empty : s, a.held)
}

export const register: Register = (on, options) => {
  // Fixed for this activation: a change in /config reloads the module.
  const { placement, ink, seat } = lookOf(options)
  // Off leaves the rules stored and reads none of them.
  const routing = routingOf(options.checkRouting === false ? undefined : options.routingRules)
  // The store key of the rules' tally; undefined when nothing is to be tallied.
  const tallyKey = options.tallyRouting === true && Object.keys(routing.allowed).length > 0 ? keyOf(routing.allowed) : undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'cost-pane', description: 'Show the session cost pane', argumentHint: '[full]' })
    await inTurn($, () => settle($))
    if (placement === 'side') void $.ui.open({ id: PANE, title: TITLE, ...seat })
    // The pane outlives the reload that a change of placement makes.
    else void $.ui.close({ id: PANE })
    return next(e)
  })

  on('command.run', { command: 'cost-pane' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg !== '' && arg !== 'full') return { text: 'Usage: /cost-pane [full]. Placement, text contrast, background and width are in /config.' }
    if (arg === '') {
      await $.ui.open({ id: PANE, title: TITLE, ...seat })
      return { text: 'Session cost pane opened.' }
    }
    // Escape gives a side pane its dock back; with no dock to go to, it closes.
    await $.ui.open({ id: PANE, title: TITLE, ...seat, placement: 'full', ...(placement === 'side' ? {} : { closeOnEscape: true as const }) })
    return { text: 'Session cost opened full screen. Escape leaves it.' }
  })

  // /clear and /resume swap the conversation with no session.start. The cost value
  // is only marked here: a write now could reach the ended conversation's copy.
  // What must outlast the state goes in `handover` as well.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await inTurn($, async () => {
        const a = await read($, activity)
        const carried = { ...a.carried }
        for (const [turn, k] of Object.entries((await costNow($, a)).counted)) carried[turn] = add(carried[turn] ?? none, k)
        const { version } = await $.state.get(costRef)
        const cleared = e.reason === 'clear' ? await $.clock.now() : undefined
        let left = handover
        await alter($, now => {
          left = { loops: carryOn(now.loops), carried, cleared, ended: (now.ended ?? 0) + 1 }
          return { ...idle, ...left, staleAt: version }
        })
        handover = left
      })
    }
    return next(e)
  })

  on('state.set', { plugin: 'cost-pane', key: 'cost' }, async ($, e, next) => {
    const isLive = (await read($, activity)).since !== undefined
    return next({ ...e, value: landing(e, next.origin.plugin, isLive) })
  })

  // Engine-pushed ledger total: same figure as /cost.
  on('session.measure', async ($, e, next) => {
    const total = e.cost?.usd
    if (isAmount(total))
      await inTurn($, async () => {
        const { since } = await read($, activity)
        if (!since) return settle($, total)
        // The pace counts from no higher than the total stands.
        if (total < since.usd) await alter($, a => ({ ...a, since: { ...since, usd: total } }))
        await keep($, s => {
          // /clear, /resume and a new process restart the ledger, and are told by
          // `session.end`: a dip here keeps the history and follows /cost.
          if (total < s.usd) return { ...s, usd: total, pending: Math.min(s.pending ?? 0, total) }
          const delta = total - s.usd
          // Between turns, late growth (a background agent's) belongs to the main
          // turn that ended last: an agent's row shows no dollars. A running
          // turn's own growth waits for its row.
          const last = s.isRunning ? -1 : s.turns.findLastIndex(t => !t.agent)
          if (last < 0) return { ...s, usd: total, pending: (s.pending ?? 0) + delta }
          return { ...s, usd: total, turns: s.turns.map((t, i) => (i === last ? { ...t, usd: t.usd + delta } : t)) }
        })
      })
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) {
      await inTurn($, async () => {
        await settle($)
        await record($, s => ({ ...s, isRunning: true }))
        await alter($, a => ({ ...a, turn: e.turnId }))
      })
    } else {
      const startedAt = await $.clock.now()
      await jot($, s => ({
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
      const used = tokensOf(u)
      const t = sum(used)
      const answered = label(u.model) || '?'
      // Counted here, not when the turn completes: totals move while it runs, and
      // an interrupted turn, which reports no usage, keeps what it used.
      await inTurn($, () =>
        record($, s => ({
          ...s,
          tokens: add(s.tokens, used),
          counted: { ...s.counted, [e.turnId]: add(s.counted[e.turnId] ?? none, used) },
          models: bump(s.models, answered, { requests: 1, tokens: t, tools: made.size }),
        })),
      )
      await jot($, s => {
        const loop = s.loops[key] ?? { type: e.agentId ? 'agent' : MAIN }
        return {
          ...s,
          loops: { ...s.loops, [key]: { ...loop, model: answered, tokens: (loop.tokens ?? 0) + t, tools: (loop.tools ?? 0) + made.size } },
          calls: s.calls.map(c => (made.has(c.id) ? { ...c, model: answered } : c)),
          changes:
            loop.model === answered
              ? s.changes
              : [...s.changes, { loop: key, from: loop.model, to: answered }].slice(-30),
        }
      })
    }
    return r
  })

  on('agent.spawn', async ($, e, next) => {
    // Only the main loop's own picks are tallied: a fork or resume makes none, and
    // a spawn another plugin makes counts as main's but is no pick of its model.
    const isPick = tallyKey !== undefined && next.origin.plugin === 'engine' && e.parentAgentId === undefined && !e.fork && !e.resume && !e.workflow
    // Read before the spawn: the context the pick was made in.
    const bucket = isPick ? await contextNow($) : undefined
    const r = await next(e)
    const id = r.agentId
    const asked = e.model === undefined ? undefined : label(e.model)
    const resolved = label(r.model) || undefined
    const parent = label(e.parentModel) || undefined
    if (id !== undefined)
      await jot($, s => ({
        ...s,
        // Keep a model already seen: the first request may beat this write.
        loops: {
          ...s.loops,
          [id]: {
            ...s.loops[id],
            type: label(e.subagentType) || 'agent',
            asked,
            resolved,
            // A fork always inherits. A resumed agent keeps the parent it had:
            // that one may have switched models since.
            ...(e.resume ? {} : { parent: e.fork ? undefined : parent }),
            task: label(e.description),
          },
        },
      }))
    if (tallyKey !== undefined && bucket !== undefined && id !== undefined && r.deny === undefined) {
      const verdict = judge(routing, parent, asked, resolved)
      if (verdict) await tallyUp($, tallyKey, bucket, verdict.isMatch)
    }
    return r
  })

  on('tool.call', async ($, e, next) => {
    const id = e.tool_use_id
    const tool = label(e.tool)
    // The tool does not wait for its note, and a note that fails only leaves the
    // pane without it: the call's result is never touched.
    const noted = jot($, s => {
      const loop = s.loops[e.agentId ?? MAIN]
      const model = loop?.model
      return {
        ...s,
        callCount: s.callCount + 1,
        calls: [
          ...s.calls,
          { id, tool, loop: e.agentId ?? MAIN, model: model ?? '?', status: 'runs' as const },
        ].slice(-30),
      }
    }).catch(() => {})
    // Notes are written in the order made: `done` never lands before `runs`.
    const mark = async (status: 'done' | 'fail') => {
      await jot($, s => ({ ...s, calls: s.calls.map(c => (c.id === id ? { ...c, status } : c)) })).catch(() => {})
      await noted
    }
    let r
    try {
      r = await next(e)
    } catch (err) {
      await mark('fail')
      throw err
    }
    await mark(r.deny !== undefined || r.isError ? 'fail' : 'done')
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const u = e.usage
    const isMain = e.agentId === undefined
    const id = e.agentId
    if (id !== undefined)
      await jot($, s => {
        const loop = s.loops[id]
        if (!loop) return s
        const status = e.reason === 'answer' ? ('done' as const) : ('fail' as const)
        return { ...s, loops: prune({ ...s.loops, [id]: { ...loop, status, ms: e.durationMs } }) }
      })
    const agent = e.agentId === undefined ? undefined : ((await read($, activity)).loops[e.agentId]?.type ?? 'agent')
    await inTurn($, async () => {
      // What this turn spent in a conversation since ended: no part of this one.
      const { carried, turn } = await read($, activity)
      const before = carried?.[e.turnId]
      // The current main turn gets a row come what may: late cost lands on it,
      // not on the one before. Another one ending does not stop it running.
      const isCurrent = isMain && turn === e.turnId
      const isOther = isMain && turn !== undefined && !isCurrent
      await record($, s => {
        const { [e.turnId]: seen = none, ...counted } = s.counted
        // Some runs' steps reach no hook: add what the turn reports beyond them.
        const rest = u ? lessen(tokensOf(u), add(before ?? none, seen)) : none
        const used = add(seen, rest)
        const usd = isMain ? (s.pending ?? 0) : 0
        return {
          ...s,
          ...(isMain ? { pending: 0 } : {}),
          ...(isMain && !isOther ? { isRunning: false } : {}),
          counted,
          tokens: add(s.tokens, rest),
          turns:
            isCurrent || (u && !before) || usd > 0 || sum(used) > 0
              ? [...s.turns, { usd, model: u ? label(u.model) || '?' : noUsage[e.reason], tokens: sum(used), agent }].slice(-50)
              : s.turns,
        }
      })
      if (before)
        await alter($, a => {
          const { [e.turnId]: _, ...carried } = a.carried ?? {}
          return { ...a, carried }
        })
    })
    return r
  })

  if (placement === 'band')
    on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
      const a = takeUp(await read($, activity))
      const s = await costNow($, a)
      if (e.props.hasSurvey || (s.usd === 0 && sum(s.tokens) === 0)) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      const pace = await paceOf($, s, a)
      const running = Object.entries(a.loops).filter(([id, l]) => id !== MAIN && l.status === 'runs').length
      const parts = [
        usd(s.usd),
        ...(pace ? [`${usd(pace.perHour)}/h`] : []),
        `${num(sum(s.tokens))} tok`,
        ...(running ? [`${running} agent${running === 1 ? '' : 's'} running`] : []),
      ]
      // A blank row sets the line off from the transcript. With one row to spare
      // it would push the line itself out of sight, so it goes first.
      return (
        <Box paddingTop={e.props.maxRows > 1 ? 1 : 0}>
          <Text {...ink.body}>{fitTo(Math.max(10, e.props.bodyColumns))(parts.join(' · '))}</Text>
        </Box>
      )
    })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const { Box, Text } = $.ui.resolve(e)
    const a = tidy(takeUp(await read($, activity)))
    const s = await costNow($, a)
    const k = s.tokens
    const pace = await paceOf($, s, a)
    // First-seen order, so rows hold still while counts move.
    const everyModel = Object.entries(s.models)
    const models = everyModel.slice(0, 6)
    const otherModels = everyModel.slice(6)
    // Agents stay listed after they report back: running first, then newest.
    const agents = Object.entries(a.loops).filter(([id]) => id !== MAIN).map(([, l]) => l).reverse()
    const shown = [...agents.filter(l => l.status === 'runs'), ...agents.filter(l => l.status !== 'runs')].slice(0, 8)
    const moreAgents = agents.length - shown.length
    const shownModels = new Set(models.map(([m]) => m))
    const loose = shown.filter(l => !l.model || !shownModels.has(l.model))
    // A subagent's first model is on its own row: only real switches here.
    const changes = a.changes.filter(c => c.from).slice(-4).reverse()
    const calls = a.calls.slice(-5).reverse()
    const width = Math.max(10, e.props.bodyColumns)
    const tally = tallyKey === undefined ? undefined : tallyRows(s.routing, await allSessions($, tallyKey, next.signal), width)
    // 13 fixed lines, then each new section's heading, rows (one if empty) and gap.
    const counts = [otherModels.length, loose.length, moreAgents, routing.unread.length].filter(n => n > 0).length
    const used = 13 + 6 + Math.max(1, models.length) + 2 * shown.length + counts + Math.max(1, changes.length) + Math.max(1, calls.length) +
      (tally ? 2 + Math.max(1, tally.length) : 0)
    const room = Math.max(3, (e.viewport?.rows ?? 24) - used)
    const fit = fitTo(width)
    const more = (n: number, what: string) => `+${n} more ${what}${n === 1 ? '' : 's'}`
    // `named`: a row under no model says itself which one answered.
    const agentRow = (l: (typeof shown)[number], named = false) => {
      const ok = l.model ? asAsked(l.asked, l.model, l.resolved) : undefined
      // No status: spawned, and its turn not yet started.
      const status = l.status ?? 'starts'
      const asked = l.asked ? ` · asked ${short(l.asked)}${ok === undefined ? '' : ok ? ' ✓' : ' ✗'}` : ''
      const should = shouldBe(routing, l.parent, l.asked, l.resolved)
      // Ahead of `asked`, so a narrow pane cuts it last.
      const note = should ? ` · should be ${should.join(' or ')}` : ''
      const secs = status !== 'runs' && l.ms !== undefined ? ` · ${Math.round(l.ms / 1000)}s` : ''
      return (
        <Box flexDirection="column">
          <Text {...ink[ok === false ? 'fail' : (l.status ?? 'runs')]}>{fit(`  ${status} ${l.type}${note}${asked}${named && l.model ? ` · ${short(l.model)}` : ''}${l.model ? '' : ' · no answer yet'}`)}</Text>
          <Text {...ink.faint}>{fit(`       ${l.tokens === undefined ? (status === 'runs' || status === 'starts' ? 'starting' : 'not recorded') : `${l.tools ?? 0} tools · ${num(l.tokens)} tok`}${secs}${l.task ? ` · ${l.task}` : ''}`)}</Text>
        </Box>
      )
    }
    const recent = s.turns.slice(-room).reverse()

    return (
      <Box flexDirection="column">
        <Text {...ink.faint}>Burnt this session (estimate)</Text>
        <Text {...ink.total}>{usd(s.usd)}</Text>
        {pace && <Text {...ink.faint}>{usd(pace.perHour)}/h · {Math.round(pace.mins)} min</Text>}
        <Text> </Text>
        <Text {...ink.heading}>Tokens (main + agents) {num(sum(k))}</Text>
        <Text {...ink.body}>  in      {num(k.input)}</Text>
        <Text {...ink.body}>  out     {num(k.output)}</Text>
        <Text {...ink.body}>  cache r {num(k.cacheRead)}</Text>
        <Text {...ink.body}>  cache w {num(k.cacheWrite)}</Text>
        <Text> </Text>
        <Text {...ink.heading}>Models that answered</Text>
        {models.length === 0 && <Text {...ink.faint}>No requests yet.</Text>}
        {models.map(([m, st]) => (
          <Box flexDirection="column">
            <Text {...ink.model}>{fit(`${short(m)} ${st.requests} req ${st.tools} tools ${num(st.tokens)}`)}</Text>
            {shown.filter(l => l.model === m).map(l => agentRow(l))}
          </Box>
        ))}
        {otherModels.length > 0 && (
          <Text {...ink.faint}>{fit(`${more(otherModels.length, 'model')} · ${num(otherModels.reduce((n, [, st]) => n + st.tokens, 0))} tok`)}</Text>
        )}
        {loose.length > 0 && <Text {...ink.faint}>Other agents</Text>}
        {loose.map(l => agentRow(l, true))}
        {moreAgents > 0 && <Text {...ink.faint}>{more(moreAgents, 'agent')}</Text>}
        {routing.unread.length > 0 && (
          <Text {...ink.faint}>{fit(`Can't read routing rule${routing.unread.length === 1 ? '' : 's'}: ${routing.unread.join(', ')}`)}</Text>
        )}
        {tally && <Text> </Text>}
        {tally && <Text {...ink.heading}>Routing matched</Text>}
        {tally?.length === 0 && <Text {...ink.faint}>  None yet.</Text>}
        {tally?.map(t => <Text {...ink.body}>{fit(t)}</Text>)}
        <Text> </Text>
        <Text {...ink.heading}>Model changes</Text>
        {changes.length === 0 && <Text {...ink.faint}>None yet.</Text>}
        {changes.map(c => {
          const type = a.loops[c.loop]?.type ?? 'agent'
          return <Text {...ink.model}>{fit(`${type}: ${short(c.from ?? '')} → ${short(c.to)}`)}</Text>
        })}
        <Text> </Text>
        <Text {...ink.heading}>Tool calls {a.callCount}</Text>
        {calls.length === 0 && <Text {...ink.faint}>None yet.</Text>}
        {calls.map(c => (
          <Text {...(c.status === 'fail' ? ink.fail : c.status === 'done' ? ink.faint : ink.body)}>
            {fit(`${c.status} ${c.tool} · ${c.loop === MAIN ? '' : `${a.loops[c.loop]?.type ?? 'agent'} `}${short(c.model)}`)}
          </Text>
        ))}
        <Text> </Text>
        <Text {...ink.heading}>Recent turns</Text>
        {recent.length === 0 && <Text {...ink.faint}>No turns yet.</Text>}
        {recent.map(t => (
          <Text {...(t.usd === 0 ? ink.faint : ink.body)}>
            {fit(`${(t.agent ? '(agent)' : usd(t.usd)).padEnd(9)} ${num(t.tokens).padStart(6)} ${short(t.model)}${t.agent ? ` ${t.agent}` : ''}`)}
          </Text>
        ))}
      </Box>
    )
  })
}
