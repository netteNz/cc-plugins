// How often the main conversation's subagent picks match the routing rules, by
// how full its context was at the spawn.
import type { Count } from '../types'
import { countOf, isAmount, object } from './repair'

// In tokens, not percent: windows differ. `unknown` is shown last.
const BUCKETS = ['<50k', '50-100k', '100-200k', '200k+', 'unknown'] as const
export type Bucket = (typeof BUCKETS)[number]
export type Tally = Partial<Record<Bucket, Count>>

export const bucketOf = (tokens: unknown): Bucket =>
  !isAmount(tokens) ? 'unknown' : tokens < 50_000 ? '<50k' : tokens < 100_000 ? '50-100k' : tokens < 200_000 ? '100-200k' : '200k+'

export const addCount = (a: Count | undefined, b: Count): Count => ({
  matched: (a?.matched ?? 0) + b.matched,
  total: (a?.total ?? 0) + b.total,
})

// One key per rule set, whatever order and spelling the rules were typed in.
export const keyOf = (allowed: Record<string, string[]>) =>
  `routing:${Object.keys(allowed)
    .sort()
    .map(parent => `${parent}=${[...(allowed[parent] ?? [])].sort().join('|')}`)
    .join(',')}`

// What the store holds is a file anyone may have edited.
export const tallyFrom = (value: unknown): Tally => {
  const tally: Tally = {}
  for (const bucket of BUCKETS) {
    const count = countOf(object(value)[bucket])
    if (count) tally[bucket] = count
  }
  return tally
}

const LEAD = '  by context     '
// As many buckets to a row as fit in `width`, one at least: cut short, the row
// would lose the fullest contexts first, which are what the tally is for.
const contextRows = (parts: string[], width: number) => {
  const rows: string[] = []
  for (const part of parts) {
    const longer = `${rows.at(-1)} · ${part}`
    if (rows.length > 0 && longer.length <= width) rows[rows.length - 1] = longer
    else rows.push(`${rows.length === 0 ? LEAD : ' '.repeat(LEAD.length)}${part}`)
  }
  return rows
}

// The section's rows; `all` is absent when the store could not be read.
export const tallyRows = (here: Count | undefined, all: Tally | undefined, width: number) => {
  const counted = BUCKETS.flatMap(bucket => {
    const count = all?.[bucket]
    return count?.total ? [{ bucket, ...count }] : []
  })
  if (!here?.total && counted.length === 0) return []
  const rows = [`  this session   ${here?.matched ?? 0} of ${here?.total ?? 0}`]
  if (counted.length === 0) return rows
  const { matched, total } = counted.reduce(addCount, { matched: 0, total: 0 })
  // Rounded down: 100% means every one.
  rows.push(`  all sessions   ${matched} of ${total} (${Math.floor((matched * 100) / total)}%)`)
  return [...rows, ...contextRows(counted.map(c => `${c.bucket} ${c.matched}/${c.total}`), width)]
}
