import { expect, mock, test } from 'claude-code/testing'

import { repair } from './repair'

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
