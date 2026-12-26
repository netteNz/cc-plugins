import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// The activity's writes, all counted: `gate` holds the next one, and `misses`
// makes that many miss, 64 being where `update` gives up.
const engine = (on: any) => {
  const at = { writes: 0, misses: 0, gate: undefined as Promise<void> | undefined, seen: () => {}, body: async () => {} }
  const clock = mock.clock(on, { now: 3_600_000 })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0 } } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.call', async () => {
    await at.body()
    return { result: { stdout: 'ran' } } as any
  })
  on('state.set', { plugin: 'cost-pane', key: 'activity' } as any, async (_: any, e: any, next: any) => {
    if (at.misses > 0) {
      at.misses--
      return { value: { isSet: false, version: 0 } }
    }
    at.writes++
    const { gate } = at
    at.gate = undefined
    await gate
    const r = await next(e)
    if (e.value.value.calls.length > 0) at.seen()
    return r
  })
  return { at, clock }
}
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const call = ($: any, id: string) => $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: id })
const draw = async ($: any): Promise<string[]> => {
  const ui = await $.ui.mount(PANE as any)
  const all = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text as string)
  await ui.unmount()
  return all
}

test('100 tool calls at once are all counted, in a few writes', async ($, on) => {
  const { at } = engine(on)
  await boot($)
  at.writes = 0
  await Promise.all(Array.from({ length: 100 }, (_, i) => call($, `u${i}`)))
  expect(at.writes).toBeLessThan(10)
  const all = await draw($)
  expect(all).toContain('Tool calls 100')
  // Each call's `done` landed after its `runs`.
  expect(all.filter(t => t.startsWith('done Bash'))).toHaveLength(5)
})

test('a tool does not wait for its note', async ($, on) => {
  const { at, clock } = engine(on)
  await boot($)
  let open = () => {}
  let hasRun = false
  at.gate = new Promise<void>(r => (open = r))
  at.body = async () => { hasRun = true }
  const pending = call($, 'u')
  await clock.advance(1)
  expect(hasRun).toBe(true)
  open()
  await pending
  expect(await draw($)).toContain('done Bash · ?')
})

test('a note that cannot be written leaves the result and the next note alone', async ($, on) => {
  const { at } = engine(on)
  await boot($)
  // The `runs` note is in; every try at the `done` one misses.
  const noted = new Promise<void>(r => (at.seen = r))
  at.body = async () => {
    await noted
    at.misses = 64
  }
  expect((await call($, 'u')).result).toEqual({ stdout: 'ran' })
  expect(await draw($)).toContain('runs Bash · ?')
  expect((await draw($)).filter(t => t.startsWith('fail'))).toEqual([])
  at.body = async () => {}
  await call($, 'v')
  expect(await draw($)).toContain('done Bash · ?')
  // And a `runs` note that fails costs that row alone.
  at.misses = 64
  expect((await call($, 'w')).result).toEqual({ stdout: 'ran' })
  expect(await draw($)).toContain('Tool calls 2')
})
