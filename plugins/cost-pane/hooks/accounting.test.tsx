import { expect, mock, test } from 'claude-code/testing'

import { landing } from './kept'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const
const HOUR = 3_600_000

// The engine beneath: `ledger.usd` is what /cost would say.
const engine = (on: any, usd = 0) => {
  const ledger: { usd: number; gate?: Promise<void> } = { usd }
  const clock = mock.clock(on, { now: 100 * HOUR })
  on('session.usage', async () => {
    await ledger.gate
    return { value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: ledger.usd } } }
  })
  on('session.measure', (_: any, e: any) => ({ changed: [...e.changed] }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  return { ledger, clock }
}
const usage = (model: string, n = 1) => ({ input_tokens: n, output_tokens: n, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model })
const measure = ($: any, ledger: { usd: number }, usd: number) => {
  ledger.usd = usd
  return $.session.measure({ context: {}, rateLimits: [], cost: { usd }, changed: ['cost'] })
}
const start = ($: any, turnId: string, agentId?: string) => $.turn.start({ text: '', turnId, agentId })
const done = ($: any, turnId: string, extra: object = {}) =>
  $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId, ...extra })
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const end = ($: any, reason: string) => $.session.end({ reason, sessionId: 's', resume: { id: 's' } })
const text = async (ui: any, re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text

test('/clear drops the ended conversation at once, and the next turn starts from zero', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$5\.000 .*m0/)).toBeDefined()
  await end($, 'clear')
  ledger.usd = 0
  expect(await text(ui, /m0/)).toBe(undefined)
  expect(await text(ui, /^\$0\.0000$/)).toBeDefined()
  // More than the old total: no shrinking ledger gives the reset away.
  await start($, 't1'); await measure($, ledger, 9); await done($, 't1', { usage: usage('claude-m1') })
  expect(await text(ui, /^\$9\.000 .*m1/)).toBeDefined()
  expect(await text(ui, /m0/)).toBe(undefined)
  await ui.unmount()
})

// /clear, /resume and a new process are told by `session.end`: a smaller total
// within a conversation is a correction, not a new ledger.
test('a dip in the total follows /cost and keeps the history', async ($, on) => {
  const { ledger, clock } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  await clock.advance(HOUR)
  await measure($, ledger, 4)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$4\.000$/)).toBeDefined()
  expect(await text(ui, /^\$5\.000 .*m0/)).toBeDefined()
  expect(await text(ui, /^Tokens/)).toMatch(/ 2$/)
  expect(await text(ui, /\/h/)).toBe('$4.000/h · 60 min')
  // Only the growth from the new total is the next turn's.
  await start($, 't1'); await measure($, ledger, 4.5); await done($, 't1', { usage: usage('claude-m1') })
  expect(await text(ui, /^\$0\.5000 .*m1/)).toBeDefined()
  await ui.unmount()
})

test('a dip takes what waits for a row down with it', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await measure($, ledger, 3)
  await measure($, ledger, 1)
  await start($, 't0'); await done($, 't0', { usage: usage('claude-m0') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$1\.000 .*m0/)).toBeDefined()
  await ui.unmount()
})

test('a total that is no amount is ignored', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 5)
  for (const usd of [-1, Number.NaN, Number.POSITIVE_INFINITY]) await measure($, ledger, usd)
  await done($, 't0', { usage: usage('claude-m0') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$5\.000$/)).toBeDefined()
  expect(await text(ui, /^\$5\.000 .*m0/)).toBeDefined()
  await ui.unmount()
})

test('a background agent\'s late cost goes to the main turn, in sight', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 1); await done($, 't0', { usage: usage('claude-m0') })
  await start($, 'a', 'a1'); await done($, 'a', { agentId: 'a1', usage: usage('claude-ag') })
  await measure($, ledger, 3)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$3\.000 .*m0/)).toBeDefined()
  await ui.unmount()
})

test('tokens count as steps answer, once, interrupted or not', async ($, on) => {
  engine(on)
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage('claude-m0', 5000) } as any
  })
  const step = async (turnId: string) => {
    for await (const _ of $.turn.step({ turnId, index: 0, model: 'claude-m0', messageCount: 1 })) { /* drain */ }
  }
  await boot($)
  const ui = await $.ui.mount(PANE as any)
  await start($, 't0'); await step('t0')
  expect(await text(ui, /^Tokens/)).toMatch(/10\.0k/)
  await done($, 't0', { reason: 'aborted', isAborted: true })
  expect(await text(ui, /interrupted/)).toMatch(/10\.0k/)
  // The turn reports the step's own tokens: not added again.
  await start($, 't1'); await step('t1'); await done($, 't1', { usage: usage('claude-m0', 5000) })
  expect(await text(ui, /^Tokens/)).toMatch(/20\.0k/)
  // No step was heard: the turn's report is all there is.
  await start($, 't2'); await done($, 't2', { usage: usage('claude-m0', 500) })
  expect(await text(ui, /^Tokens/)).toMatch(/21\.0k/)
  await ui.unmount()
})

test('cost is kept with the conversation, and the pace counts from this process', async ($, on) => {
  // A resumed session: the ledger already holds $40 from days ago.
  const { ledger, clock } = engine(on, 40)
  const lasting = new Set<string>()
  on('state.set', { plugin: 'cost-pane' } as any, (_: any, e: any, next: any) => {
    if (e.lasts === 'transcript') lasting.add(e.key)
    return next(e)
  })
  await boot($)
  await start($, 't0')
  await clock.advance(HOUR)
  await measure($, ledger, 42); await done($, 't0', { usage: usage('claude-m0') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$42\.000$/)).toBeDefined()
  expect(await text(ui, /\/h/)).toBe('$2.000/h · 60 min')
  expect(await text(ui, /^\$2\.000 .*m0/)).toBeDefined()
  expect([...lasting]).toEqual(['cost'])
  await ui.unmount()
})

test('/resume inside the process drops the old conversation when nothing was kept', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  await end($, 'resume')
  ledger.usd = 7
  await start($, 't1'); await measure($, ledger, 7.5); await done($, 't1', { usage: usage('claude-m1') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /m0/)).toBe(undefined)
  expect(await text(ui, /^\$7\.500$/)).toBeDefined()
  expect(await text(ui, /^\$0\.5000 .*m1/)).toBeDefined()
  await ui.unmount()
})

// The kit cannot raise the engine's own `state.set`, so the rule alone is held.
test('a rewind keeps what was spent; a resume and own writes land', async () => {
  expect(landing({ value: 1, previous: 3 }, 'engine', true)).toBe(3)
  expect(landing({ value: 1, previous: 3 }, 'engine', false)).toBe(1)
  expect(landing({ value: 1 }, 'engine', true)).toBe(1)
  expect(landing({ value: 4, previous: 3 }, 'cost-pane', true)).toBe(4)
})

// Each step spends 500 in and 500 out; a subagent's answers as `claude-ag`.
const stepper = (on: any) =>
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage(e.agentId ? 'claude-ag' : 'claude-m0', 500) } as any
  })
const step = async ($: any, turnId: string, agentId?: string) => {
  for await (const _ of $.turn.step({ turnId, index: 0, model: 'x', messageCount: 1, agentId })) { /* drain */ }
}
// One main turn at $5 with an agent still running when the conversation ends.
const endedWithAgent = async ($: any, ledger: { usd: number }, reason: string) => {
  await boot($)
  await start($, 't0'); await start($, 'a', 'a1'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  await end($, reason)
  ledger.usd = 0
}

test('an agent writing after /clear does not bring the ended conversation back', async ($, on) => {
  const { ledger } = engine(on)
  stepper(on)
  await endedWithAgent($, ledger, 'clear')
  await step($, 'a', 'a1')
  const ui = await $.ui.mount(PANE as any)
  // Heard before the first settle: it shows, and nothing old does.
  expect(await text(ui, /^Tokens/)).toMatch(/ 1\.0k$/)
  expect(await text(ui, /m0/)).toBe(undefined)
  expect(await text(ui, /^\$0\.0000$/)).toBeDefined()
  await start($, 't1'); await done($, 't1', { usage: usage('claude-m1') })
  expect(await text(ui, /^Tokens/)).toMatch(/ 1\.0k$/)
  expect(await text(ui, /m0/)).toBe(undefined)
  await ui.unmount()
})

// The kit cannot raise the engine's restore, so it is stood in at the state
// door: the value reads as `back`, and the version noted as the conversation
// ended reads one behind, as if the restore had moved it. The engine's rule
// holds: a write of the plugin's made first wins, and there is no restore.
const restorer = (on: any) => {
  const at = { isEnding: false, wrote: false, back: undefined as unknown }
  on('state.get', { plugin: 'cost-pane', key: 'cost' } as any, async (_: any, e: any, next: any) => {
    const { value: r }: any = await next(e)
    if (at.isEnding) return { value: { ...r, version: r.version - 1 } }
    return { value: at.back === undefined ? r : { ...r, value: { shape: 'cost-2', value: at.back } } }
  })
  on('state.set', { plugin: 'cost-pane', key: 'cost' } as any, (_: any, e: any, next: any) => {
    at.wrote = true
    at.back = undefined
    return next(e)
  })
  return at
}

test('an agent writing during /resume does not lose the resumed history', async ($, on) => {
  const { ledger } = engine(on)
  stepper(on)
  const restore = restorer(on)
  await boot($)
  await start($, 't0'); await start($, 'a', 'a1'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  restore.isEnding = true
  await end($, 'resume')
  restore.isEnding = false
  ledger.usd = 0
  restore.wrote = false
  await step($, 'a', 'a1')
  if (!restore.wrote)
    restore.back = {
      usd: 7, tokens: { input: 2000, output: 2000, cacheRead: 0, cacheWrite: 0 },
      turns: [{ usd: 7, model: 'claude-old', tokens: 4000 }], models: {}, counted: {},
    }
  ledger.usd = 7
  await start($, 't1')
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$7\.000 .*old/)).toBeDefined()
  expect(await text(ui, /^Tokens/)).toMatch(/ 5\.0k$/)
  await ui.unmount()
})

test('a settle waiting on the ledger is not overtaken', async ($, on) => {
  const { ledger, clock } = engine(on)
  stepper(on)
  let open = () => {}
  await endedWithAgent($, ledger, 'clear')
  await step($, 'a', 'a1')
  // turn.start waits on the ledger while a measurement and a step arrive.
  ledger.gate = new Promise<void>(r => (open = r))
  const rest = [start($, 't1'), measure($, ledger, 0), step($, 'a', 'a1')]
  await clock.advance(1)
  open()
  await Promise.all(rest)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^Tokens/)).toMatch(/ 2\.0k$/)
  await ui.unmount()
})

test('a change that waited its turn sees the count the one before it began', async ($, on) => {
  const { ledger, clock } = engine(on)
  let open = () => {}
  await endedWithAgent($, ledger, 'clear')
  ledger.gate = new Promise<void>(r => (open = r))
  // The agent's end has read the state before the settle ahead of it lands.
  const rest = [start($, 't1'), done($, 'a', { agentId: 'a1', usage: usage('claude-ag', 500) })]
  await clock.advance(1)
  open()
  await Promise.all(rest)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^Tokens/)).toMatch(/ 1\.0k$/)
  await ui.unmount()
})

// The agent has spent 1000 tokens of its turn when the conversation ends.
const endedMidAgent = async ($: any, ledger: { usd: number }, reason = 'clear') => {
  await boot($)
  await start($, 't0'); await start($, 'a', 'a1')
  await $.agent.spawn({ tool_use_id: 'u', prompt: 'p', description: 'dig', subagentType: 'Explore', model: 'sonnet', parentModel: 'x' } as any)
  await step($, 'a', 'a1')
  await start($, 'f', 'a2'); await done($, 'f', { agentId: 'a2', usage: usage('claude-ag') })
  await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  await end($, reason)
  ledger.usd = 0
}

test('an agent running across /clear keeps its name and brings only what it spends after', async ($, on) => {
  const { ledger, clock } = engine(on)
  stepper(on)
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
  await endedMidAgent($, ledger)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /runs Explore · asked sonnet/)).toBeDefined()
  expect(await text(ui, /dig/)).toMatch(/0 tools · 0 tok/)
  // The finished agent is gone.
  expect(await text(ui, /done agent/)).toBe(undefined)
  await measure($, ledger, 0.25)
  await step($, 'a', 'a1')
  // The turn reports both steps: the one before /clear is left out.
  await done($, 'a', { agentId: 'a1', usage: usage('claude-ag', 1000) })
  expect(await text(ui, /^Tokens/)).toMatch(/ 1\.0k$/)
  expect(await text(ui, /^\(agent\)/)).toMatch(/1\.0k ag Explore$/)
  await clock.advance(HOUR)
  await start($, 't1'); await measure($, ledger, 0.75); await done($, 't1', { usage: usage('claude-m1') })
  // What the ledger held as the count began is the next main turn's, and in the pace.
  expect(await text(ui, /^\$0\.7500 .*m1/)).toBeDefined()
  expect(await text(ui, /\/h/)).toBe('$0.7500/h · 60 min')
  await ui.unmount()
})

test('an agent that spent nothing after /clear leaves no row, however often cleared', async ($, on) => {
  const { ledger } = engine(on)
  stepper(on)
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
  await endedMidAgent($, ledger)
  await end($, 'clear')
  await done($, 'a', { agentId: 'a1', usage: usage('claude-ag', 500) })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /done Explore/)).toBeDefined()
  expect(await text(ui, /^Tokens/)).toMatch(/ 0$/)
  expect(await text(ui, /No turns yet/)).toBeDefined()
  await ui.unmount()
})

test('after /resume the ledger\'s total is still where the count starts', async ($, on) => {
  const { ledger } = engine(on)
  stepper(on)
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
  await endedMidAgent($, ledger, 'resume')
  ledger.usd = 7
  await start($, 't1'); await measure($, ledger, 7.5); await done($, 't1', { usage: usage('claude-m1') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$0\.5000 .*m1/)).toBeDefined()
  expect(await text(ui, /runs Explore/)).toBeDefined()
  await ui.unmount()
})

// Claude Code empties a plugin's state once `session.end` has run for a /clear,
// writes made in that hook included, and versions start over. The kit does not:
// this store stands in for the engine's, and `swap` does what it does.
const swappable = (on: any) => {
  let all = new Map<string, { value: unknown; version: number }>()
  on('state.get', { plugin: 'cost-pane' } as any, (_: any, e: any) => ({ value: all.get(e.key) ?? { value: undefined, version: 0 } }))
  on('state.set', { plugin: 'cost-pane' } as any, (_: any, e: any) => {
    const version = all.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    all.set(e.key, { value: e.value, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } }
  })
  return {
    stored: (key: string) => (all.get(key)?.value as any)?.value,
    swap: (back?: unknown) => {
      all = new Map(back === undefined ? [] : [['cost', { value: { shape: 'cost-2', value: back }, version: 1 }]])
    },
  }
}

test('a running agent is handed over though /clear empties the state', async ($, on) => {
  const { ledger, clock } = engine(on)
  stepper(on)
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
  const state = swappable(on)
  await endedMidAgent($, ledger)
  state.swap()
  await measure($, ledger, 0.25)
  await step($, 'a', 'a1')
  await done($, 'a', { agentId: 'a1', usage: usage('claude-ag', 1000) })
  await clock.advance(HOUR)
  await start($, 't1'); await measure($, ledger, 1); await done($, 't1', { usage: usage('claude-m1') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /done Explore · asked sonnet/)).toBeDefined()
  // 1000 of the agent's 2000 came before /clear; the turn after adds 2.
  expect(await text(ui, /^\(agent\).*Explore/)).toMatch(/ 1\.0k /)
  expect(await text(ui, /^Tokens/)).toMatch(/ 1\.0k$/)
  expect(await text(ui, /\/h/)).toBe('$1.000/h · 60 min')
  expect(await text(ui, /^\$1\.000 .*m1/)).toBeDefined()
  expect(await text(ui, /m0/)).toBe(undefined)
  await ui.unmount()
})

test('a resumed value at the version the ended one stood at is not taken for it', async ($, on) => {
  const { ledger } = engine(on)
  const state = swappable(on)
  // Opened, then resumed at once: the count's one write is version 1.
  await boot($)
  await end($, 'resume')
  state.swap({
    usd: 7, tokens: { input: 2000, output: 2000, cacheRead: 0, cacheWrite: 0 },
    turns: [{ usd: 7, model: 'claude-old', tokens: 4000 }], models: {}, counted: {},
  })
  ledger.usd = 7
  await start($, 't1')
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$7\.000 .*old/)).toBeDefined()
  expect(await text(ui, /^Tokens/)).toMatch(/ 4\.0k$/)
  await ui.unmount()
})

test('what an agent resolved to is handed over /clear with it', async ($, on) => {
  const { ledger } = engine(on)
  stepper(on)
  on('agent.spawn', () => ({ model: 'claude-ag', agentId: 'a1' }))
  const state = swappable(on)
  await endedMidAgent($, ledger)
  state.swap()
  await step($, 'a', 'a1')
  const ui = await $.ui.mount(PANE as any)
  // `claude-ag` has no family: only the resolved model can vouch for it.
  expect(await text(ui, /runs Explore/)).toBe('  runs Explore · asked sonnet ✓')
  await ui.unmount()
})

test('a turn that used nothing still takes its own late cost', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 1); await done($, 't0', { usage: usage('claude-m0') })
  await start($, 't1'); await done($, 't1', { reason: 'aborted', isAborted: true })
  await measure($, ledger, 3)
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^\$1\.000 .*m0/)).toBeDefined()
  expect(await text(ui, /^\$2\.000 .*interrupted/)).toBeDefined()
  await ui.unmount()
})

test('an earlier turn completing late does not end the current one', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await start($, 't1')
  await done($, 't0', { usage: usage('claude-m0') })
  await measure($, ledger, 2)
  const ui = await $.ui.mount(PANE as any)
  // The growth waits for the running turn's row.
  expect(await text(ui, /^\$0\.0000 .*m0/)).toBeDefined()
  await done($, 't1', { usage: usage('claude-m1') })
  expect(await text(ui, /^\$2\.000 .*m1/)).toBeDefined()
  await ui.unmount()
})

test('a turn from before /clear gets no row, one begun after does', async ($, on) => {
  const { ledger } = engine(on)
  const state = swappable(on)
  await boot($)
  await start($, 't0')
  await end($, 'clear')
  state.swap()
  ledger.usd = 0
  await done($, 't0', { reason: 'aborted', isAborted: true })
  // The stand-in store draws nothing again: mount anew after each write.
  let ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /No turns yet/)).toBeDefined()
  await ui.unmount()
  await start($, 't1'); await done($, 't1', { reason: 'aborted', isAborted: true })
  ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /interrupted/)).toBeDefined()
  await ui.unmount()
})

test('what a killed process left mid-turn is closed off before the next turn', async ($, on) => {
  const { ledger } = engine(on, 4)
  const state = swappable(on)
  const spent = { input: 300, output: 200, cacheRead: 0, cacheWrite: 0 }
  state.swap({
    usd: 4, tokens: spent, turns: [{ usd: 3.5, model: 'claude-old', tokens: 9 }], models: {},
    counted: { gone: spent }, isRunning: true, pending: 0.5,
  })
  await boot($)
  expect(state.stored('cost').counted).toEqual({})
  let ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /interrupted/)).toBe('$0.5000      500 interrupted')
  await ui.unmount()
  // No turn runs: late growth belongs to the last row.
  await measure($, ledger, 4.25)
  await start($, 't1'); await measure($, ledger, 5.25); await done($, 't1', { usage: usage('claude-m1') })
  ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /interrupted/)).toBe('$0.7500      500 interrupted')
  expect(await text(ui, /^\$1\.000 .*m1/)).toBeDefined()
  await ui.unmount()
})

test('a tool call\'s note still queued at /clear does not show up after it', async ($, on) => {
  const { ledger, clock } = engine(on)
  let gate: Promise<void> | undefined
  let open = () => {}
  let finish = () => {}
  const finished = new Promise<void>(r => (finish = r))
  on('state.set', { plugin: 'cost-pane', key: 'activity' } as any, async (_: any, e: any, next: any) => {
    const held = gate
    gate = undefined
    await held
    return next(e)
  })
  const state = swappable(on)
  on('tool.call', async () => {
    await finished
    return { result: {} } as any
  })
  await boot($)
  gate = new Promise<void>(r => (open = r))
  const running = $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'u' })
  await clock.advance(1)
  // The engine empties the state as soon as `session.end` has run.
  const ending = end($, 'clear').then(() => state.swap())
  await clock.advance(1)
  open()
  await ending
  finish()
  await running
  ledger.usd = 0
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /^Tool calls/)).toBe('Tool calls 0')
  await ui.unmount()
})
