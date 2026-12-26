// The kept value comes back from a transcript anyone may have edited, or from an
// earlier version of this plugin: nothing in it is taken on trust.
import type { CostState, Tokens } from '../types'

const TURNS = 50

// A figure worth taking: finite, zero or more.
export const isAmount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const num = (n: unknown) => (isAmount(n) ? n : 0)
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const object = (x: unknown): Record<string, unknown> => (isObject(x) ? x : {})
const tokens = (x: unknown): Tokens => {
  const k = object(x)
  return { input: num(k.input), output: num(k.output), cacheRead: num(k.cacheRead), cacheWrite: num(k.cacheWrite) }
}

export const repair = (value: unknown): CostState => {
  const s = object(value)
  return {
    usd: num(s.usd),
    tokens: tokens(s.tokens),
    turns: (Array.isArray(s.turns) ? s.turns : []).filter(isObject).slice(-TURNS).map(t => ({
      usd: num(t.usd),
      model: typeof t.model === 'string' ? t.model : '?',
      tokens: num(t.tokens),
      ...(typeof t.agent === 'string' ? { agent: t.agent } : {}),
    })),
    models: Object.fromEntries(
      Object.entries(object(s.models))
        .filter(([, m]) => isObject(m))
        .map(([id, m]) => {
          const stat = object(m)
          return [id, { requests: num(stat.requests), tools: num(stat.tools), tokens: num(stat.tokens) }]
        }),
    ),
    counted: Object.fromEntries(Object.entries(object(s.counted)).map(([turn, k]) => [turn, tokens(k)])),
    ...(typeof s.isRunning === 'boolean' ? { isRunning: s.isRunning } : {}),
    ...(s.pending === undefined ? {} : { pending: num(s.pending) }),
  }
}
