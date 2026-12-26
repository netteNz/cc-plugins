import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

// `spawned.model` is what the next spawn resolves to; each step answers as the
// model it was asked for.
const engine = (on: any) => {
  const spawned = { model: 'x' }
  mock.clock(on, { now: 3_600_000 })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0 } } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.spawn', (_: any, e: any) => ({ model: spawned.model, agentId: e.tool_use_id }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn',
      usage: { input_tokens: 500, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: e.model } } as any
  })
  return spawned
}
const boot = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const step = async ($: any, turnId: string, model: string, agentId?: string) => {
  for await (const _ of $.turn.step({ turnId, index: 0, model, messageCount: 1, agentId })) { /* drain */ }
}
const spawn = ($: any, id: string, subagentType: string, model?: string) =>
  $.agent.spawn({ tool_use_id: id, prompt: 'p', description: 'd', subagentType, model, parentModel: 'x' } as any)
const done = ($: any, turnId: string, extra: object = {}) =>
  $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId, ...extra })
const draw = async ($: any, rows?: number): Promise<string[]> => {
  const ui = await $.ui.mount((rows ? { ...PANE, viewport: { rows, columns: 200 } } : PANE) as any)
  const all = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text as string)
  await ui.unmount()
  return all
}
const between = (all: string[], from: string, to: string) => all.slice(all.indexOf(from) + 1, all.indexOf(to))

test('models past the sixth and agents past the eighth are counted, not dropped', async ($, on) => {
  engine(on)
  await boot($)
  await $.turn.start({ text: '', turnId: 't' })
  for (let i = 1; i <= 8; i++) await step($, 't', `claude-m${i}`)
  for (let i = 0; i < 20; i++) await done($, `old${i}`, { usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-m1' } })
  // Oldest first, and the newest eight are shown: two on a listed model, one on
  // a model past the sixth, one with no answer yet.
  const on1 = ['claude-m1', 'claude-m1', 'claude-m1', 'claude-m1', 'claude-m1', 'claude-m1', 'claude-m1', 'claude-m1', 'claude-m7', undefined]
  for (const [i, model] of on1.entries()) {
    await $.turn.start({ text: '', turnId: `a${i}`, agentId: `g${i}` })
    await spawn($, `g${i}`, `T${i}`)
    if (model) await step($, `a${i}`, model, `g${i}`)
  }
  const all = await draw($, 60)
  const rows = between(all, 'Models that answered', 'Model changes').filter(t => !t.startsWith('       '))
  expect(rows.filter(t => / req /.test(t)).map(t => t.split(' ')[0])).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
  expect(rows.slice(rows.indexOf('+2 more models · 3.0k tok'))).toEqual([
    '+2 more models · 3.0k tok',
    'Other agents',
    '  runs T9 · no answer yet',
    '  runs T8 · m7',
    '+2 more agents',
    ' ',
  ])
  // The three lines added come out of the turns' room.
  expect(all.slice(all.indexOf('Recent turns') + 1)).toHaveLength(11)
})

// [asked, what the spawn resolved to, what answered, the mark]
const ARN = 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4-5-20250929-v1:0'
const MARKS = [
  // Another model forced on the agent: certain, whatever it resolved to.
  ['sonnet', 'claude-opus-5-5', 'claude-opus-5-5', ' ✗'],
  ['claude-sonnet-4-5', 'x', 'claude-sonnet-5-6', ' ✗'],
  ['claude-sonnet-4-5', 'x', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', ' ✓'],
  ['us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'x', 'claude-sonnet-4-5@20250929', ' ✓'],
  ['claude-sonnet-4-5', 'x', ARN, ' ✓'],
  ['haiku[1m]', 'x', 'claude-haiku-5-5', ' ✓'],
  ['sonnet', 'my-deploy', 'my-deploy', ' ✓'],
  ['sonnet', 'x', 'my-deploy', ''],
  ['opusplan', 'claude-sonnet-5-6', 'claude-sonnet-5-6', ' ✓'],
  ['opusplan', 'x', 'claude-sonnet-5-6', ''],
  ['inherit', 'claude-opus-5-5', 'claude-opus-5-5', ''],
] as const
for (const [asked, resolved, ran, mark] of MARKS)
  test(`asked ${asked}, resolved ${resolved}, ran ${ran}: ${mark.trim() || 'no mark'}`, async ($, on) => {
    const spawned = engine(on)
    spawned.model = resolved
    await boot($)
    await $.turn.start({ text: '', turnId: 'a', agentId: 'g' })
    await spawn($, 'g', 'Explore', asked)
    await step($, 'a', ran, 'g')
    const row = (await draw($)).find(t => t.startsWith('  runs Explore'))
    expect(row?.replace(/^.* asked [^ ]+/, '')).toBe(mark)
  })

test('provider prefixes and ARNs are left off every row, and the account with them', async ($, on) => {
  engine(on)
  on('tool.call', () => ({ result: {} }) as any)
  await boot($)
  await $.turn.start({ text: '', turnId: 't' })
  await step($, 't', 'eu.anthropic.claude-opus-5-5')
  await step($, 't', ARN)
  await step($, 't', 'arn:aws:bedrock:us-east-1:123456789012:custom-model')
  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'u' })
  await done($, 't', { usage: { input_tokens: 500, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: ARN } })
  await $.turn.start({ text: '', turnId: 'a', agentId: 'g' })
  await spawn($, 'g', 'Explore', ARN)
  const all = await draw($)
  expect(all.filter(t => /123456789012|anthropic|arn:/.test(t))).toEqual([])
  expect(all).toContain('opus-5-5 1 req 0 tools 1.0k')
  expect(all).toContain('sonnet-4-5-20250929-v1:0 1 req 0 tools 1.0k')
  expect(all).toContain('custom-model 1 req 0 tools 1.0k')
})

for (const [reason, why] of [['aborted', 'interrupted'], ['error', 'error'], ['refusal', 'refused']] as const)
  test(`a turn with no usage that ends in ${reason} is labelled ${why}`, async ($, on) => {
    engine(on)
    await boot($)
    await $.turn.start({ text: '', turnId: 't' })
    await step($, 't', 'claude-m0')
    await done($, 't', { reason, isAborted: reason === 'aborted' })
    const all = await draw($)
    expect(all.at(-1)).toBe(`$0.0000     1.0k ${why}`)
  })

test('an agent spawned and not yet started is not shown as done', async ($, on) => {
  engine(on)
  await boot($)
  await spawn($, 'g', 'Explore')
  const all = await draw($)
  expect(all).toContain('  starts Explore · no answer yet')
  expect(all).toContain('       starting · d')
})
