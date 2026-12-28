import { describe, expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cost-pane', component: 'Pane', requestId: 'cost-pane', surface: 'terminal',
  props: { title: 'Session cost', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const RULES = 'opus=sonnet, fable=opus|sonnet'
const rules = (routingRules: string, checkRouting = true) => ({ options: { routingRules, checkRouting } })

// `spawned.model` is what the next spawn resolves to; a resume keeps its id.
const engine = (on: any) => {
  const spawned = { model: 'x' }
  mock.clock(on, { now: 3_600_000 })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 0 } } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.register', () => ({ value: { command: 'cost-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.spawn', (_: any, e: any) => ({ model: spawned.model, agentId: e.resume?.agentId ?? e.tool_use_id }))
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
const spawn = ($: any, id: string, parentModel: string, model?: string, extra: object = {}) =>
  $.agent.spawn({ tool_use_id: id, prompt: 'p', description: 'd', subagentType: 'Explore', model, parentModel, ...extra } as any)
const texts = async ($: any, rows?: number) => {
  const ui = await $.ui.mount((rows ? { ...PANE, viewport: { rows, columns: 200 } } : PANE) as any)
  const all = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return all as any[]
}
const draw = async ($: any, rows?: number): Promise<string[]> => (await texts($, rows)).map(t => t.text as string)
const agentRows = async ($: any) => (await draw($)).filter(t => /^ {2}(starts|runs|done|fail) /.test(t))
const unread = async ($: any) => (await draw($)).filter(t => t.startsWith('Can\'t read'))

// [case, parent, asked, resolved, the row]
const CASES = [
  ['off policy', 'claude-opus-5-5', 'opus', 'x', '  starts Explore · should be sonnet · asked opus · no answer yet'],
  ['on policy', 'claude-opus-5-5', 'sonnet', 'x', '  starts Explore · asked sonnet · no answer yet'],
  ['one of the alternatives', 'claude-fable-5-2', 'opus', 'x', '  starts Explore · asked opus · no answer yet'],
  ['none of the alternatives', 'claude-fable-5-2', 'haiku', 'x', '  starts Explore · should be opus or sonnet · asked haiku · no answer yet'],
  ['no model asked, resolved off', 'claude-opus-5-5', undefined, 'claude-opus-5-5', '  starts Explore · should be sonnet · no answer yet'],
  ['no model asked, resolved on', 'claude-opus-5-5', undefined, 'claude-sonnet-5-6', '  starts Explore · no answer yet'],
  ['inherit', 'claude-opus-5-5', 'inherit', 'claude-opus-5-5', '  starts Explore · should be sonnet · asked inherit · no answer yet'],
  ['a dated parent', 'claude-opus-4-1-20250805', 'opus', 'x', '  starts Explore · should be sonnet · asked opus · no answer yet'],
  ['a provider\'s parent', 'us.anthropic.claude-opus-4-1-20250805-v1:0', 'opus', 'x', '  starts Explore · should be sonnet · asked opus · no answer yet'],
  ['a parent with no rule', 'claude-sonnet-5-6', 'opus', 'x', '  starts Explore · asked opus · no answer yet'],
  ['nothing names a family', 'claude-opus-5-5', undefined, 'my-deploy', '  starts Explore · no answer yet'],
] as const

describe('the routing note', () => {
  for (const [name, parent, asked, resolved, row] of CASES)
    test(name, rules(RULES), async ($, on) => {
      engine(on).model = resolved
      await boot($)
      await spawn($, 'g', parent, asked)
      expect(await agentRows($)).toEqual([row])
    })

  test('a model forced on the agent is for ✗, not a routing note', rules(RULES), async ($, on) => {
    engine(on).model = 'claude-opus-5-5'
    await boot($)
    await $.turn.start({ text: '', turnId: 'a', agentId: 'g' })
    await spawn($, 'g', 'claude-opus-5-5', 'sonnet')
    await step($, 'a', 'claude-opus-5-5', 'g')
    expect(await agentRows($)).toEqual(['  runs Explore · asked sonnet ✗'])
  })

  test('the first request beating the spawn\'s record loses nothing', rules(RULES), async ($, on) => {
    engine(on)
    await boot($)
    await $.turn.start({ text: '', turnId: 'a', agentId: 'g' })
    await step($, 'a', 'claude-opus-5-5', 'g')
    await spawn($, 'g', 'claude-opus-5-5', 'opus')
    expect(await agentRows($)).toEqual(['  runs Explore · should be sonnet · asked opus ✓'])
  })

  test('a fork is never noted: it always inherits', rules(RULES), async ($, on) => {
    engine(on).model = 'claude-opus-5-5'
    await boot($)
    await spawn($, 'g', 'claude-opus-5-5', undefined, { fork: true })
    expect(await agentRows($)).toEqual(['  starts Explore · no answer yet'])
  })

  test('a resume keeps the parent first recorded', rules(RULES), async ($, on) => {
    engine(on)
    await boot($)
    await spawn($, 'g', 'claude-opus-5-5', 'opus')
    // The parent has since switched to a model with no rule.
    await spawn($, 'again', 'claude-sonnet-5-6', 'opus', { resume: { agentId: 'g' } })
    expect(await agentRows($)).toEqual(['  starts Explore · should be sonnet · asked opus · no answer yet'])
  })

  test('a resume of an agent never recorded has no parent to judge by', rules(RULES), async ($, on) => {
    engine(on)
    await boot($)
    await spawn($, 'again', 'claude-opus-5-5', 'opus', { resume: { agentId: 'g' } })
    expect(await agentRows($)).toEqual(['  starts Explore · asked opus · no answer yet'])
  })

  test('a nested agent is judged by its direct parent', rules('opus=sonnet, sonnet=haiku'), async ($, on) => {
    engine(on)
    await boot($)
    await spawn($, 'g', 'claude-opus-5-5', 'sonnet')
    await spawn($, 'h', 'claude-sonnet-5-6', 'sonnet', { parentAgentId: 'g' })
    expect(await agentRows($)).toEqual([
      '  starts Explore · should be haiku · asked sonnet · no answer yet',
      '  starts Explore · asked sonnet · no answer yet',
    ])
  })

  test('an agent running across /clear keeps its note', rules(RULES), async ($, on) => {
    engine(on)
    await boot($)
    await $.turn.start({ text: '', turnId: 'a', agentId: 'g' })
    await spawn($, 'g', 'claude-opus-5-5', 'opus')
    await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } } as any)
    expect(await agentRows($)).toEqual(['  runs Explore · should be sonnet · asked opus · no answer yet'])
  })

  test('rules are read whatever their case, spacing and lines; a parent named twice adds up',
    rules(' Fable = Opus \n\nfable= HAIKU | opus ,'), async ($, on) => {
      engine(on)
      await boot($)
      await spawn($, 'g', 'claude-fable-5-2', 'haiku')
      await spawn($, 'h', 'claude-fable-5-2', 'sonnet')
      expect(await agentRows($)).toEqual([
        '  starts Explore · should be opus or haiku · asked sonnet · no answer yet',
        '  starts Explore · asked haiku · no answer yet',
      ])
      expect(await unread($)).toEqual([])
    })

  test('the row keeps its color', rules(RULES), async ($, on) => {
    engine(on)
    await boot($)
    await spawn($, 'g', 'claude-opus-5-5', 'sonnet')
    await spawn($, 'h', 'claude-opus-5-5', 'opus')
    const rows = (await texts($)).filter(t => t.text.startsWith('  starts'))
    expect(rows.map(t => t.text.includes('should be'))).toEqual([true, false])
    expect(rows[0].props.color).toBe(rows[1].props.color)
    expect(rows[0].props.color).not.toBe('error')
  })
})

describe('rules that cannot be read', () => {
  test('one is listed, and the others still apply', rules('sonet=x, opus=sonnet'), async ($, on) => {
    engine(on)
    await boot($)
    // Listed before any agent is.
    expect(await unread($)).toEqual(['Can\'t read routing rule: sonet=x'])
    await spawn($, 'g', 'claude-opus-5-5', 'opus')
    expect(await agentRows($)).toEqual(['  starts Explore · should be sonnet · asked opus · no answer yet'])
  })

  test('several are listed, each left out whole', rules('opus=sonnet|gpt, haiku'), async ($, on) => {
    engine(on)
    await boot($)
    await spawn($, 'g', 'claude-opus-5-5', 'opus')
    expect(await unread($)).toEqual(['Can\'t read routing rules: opus=sonnet|gpt, haiku'])
    expect(await agentRows($)).toEqual(['  starts Explore · asked opus · no answer yet'])
  })

  test('control characters are not drawn', rules('\x1b[31mson\x07et=x\u202e, \x07'), async ($, on) => {
    engine(on)
    await boot($)
    expect(await unread($)).toEqual(['Can\'t read routing rule: son et=x'])
  })

  test('the line comes out of the turns\' room', rules('sonet=x'), async ($, on) => {
    engine(on)
    await boot($)
    for (let i = 0; i < 40; i++)
      await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: `t${i}`, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-m1' } } as any)
    const all = await draw($, 40)
    // 40 rows, less 13 fixed, 6 of headings and gaps, 3 empty sections and this line.
    expect(all.slice(all.indexOf('Recent turns') + 1)).toHaveLength(17)
  })
})

describe('nothing is marked', () => {
  for (const [name, settings] of [['with the check off', rules('opus=sonnet, sonet=x', false)], ['with no rules', rules('')]] as const)
    test(name, settings, async ($, on) => {
      engine(on)
      await boot($)
      await spawn($, 'g', 'claude-opus-5-5', 'opus')
      expect(await agentRows($)).toEqual(['  starts Explore · asked opus · no answer yet'])
      expect(await unread($)).toEqual([])
    })
})
