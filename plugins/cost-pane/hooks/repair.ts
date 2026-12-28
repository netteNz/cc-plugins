// The kept value comes back from a transcript anyone may have edited, or from an
// earlier version of this plugin: nothing in it is taken on trust.
import type { ActivityState, Count, CostState, Loop, ModelStat, Tokens } from '../types'

const TURNS = 50
const LONGEST = 200

// The engine refuses a whole drawing over one control character in its text.
// Escape sequences go; other controls, and what turns text round, become spaces.
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[@-_]/g
const UNFIT = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g
export const clean = (text: string) => text.replace(ESCAPES, '').replace(UNFIT, ' ').replace(/ {2,}/g, ' ').trim()
// A name as it is stored: clean, and no longer than a row could want. A cut
// through a surrogate pair drops the half left over.
export const label = (x: unknown) =>
  typeof x === 'string' ? clean(x).slice(0, LONGEST).replace(/[\ud800-\udbff]$/, '') : ''

// A figure worth taking: finite, zero or more.
export const isAmount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const num = (n: unknown) => (isAmount(n) ? n : 0)
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
export const object = (x: unknown): Record<string, unknown> => (isObject(x) ? x : {})
const isWhole = (n: unknown): n is number => isAmount(n) && Number.isInteger(n)
// A tally that cannot be is dropped whole, never mended into one that looks real.
export const countOf = (x: unknown): Count | undefined => {
  const { matched, total } = object(x)
  return isWhole(matched) && isWhole(total) && matched <= total ? { matched, total } : undefined
}
const tokens = (x: unknown): Tokens => {
  const k = object(x)
  return { input: num(k.input), output: num(k.output), cacheRead: num(k.cacheRead), cacheWrite: num(k.cacheWrite) }
}

// Ids that clean to the same name count as one.
const stats = (x: unknown) => {
  const all: Record<string, ModelStat> = {}
  for (const [id, m] of Object.entries(object(x))) {
    if (!isObject(m)) continue
    const name = label(id) || '?'
    const had = all[name] ?? { requests: 0, tools: 0, tokens: 0 }
    all[name] = { requests: had.requests + num(m.requests), tools: had.tools + num(m.tools), tokens: had.tokens + num(m.tokens) }
  }
  return all
}

export const repair = (value: unknown): CostState => {
  const s = object(value)
  const routing = countOf(s.routing)
  return {
    usd: num(s.usd),
    tokens: tokens(s.tokens),
    turns: (Array.isArray(s.turns) ? s.turns : []).filter(isObject).slice(-TURNS).map(t => ({
      usd: num(t.usd),
      model: label(t.model) || '?',
      tokens: num(t.tokens),
      ...(label(t.agent) ? { agent: label(t.agent) } : {}),
    })),
    models: stats(s.models),
    counted: Object.fromEntries(Object.entries(object(s.counted)).map(([turn, k]) => [turn, tokens(k)])),
    ...(typeof s.isRunning === 'boolean' ? { isRunning: s.isRunning } : {}),
    ...(s.pending === undefined ? {} : { pending: num(s.pending) }),
    ...(routing ? { routing } : {}),
  }
}

const maybe = (name: string | undefined) => (name === undefined ? undefined : label(name))
const loop = (l: Loop): Loop => ({ ...l, type: label(l.type) || 'agent', asked: maybe(l.asked), resolved: maybe(l.resolved), parent: maybe(l.parent), model: maybe(l.model), task: maybe(l.task) })

// The activity value survives a reload, so what an earlier version stored under
// these names is cleaned again where it is drawn.
export const tidy = (a: ActivityState): ActivityState => ({
  ...a,
  loops: Object.fromEntries(Object.entries(a.loops).map(([id, l]) => [id, loop(l)])),
  changes: a.changes.map(c => ({ ...c, from: maybe(c.from), to: label(c.to) })),
  calls: a.calls.map(c => ({ ...c, tool: label(c.tool), model: label(c.model) })),
})
