import { describe, expect, mock, test } from 'claude-code/testing'

import { routingOf } from './models'
import { keyOf } from './tally'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const RULES = 'opus=sonnet, fable=opus|sonnet'
const KEY = 'routing:fable=opus|sonnet,opus=sonnet'
const on_ = (routingRules = RULES, checkRouting = true) => ({ options: { tallyRouting: true, routingRules, checkRouting } })
const OPUS = 'claude-opus-5-5'

// The engine beneath. `store` stands in for the plugin's own, versions and all:
// `races` makes that many writes lose to another session's, `isDown` rejects
// every call and `isHung` never answers one.
const engine = (on: any, entries: Record<string, unknown> = {}, spawned?: (at: { context: number | undefined }) => string) => {
  const at = {
    context: 1000 as number | undefined, isUsageDown: false, usageCalls: 0,
    storeCalls: 0, races: 0, isDown: false, isHung: false,
    gate: undefined as Promise<void> | undefined,
  }
  const store = new Map(Object.entries(entries).map(([k, value]) => [k, { value, version: 1 }]))
  const never = new Promise<never>(() => {})
  const clock = mock.clock(on, { now: 3_600_000 })
  on('store.get', async (_: any, e: any) => {
    at.storeCalls++
    if (at.isHung) await never
    if (at.isDown) return { deny: 'down' }
    const held = store.get(e.key)
    return { value: held?.value, version: held?.version ?? 0 }
  })
  on('store.set', async (_: any, e: any) => {
    at.storeCalls++
    if (at.isHung) await never
    await at.gate
    if (at.isDown) return { deny: 'down' }
    const held = store.get(e.key)
    const version = held?.version ?? 0
    if (at.races > 0) {
      at.races--
      const theirs: any = held?.value ?? {}
      const had = theirs['200k+'] ?? { matched: 0, total: 0 }
      store.set(e.key, { value: { ...theirs, '200k+': { matched: had.matched + 1, total: had.total + 1 } }, version: version + 1 })
      return { value: { isSet: false, version: version + 1 } }
    }
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    store.set(e.key, { value: e.value, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } }
  })
  on('session.usage', () => {
    at.usageCalls++
    if (at.isUsageDown) return { deny: 'down' }
    const context = at.context === undefined ? { window: 200_000 } : { window: 200_000, tokens: at.context }
    return { value: { startedAt: 0, context, rateLimits: [], cost: { usd: 0 } } }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.spawn', (_: any, e: any) =>
    e.description === 'deny' ? { deny: 'no' } : { model: spawned?.(at) ?? 'x', agentId: e.resume?.agentId ?? e.tool_use_id })
  const stored = (key = KEY) => store.get(key)?.value
  return { at, clock, store, stored }
}
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
let ids = 0
// An opus parent asking for `model`: `sonnet` matches, `opus` misses.
const spawn = ($: any, model?: string, extra: object = {}) =>
  $.agent.spawn({ tool_use_id: `g${ids++}`, prompt: 'p', description: 'd', subagentType: 'Explore', model, parentModel: OPUS, ...extra } as any)
const draw = async ($: any, rows?: number, bodyColumns = 100): Promise<string[]> => {
  const pane = { ...PANE, props: { ...PANE.props, bodyColumns } }
  const ui = await $.ui.mount((rows ? { ...pane, viewport: { rows, columns: 200 } } : pane) as any)
  const all = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text as string)
  await ui.unmount()
  return all
}
// The section's rows, or undefined where there is no section.
const section = (all: string[]) => {
  const from = all.indexOf('Routing matched')
  return from < 0 ? undefined : all.slice(from + 1, all.indexOf('Model changes') - 1)
}
const shown = async ($: any) => section(await draw($))

describe('nothing is tallied', () => {
  for (const [name, settings] of [
    ['by default', { options: { routingRules: RULES } }],
    ['with no rules', on_('')],
    ['with no rule that can be read', on_('sonet=x')],
    ['with the check off', on_(RULES, false)],
  ] as const)
    test(name, settings, async ($, on) => {
      const { at, clock } = engine(on)
      await boot($)
      const before = at.usageCalls
      await spawn($, 'sonnet')
      await clock.advance(0)
      expect(at.usageCalls).toBe(before)
      expect(await shown($)).toBe(undefined)
      expect(at.storeCalls).toBe(0)
    })
})

test('a match, a miss and a pick with no model named are counted', on_(), async ($, on) => {
  const { clock, stored } = engine(on)
  await boot($)
  expect(await shown($)).toEqual(['  None yet.'])
  await spawn($, 'sonnet')
  await spawn($, 'opus')
  // Nothing asked: what it resolved to, `x`, names no family.
  await spawn($)
  await spawn($, undefined, { parentModel: 'claude-fable-5-2', model: 'inherit' })
  await clock.advance(0)
  expect(stored()).toEqual({ '<50k': { matched: 1, total: 2 } })
  const all = await draw($)
  expect(section(all)).toEqual([
    '  this session   1 of 2',
    '  all sessions   1 of 2 (50%)',
    '  by context     <50k 1/2',
  ])
  // After the agents, ahead of the model changes, a gap on each side.
  expect(all[all.indexOf('Routing matched') - 1]).toBe(' ')
  expect(all.findIndex(t => t.startsWith('  starts'))).toBeLessThan(all.indexOf('Routing matched'))
  expect(all[all.indexOf('Model changes') - 1]).toBe(' ')
})

test('no model named is judged by what the spawn resolved to', on_(), async ($, on) => {
  const { clock, stored } = engine(on, {}, () => 'claude-sonnet-5-6')
  await boot($)
  await spawn($)
  await clock.advance(0)
  expect(stored()).toEqual({ '<50k': { matched: 1, total: 1 } })
})

describe('not counted', () => {
  for (const [name, model, extra] of [
    ['a nested agent', 'sonnet', { parentAgentId: 'p' }],
    ['a fork', 'sonnet', { fork: true }],
    ['a resume', 'sonnet', { resume: { agentId: 'r' } }],
    ['a workflow agent', 'sonnet', { workflow: { runId: 'w' } }],
    ['a denied spawn', 'sonnet', { description: 'deny' }],
    ['a parent with no rule', 'sonnet', { parentModel: 'claude-haiku-5-5' }],
    ['a pick with no family', 'inherit', {}],
  ] as const)
    test(name, on_(), async ($, on) => {
      const { at, clock } = engine(on)
      await boot($)
      await spawn($, model, extra)
      await clock.advance(0)
      expect(at.storeCalls).toBe(0)
      expect(await shown($)).toEqual(['  None yet.'])
    })
})

test('a narrow pane carries the context counts over, and cuts none', on_(), async ($, on) => {
  engine(on, {
    [KEY]: {
      '<50k': { matched: 20, total: 21 }, '50-100k': { matched: 12, total: 14 },
      '100-200k': { matched: 6, total: 8 }, '200k+': { matched: 3, total: 5 },
    },
  })
  await boot($)
  const rows = async (columns: number) => section(await draw($, undefined, columns))?.slice(2)
  const whole = '  by context     <50k 20/21 · 50-100k 12/14 · 100-200k 6/8 · 200k+ 3/5'
  expect(await rows(whole.length)).toEqual([whole])
  expect(await rows(whole.length - 1)).toEqual([
    '  by context     <50k 20/21 · 50-100k 12/14 · 100-200k 6/8',
    '                 200k+ 3/5',
  ])
  expect(await rows(34)).toEqual([
    '  by context     <50k 20/21',
    '                 50-100k 12/14',
    '                 100-200k 6/8',
    '                 200k+ 3/5',
  ])
})

test('each bucket takes its lower edge', on_(), async ($, on) => {
  const { at, clock, stored } = engine(on)
  await boot($)
  for (const tokens of [0, 49_999, 50_000, 99_999, 100_000, 199_999, 200_000, undefined, -1]) {
    at.context = tokens
    await spawn($, tokens === 0 ? 'opus' : 'sonnet')
  }
  await clock.advance(0)
  expect(stored()).toEqual({
    '<50k': { matched: 1, total: 2 },
    '50-100k': { matched: 2, total: 2 },
    '100-200k': { matched: 2, total: 2 },
    '200k+': { matched: 1, total: 1 },
    unknown: { matched: 2, total: 2 },
  })
  expect((await shown($))?.[2]).toBe('  by context     <50k 1/2 · 50-100k 2/2 · 100-200k 2/2 · 200k+ 1/1 · unknown 2/2')
})

test('the context is read before the spawn', on_(), async ($, on) => {
  // The context has grown by the time the spawn answers.
  const { clock, stored } = engine(on, {}, at => {
    at.context = 150_000
    return 'x'
  })
  await boot($)
  await spawn($, 'sonnet')
  await clock.advance(0)
  expect(stored()).toEqual({ '<50k': { matched: 1, total: 1 } })
})

test('a usage that fails leaves the spawn alone, and the context unknown', on_(), async ($, on) => {
  const { at, clock, stored } = engine(on)
  await boot($)
  at.isUsageDown = true
  expect(await $.agent.spawn({ tool_use_id: 'u', prompt: 'p', description: 'd', subagentType: 'Explore', model: 'sonnet', parentModel: OPUS } as any))
    .toEqual({ model: 'x', agentId: 'u' })
  await clock.advance(0)
  expect(stored()).toEqual({ unknown: { matched: 1, total: 1 } })
})

describe('one key for one rule set', () => {
  const key = (rules: string) => keyOf(routingOf(rules).allowed)
  test('spelling, order and repeats do not split it', async () => {
    expect(key(RULES)).toBe(KEY)
    expect(key(' FABLE = Sonnet|opus \n opus=sonnet, fable=opus, bad')).toBe(KEY)
    expect(key('opus=sonnet')).toBe('routing:opus=sonnet')
    expect(key('opus=haiku')).not.toBe(key('opus=sonnet'))
  })
  test('another rule set keeps its own total', on_('opus=sonnet'), async ($, on) => {
    const { clock, stored } = engine(on, { [KEY]: { '<50k': { matched: 9, total: 9 } } })
    await boot($)
    await spawn($, 'opus')
    await clock.advance(0)
    expect(stored()).toEqual({ '<50k': { matched: 9, total: 9 } })
    expect(stored('routing:opus=sonnet')).toEqual({ '<50k': { matched: 0, total: 1 } })
  })
})

test('a write that loses to another session is made again, over theirs', on_(), async ($, on) => {
  const { at, clock, stored } = engine(on)
  await boot($)
  at.races = 3
  await spawn($, 'sonnet')
  await clock.advance(0)
  expect(stored()).toEqual({ '<50k': { matched: 1, total: 1 }, '200k+': { matched: 3, total: 3 } })
})

test('a burst of spawns is counted in full', on_(), async ($, on) => {
  const { clock, stored } = engine(on)
  await boot($)
  await Promise.all(Array.from({ length: 30 }, (_, i) => spawn($, i % 3 ? 'sonnet' : 'opus')))
  await clock.advance(0)
  expect(stored()).toEqual({ '<50k': { matched: 20, total: 30 } })
  expect((await shown($))?.[0]).toBe('  this session   20 of 30')
})

test('a drawing already up is drawn again once the store has the count', on_(), async ($, on) => {
  const { at, clock } = engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE as any)
  // The session's count is in, and drawn, before the store's write lands.
  let open = () => {}
  at.gate = new Promise<void>(r => (open = r))
  await spawn($, 'sonnet')
  await clock.advance(0)
  expect(await ui.find({ type: 'Text', text: /all sessions/ })).toBe(undefined)
  open()
  await clock.advance(0)
  expect((await ui.find({ type: 'Text', text: /all sessions/ }))?.text).toBe('  all sessions   1 of 1 (100%)')
  await ui.unmount()
})

test('a store that rejects leaves the spawn and the session\'s count', on_(), async ($, on) => {
  const { at, clock } = engine(on)
  await boot($)
  at.isDown = true
  expect((await spawn($, 'sonnet')).agentId).toBeDefined()
  await clock.advance(0)
  expect(await shown($)).toEqual(['  this session   1 of 1'])
  // Back up: the next one is written.
  at.isDown = false
  await spawn($, 'opus')
  await clock.advance(0)
  expect(await shown($)).toEqual(['  this session   1 of 2', '  all sessions   0 of 1 (0%)', '  by context     <50k 0/1'])
})

test('a store that never answers holds up neither the spawn, the count nor the pane', on_(), async ($, on) => {
  const { at, clock } = engine(on)
  await boot($)
  at.isHung = true
  await spawn($, 'sonnet')
  await spawn($, 'opus')
  // Turns go through the same chain as the count.
  await $.turn.start({ text: '', turnId: 't' } as any)
  const drawn = draw($)
  await clock.advance(1000)
  expect(section(await drawn)).toEqual(['  this session   1 of 2'])
})

test('damaged stored values are left out', on_(), async ($, on) => {
  engine(on, {
    [KEY]: {
      '<50k': { matched: 5, total: 3 },
      '50-100k': 'x',
      '100-200k': { matched: '1', total: 2 },
      '200k+': { matched: 1, total: 2 },
      unknown: { matched: -1, total: 1.5 },
      '\x1b[31m': { matched: 1, total: 1 },
    },
  })
  await boot($)
  expect(await shown($)).toEqual(['  this session   0 of 0', '  all sessions   1 of 2 (50%)', '  by context     200k+ 1/2'])
})

test('the percent rounds down', on_(), async ($, on) => {
  engine(on, { [KEY]: { '<50k': { matched: 199, total: 200 } } })
  await boot($)
  expect((await shown($))?.[1]).toBe('  all sessions   199 of 200 (99%)')
})

test('/clear starts the session over and keeps the all-sessions total', on_(), async ($, on) => {
  const { clock, stored } = engine(on)
  await boot($)
  await spawn($, 'opus')
  await clock.advance(0)
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } } as any)
  expect((await shown($))?.slice(0, 2)).toEqual(['  this session   0 of 0', '  all sessions   0 of 1 (0%)'])
  // Before the count has begun again: held aside, then folded in.
  await spawn($, 'sonnet')
  await clock.advance(0)
  expect((await shown($))?.[0]).toBe('  this session   1 of 1')
  await $.turn.start({ text: '', turnId: 't' } as any)
  expect((await shown($))?.slice(0, 2)).toEqual(['  this session   1 of 1', '  all sessions   1 of 2 (50%)'])
  expect(stored()).toEqual({ '<50k': { matched: 1, total: 2 } })
})

// The kit cannot raise the engine's restore: the kept value is read as `back`
// until the plugin writes its own.
for (const [name, routing, row] of [
  ['a kept count comes back and is added to', { matched: 4, total: 5 }, '  this session   5 of 6'],
  ['a damaged kept count is dropped', { matched: 6, total: 5 }, '  this session   1 of 1'],
] as const)
  test(name, on_(), async ($, on) => {
    let back: unknown = { usd: 0, turns: [], models: {}, counted: {}, routing }
    on('state.get', { plugin: 'cost-pane', key: 'cost' } as any, async (_: any, e: any, next: any) => {
      const { value: r }: any = await next(e)
      return { value: back === undefined ? r : { ...r, value: { shape: 'cost-2', value: back } } }
    })
    on('state.set', { plugin: 'cost-pane', key: 'cost' } as any, (_: any, e: any, next: any) => {
      back = undefined
      return next(e)
    })
    engine(on)
    await boot($)
    await spawn($, 'sonnet')
    expect((await shown($))?.[0]).toBe(row)
  })

test('the section comes out of the turns\' room', on_(), async ($, on) => {
  const { store } = engine(on)
  await boot($)
  for (let i = 0; i < 40; i++)
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: `t${i}`, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-m1' } } as any)
  const turns = async () => {
    const all = await draw($, 40)
    return all.slice(all.indexOf('Recent turns') + 1).length
  }
  // 40 rows, less 13 fixed, 6 of headings and gaps and 3 empty sections: 18.
  // Less the section's gap, heading and one row.
  expect(await turns()).toBe(15)
  store.set(KEY, { value: { '<50k': { matched: 1, total: 1 } }, version: 1 })
  expect(await turns()).toBe(13)
})
