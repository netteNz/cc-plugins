import { expect, mock, test } from 'claude-code/testing'

import { landing } from './kept'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const
const HOUR = 3_600_000

// The engine beneath: `ledger.usd` is what /cost would say.
const engine = (on: any, usd = 0) => {
  const ledger = { usd }
  const clock = mock.clock(on, { now: 100 * HOUR })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: ledger.usd } } }))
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

test('a ledger that shrinks is taken as a new one', async ($, on) => {
  const { ledger } = engine(on)
  await boot($)
  await start($, 't0'); await measure($, ledger, 5); await done($, 't0', { usage: usage('claude-m0') })
  await measure($, ledger, 0)
  await start($, 't1'); await measure($, ledger, 0.5); await done($, 't1', { usage: usage('claude-m1') })
  const ui = await $.ui.mount(PANE as any)
  expect(await text(ui, /m0/)).toBe(undefined)
  expect(await text(ui, /^\$0\.5000 .*m1/)).toBeDefined()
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
