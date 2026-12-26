import { expect, mock, test } from 'claude-code/testing'

import { clean, repair } from './repair'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const
const NONE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const EMPTY = { usd: 0, tokens: NONE, turns: [], models: {}, counted: {} }

const engine = (on: any) => {
  mock.clock(on, { now: 3_600_000 })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 3 } } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.measure', (_: any, e: any) => ({ changed: [...e.changed] }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: {} }))
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
}
// The next write of `key` lands as `value`: how a damaged one comes to stand.
const damage = (on: any, key: string) => {
  const at = { value: undefined as unknown }
  on('state.set', { plugin: 'cost-pane', key } as any, (_: any, e: any, next: any) => {
    const { value } = at
    at.value = undefined
    return next(value === undefined ? e : { ...e, value: { shape: e.value.shape, value } })
  })
  return at
}
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const texts = async (ui: any): Promise<string[]> => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text as string)

test('repair makes a well-formed cost value from anything', () => {
  for (const bad of [undefined, null, 'x', 7, [], {}, { tokens: 'x', turns: {}, models: [], counted: null }])
    expect(repair(bad)).toEqual(EMPTY)
  expect(
    repair({
      usd: '3',
      tokens: { input: -1, output: Number.NaN, cacheRead: Number.POSITIVE_INFINITY, cacheWrite: 2 },
      turns: [null, { usd: '1', tokens: 2 }],
      models: { a: null, b: { requests: 1, tools: '2' } },
      counted: { t: null },
      pending: '2',
      isRunning: 'yes',
      extra: 1,
    }),
  ).toEqual({
    usd: 0,
    tokens: { ...NONE, cacheWrite: 2 },
    turns: [{ usd: 0, model: '?', tokens: 2 }],
    models: { b: { requests: 1, tools: 0, tokens: 0 } },
    counted: { t: NONE },
    pending: 0,
  })
  const turns = Array.from({ length: 60 }, (_, i) => ({ usd: i, model: 'm', tokens: 1, agent: 'a' }))
  expect(repair({ turns, isRunning: true }).turns).toEqual(turns.slice(-50))
  expect(repair({ turns, isRunning: true }).isRunning).toBe(true)
})

const BAD: Record<string, unknown> = {
  'nothing in it': {},
  'a null turn': { turns: [null] },
  'a turn with no model': { turns: [{ usd: 1, tokens: 2 }] },
  'a null model': { models: { 'claude-m0': null } },
  'a total that is text': { usd: '3', tokens: { input: '1' } },
}
for (const [name, value] of Object.entries(BAD))
  test(`a kept value with ${name} still draws and counts`, async ($, on) => {
    engine(on)
    const stored = damage(on, 'cost')
    stored.value = value
    await boot($)
    const ui = await $.ui.mount(PANE as any)
    expect((await texts(ui)).includes('Recent turns')).toBe(true)
    await $.turn.start({ text: '', turnId: 't' })
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 't',
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-new' } })
    expect((await texts(ui)).some(t => / 2 new$/.test(t))).toBe(true)
    await ui.unmount()
  })

// What the engine refuses a whole drawing over, and what turns text round.
const UNFIT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

test('clean leaves one line of plain text', () => {
  expect(clean('\u001b[31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('red link')
  expect(clean(' a\n\tb\r\u0000c\u007fd\u009fe\u202ef\u2066g ')).toBe('a b c d e f g')
  expect(clean('sonnet[1m] 漢字 👨‍👩‍👧')).toBe('sonnet[1m] 漢字 👨‍👩‍👧')
})

test('names with control characters are cleaned and capped as they are heard', async ($, on) => {
  engine(on)
  let kept: any
  on('state.set', { plugin: 'cost-pane', key: 'activity' } as any, (_: any, e: any, next: any) => {
    kept = e.value.value
    return next(e)
  })
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-\u202em0' } } as any
  })
  await boot($)
  await $.turn.start({ text: '', turnId: 'a', agentId: 'a1' })
  for await (const _ of $.turn.step({ turnId: 'a', index: 0, model: 'x', messageCount: 1, agentId: 'a1' })) { /* drain */ }
  await $.agent.spawn({ tool_use_id: 'u', prompt: 'p', description: 'two\nlines\u0007' + 'z'.repeat(500), subagentType: 'Ex\u001b[31mplore', model: 'sonnet\r', parentModel: 'x' } as any)
  await $.tool.call({ tool: 'Ba\u0000sh', tool_use_id: 't1', agentId: 'a1' } as any)
  expect(kept.loops.a1.task).toBe('two lines ' + 'z'.repeat(190))
  expect([kept.loops.a1.type, kept.loops.a1.asked, kept.loops.a1.model, kept.calls[0].tool]).toEqual(['Explore', 'sonnet', 'claude- m0', 'Ba sh'])
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 'a', agentId: 'a1' })
  const ui = await $.ui.mount(PANE as any)
  const all = await texts(ui)
  expect(all.some(t => /done Explore · asked sonnet/.test(t))).toBe(true)
  expect(all.filter(t => UNFIT.test(t))).toEqual([])
  await ui.unmount()
})

test('names an earlier version saved are cleaned where they are drawn', async ($, on) => {
  engine(on)
  const cost = damage(on, 'cost')
  const activity = damage(on, 'activity')
  cost.value = {
    ...EMPTY,
    turns: [{ usd: 1, model: 'claude-\u001bold', tokens: 2, agent: 'Ex\u0000plore' }],
    models: { 'claude-\u0007m0': { requests: 1, tools: 0, tokens: 2 }, 'claude- m0': { requests: 1, tools: 0, tokens: 3 } },
  }
  await boot($)
  activity.value = {
    loops: { a1: { type: 'a\nb', asked: 'c\u0007d', model: 'claude-\u0007m0', task: 'e\u007ff', status: 'runs' } },
    changes: [{ loop: 'a1', from: 'claude-\u0000x', to: 'claude-\u009fy' }],
    calls: [{ id: 't', tool: 'Ba\u0000sh', loop: 'a1', model: 'claude-\u0007m0', status: 'done' }],
    callCount: 1,
    since: { at: 0, usd: 0 },
  }
  await $.turn.start({ text: '', turnId: 'a', agentId: 'a2' })
  const ui = await $.ui.mount(PANE as any)
  const all = await texts(ui)
  // Two ids that clean to one are one model.
  expect(all.includes(' m0 2 req 0 tools 5')).toBe(true)
  expect(all.some(t => /done Ba sh/.test(t))).toBe(true)
  expect(all.filter(t => UNFIT.test(t))).toEqual([])
  await ui.unmount()
})
