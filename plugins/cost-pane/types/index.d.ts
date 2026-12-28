export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }
// `agent`: the subagent type, absent on a main-thread turn.
export type TurnCost = { usd: number; model: string; tokens: number; agent?: string }
export type ModelStat = { requests: number; tools: number; tokens: number }
// Subagent picks judged by the routing rules, and how many of them matched.
export type Count = { matched: number; total: number }
// Kept with the conversation, so a resume brings it back.
// `pending`: ledger growth no main turn's row holds yet.
// `counted`: tokens already added from the steps of turns still open, by turn id.
export type CostState = {
  usd: number
  tokens: Tokens
  turns: TurnCost[]
  models: Record<string, ModelStat>
  counted: Record<string, Tokens>
  isRunning?: boolean
  pending?: number
  routing?: Count
}

// One agent loop. `model` is the id the API reported, never the one asked for.
export type Loop = {
  type: string
  asked?: string
  // What the spawn said it would run on.
  resolved?: string
  // The model of the loop that spawned it, as of the spawn. Absent for a fork.
  parent?: string
  model?: string
  task?: string
  status?: 'runs' | 'done' | 'fail'
  startedAt?: number
  ms?: number
  tools?: number
  tokens?: number
}
// `loop` keys ActivityState.loops: the first request may beat the spawn's record,
// so its name and asked model are looked up when drawn.
export type ModelChange = { loop: string; from?: string; to: string }
export type ToolRow = { id: string; tool: string; loop: string; model: string; status: 'runs' | 'done' | 'fail' }
// This process's own. `since`: when and at what total its count began; absent
// until settled. `staleAt`: the cost value's version when its conversation ended.
// `held`: changes to the cost value that wait for the count to begin.
// `cleared`: when /clear restarted the ledger, until settled. `carried`: what
// turns still open had spent when their conversation ended, by turn id. `ended`:
// how many conversations ended before this one, absent once the state is emptied.
// `turn`: the current main turn's id, gone when its conversation ends.
// `tallied`: writes of the all-sessions tally so far, noted to redraw the pane.
export type ActivityState = {
  loops: Record<string, Loop>
  changes: ModelChange[]
  calls: ToolRow[]
  callCount: number
  since?: { at: number; usd: number }
  staleAt?: number
  held?: CostState
  cleared?: number
  carried?: Record<string, Tokens>
  ended?: number
  turn?: string
  tallied?: number
}

declare module 'claude-code' {
  interface PluginState {
    'cost-pane': { cost: Shaped<CostState>; activity: Shaped<ActivityState> }
  }
}
