// Model names as the API, the providers and an Agent call spell them.
import { label } from './repair'

// Bedrock's `us.anthropic.` and the like.
const PROVIDER = /^(?:[a-z-]+\.)?anthropic\./
// A family standing as a word of its own: `opusplan` is none.
const FAMILY = /(?:^|[^a-z0-9])(opus|sonnet|haiku|fable)(?![a-z0-9])/

// An ARN holds the account id: only what follows it can be a name.
const resource = (m: string) =>
  !m.startsWith('arn:') ? m : m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m.split(':').slice(5).join(':')

// A name as a row shows it.
export const short = (m: string) => resource(m).replace(PROVIDER, '').replace(/^claude-/, '')

// One model, however its provider dresses the id.
const bare = (m: string) =>
  resource(m.toLowerCase())
    .replace(/\[[^\]]*\]/g, '')
    .replace(PROVIDER, '')
    .replace(/(?:-v\d+:\d+|-v1)$/, '')
    .replace(/@.*$/, '')
    .replace(/-(?:\d{8}|latest)$/, '')

const familyOf = (m: string | undefined) => (m ? FAMILY.exec(bare(m))?.[1] : undefined)

// `opus=sonnet`, `fable=opus|sonnet`: a parent's family, then those its subagents may be.
const ONE = '(?:opus|sonnet|haiku|fable)'
const RULE = new RegExp(`^(${ONE})\\s*=\\s*(${ONE}(?:\\s*\\|\\s*${ONE})*)$`)
export type Routing = { allowed: Record<string, string[]>; unread: string[] }

// An entry that does not fit is left out whole, and kept to be shown.
export const routingOf = (value: unknown): Routing => {
  const routing: Routing = { allowed: {}, unread: [] }
  for (const entry of typeof value === 'string' ? value.split(/[,\n]/).map(e => e.trim()) : []) {
    const [, parent, names] = RULE.exec(entry.toLowerCase()) ?? []
    if (parent && names) {
      routing.allowed[parent] = [...new Set([...(routing.allowed[parent] ?? []), ...names.split('|').map(n => n.trim())])]
    } else if (label(entry)) routing.unread.push(label(entry))
  }
  return routing
}

// The parent's rule and whether the choice keeps it; undefined where nothing can
// tell. What answered plays no part: a model forced on the agent is what ✗ is for.
export const judge = (
  { allowed }: Routing,
  parent: string | undefined,
  asked: string | undefined,
  resolved: string | undefined,
) => {
  const rule = allowed[familyOf(parent) ?? '']
  // `inherit` and `opusplan` name no family: what the spawn resolved to stands.
  const chosen = familyOf(asked) ?? familyOf(resolved)
  return rule && chosen ? { rule, isMatch: rule.includes(chosen) } : undefined
}

// The families a subagent should have been, where the choice breaks the rule.
export const shouldBe = (...args: Parameters<typeof judge>) => {
  const verdict = judge(...args)
  return verdict && !verdict.isMatch ? verdict.rule : undefined
}

// Whether what answered is what the Agent call asked for. `false` only where a
// mismatch is certain; undefined where nothing was asked or nothing can tell.
export const asAsked = (asked: string | undefined, ran: string, resolved: string | undefined) => {
  if (!asked || asked === 'inherit') return undefined
  const want = bare(asked)
  const got = bare(ran)
  const family = FAMILY.exec(want)?.[1]
  const answered = FAMILY.exec(got)?.[1]
  // Families first: a model forced on every agent is also what the spawn resolved to.
  if (family && answered) {
    if (family !== answered) return false
    // A versioned id asks for that version, not for any of its family.
    return /^claude-.*\d/.test(want) ? want === got : true
  }
  return resolved && bare(resolved) === got ? true : undefined
}
