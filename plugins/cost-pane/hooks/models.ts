// Model names as the API, the providers and an Agent call spell them.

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
