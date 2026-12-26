import { describe, expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
} as const
const BAND = {
  plugin: 'cost-pane', component: 'AbovePrompt', requestId: 'cost-pane', surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 5, bodyColumns: 100, scroll: { offset: 0, bodyRows: 5 }, view: {} },
} as const

const engine = (on: any) => {
  const opened: any[] = []
  const closed: string[] = []
  mock.clock(on, { now: 3_600_000 })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 1.5 } } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', (_: any, e: any) => { opened.push(e); return { value: { isPlaced: true } } })
  on('ui.close', (_: any, e: any) => { closed.push(e.id); return { value: undefined } })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  return { opened, closed }
}
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const run = ($: any, args: string) =>
  $.command.run({ command: 'cost-pane', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } })
const colors = async (ui: any) => new Set((await ui.findAll({ type: 'Text' })).map((t: any) => t.props?.color))

describe('placement', () => {
  test('by default the side pane opens, at the engine\'s own width', async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened).toHaveLength(1)
    expect(opened[0].columns).toBe(undefined)
  })

  test('width is asked for', { options: { width: 40 } }, async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened[0].columns).toBe(40)
  })

  // A manifest `min` or `max` would stop the whole module over such a value.
  for (const [width, columns] of [[10, 24], [23.9, 24], [40.7, 40], [500, 200]] as const)
    test(`a width of ${width} is brought into range`, { options: { width } }, async ($, on) => {
      const { opened } = engine(on)
      await boot($)
      expect(opened[0].columns).toBe(columns)
    })

  for (const width of [0, -5])
    test(`a width of ${width} is left to the engine`, { options: { width } }, async ($, on) => {
      const { opened } = engine(on)
      await boot($)
      expect(opened).toHaveLength(1)
      expect(opened[0].columns).toBe(undefined)
    })

  test('band: one line, no pane', { options: { placement: 'band' } }, async ($, on) => {
    const { opened, closed } = engine(on)
    await boot($)
    expect(opened).toHaveLength(0)
    expect(closed).toEqual(['cost-pane'])
    await $.turn.start({ text: '', turnId: 'a', agentId: 'a1' })
    const ui = await $.ui.mount(BAND as any)
    expect((await ui.find({ type: 'Text' }))?.text).toBe('$1.500 · $0.0000/h · 0 tok · 1 agent running')
    expect((await ui.find({ type: 'Box' }))?.props?.paddingTop).toBe(1)
    await ui.unmount()
  })

  test('band: no blank row where only one row fits', { options: { placement: 'band' } }, async ($, on) => {
    engine(on)
    await boot($)
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, maxRows: 1, scroll: { offset: 0, bodyRows: 1 } } } as any)
    expect((await ui.find({ type: 'Box' }))?.props?.paddingTop).toBe(0)
    expect((await ui.find({ type: 'Text' }))?.text).toMatch(/^\$1\.500/)
    await ui.unmount()
  })

  test('off: nothing opens until asked; full leaves on Escape', { options: { placement: 'off' } }, async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened).toHaveLength(0)
    await run($, '')
    await run($, 'full')
    expect(opened).toHaveLength(2)
    expect(opened[0].placement).toBe(undefined)
    expect(opened[1].placement).toBe('full')
    expect(opened[1].closeOnEscape).toBe(true)
    expect((await run($, 'left')).text).toMatch(/^Usage/)
    expect(opened).toHaveLength(2)
  })
})

describe('contrast', () => {
  test('soft is greys alone', { options: { contrast: 'soft' } }, async ($, on) => {
    engine(on)
    await boot($)
    const ui = await $.ui.mount(PANE as any)
    const seen = await colors(ui)
    seen.delete(undefined)
    expect([...seen].sort()).toEqual(['inactive', 'subtle'])
    await ui.unmount()
  })

  test('by default the text is full strength', async ($, on) => {
    engine(on)
    await boot($)
    const ui = await $.ui.mount(PANE as any)
    const seen = await colors(ui)
    expect(seen.has('text')).toBe(true)
    expect(seen.has('subtle')).toBe(false)
    expect(seen.has('inactive')).toBe(false)
    await ui.unmount()
  })
})

describe('background', () => {
  test('by default the pane fills nothing', async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened[0].backgroundColor).toBe('transparent')
  })

  test('default leaves the color to Claude Code', { options: { background: 'default' } }, async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened[0].backgroundColor).toBe(undefined)
  })

  test('a stored `theme`, the old name, falls back to clear', { options: { background: 'theme' } }, async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened[0].backgroundColor).toBe('transparent')
  })

  test('solid paints, whatever the text contrast', { options: { background: 'solid', contrast: 'soft' } }, async ($, on) => {
    const { opened } = engine(on)
    await boot($)
    expect(opened[0].backgroundColor).toBe('userMessageBackground')
  })
})
