export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }
// `agent`: the subagent type, absent on a main-thread turn.
export type TurnCost = { usd: number; model: string; tokens: number; agent?: string }
// `pending`: ledger growth since the running main turn began.
export type CostState = {
  usd: number
  tokens: Tokens
  turns: TurnCost[]
  startedAt: number
  isRunning?: boolean
  pending?: number
}

// One agent loop. `model` is the id the API reported, never the one asked for.
export type Loop = {
  type: string
  asked?: string
  model?: string
  task?: string
  status?: 'runs' | 'done' | 'fail'
  startedAt?: number
  ms?: number
  tools?: number
  tokens?: number
}
export type ModelStat = { requests: number; tools: number; tokens: number }
// `loop` keys ActivityState.loops: the first request may beat the spawn's record,
// so its name and asked model are looked up when drawn.
export type ModelChange = { loop: string; from?: string; to: string }
export type ToolRow = { id: string; tool: string; loop: string; model: string; status: 'runs' | 'done' | 'fail' }
export type ActivityState = {
  loops: Record<string, Loop>
  models: Record<string, ModelStat>
  changes: ModelChange[]
  calls: ToolRow[]
  callCount: number
}

declare module 'claude-code' {
  interface PluginState {
    'cost-pane': { cost: Shaped<CostState>; activity: Shaped<ActivityState> }
  }
}
