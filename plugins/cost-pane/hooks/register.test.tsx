import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 50 }, view: {} },
} as const

test('shows answered models, spawns against what was asked, and tool calls', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0 } } }) as any)
  let answered = 'claude-opus-5-5'
  let uses: string[] = []
  on('turn.step', async function* (_, e) {
    for (const [index, id] of uses.entries()) yield { kind: 'tool', index, id, name: 'Bash' } as any
    return {
      turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: answered },
    } as any
  })
  on('agent.spawn', () => ({ model: 'x', agentId: 'a1' }))
  on('tool.call', (_, e: any) => (e.command === 'bad' ? { deny: 'no' } : { result: {} }) as any)
  const step = async (agentId?: string) => {
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-requested-9', messageCount: 1, agentId })) { /* drain */ }
  }
  await step()
  answered = 'claude-fable-5-2'
  await step()
  // A tool that starts before its step's answer arrives takes that answer's model.
  answered = 'claude-haiku-5-5'
  uses = ['early']
  await $.tool.call({ tool: 'Read', file_path: 'x', tool_use_id: 'early' } as any)
  await step()
  answered = 'claude-fable-5-2'
  uses = ['b1', 'b2']
  await step()
  // The agent's first request beats its spawn record.
  answered = 'claude-opus-5-5'
  uses = ['g1']
  await $.turn.start({ text: '', turnId: 'a', agentId: 'a1' })
  await step('a1')
  await $.agent.spawn({ tool_use_id: 'u', prompt: 'p', description: 'd', subagentType: 'Explore', model: 'sonnet', parentModel: 'claude-fable-5-2' } as any)
  await $.tool.call({ tool: 'Grep', pattern: 'x', agentId: 'a1' } as any)
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 7000, isAborted: false, turnId: 'a', agentId: 'a1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.tool.call({ tool: 'Bash', command: 'bad' })

  const ui = await $.ui.mount(PANE as any)
  for (const t of [/main: opus-5-5 → fable-5-2/, /done Explore · asked sonnet ✗/, /1 tools · 15 tok · 7s · d/, /fable-5-2 2 req 2 tools/, /done Read · haiku-5-5/, /done Bash · fable-5-2/, /fail Bash/, /Tool calls 4/])
    expect((await ui.find({ type: 'Text', text: t }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /requested-9/ }))).toBe(undefined)
  await ui.unmount()
})

test('a turn gets the cost that grew while it ran', async ($, on) => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.measure', (_, e) => ({ changed: [...e.changed] }))
  on('clock.now', () => ({ value: 0 }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0 } } }) as any)
  let total = 0
  for (const [i, c] of [1, 3].entries()) {
    await $.turn.start({ text: '', turnId: `t${i}` })
    total += c
    await $.session.measure({ context: {}, rateLimits: [], cost: { usd: total }, changed: ['cost'] } as any)
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: `t${i}`,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: `claude-m${i}` } })
  }
  const ui = await $.ui.mount(PANE as any)
  expect((await ui.find({ type: 'Text', text: /\$1\.000.*m0/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /\$3\.000.*m1/ }))?.text).toBeDefined()
  await ui.unmount()
})
