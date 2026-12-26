import type { PluginOptions } from 'claude-code'

// Theme keys only, so every level follows the person's light or dark theme.
type Ink = { color: string; weight?: 'bold' }
export type Palette = Record<'total' | 'heading' | 'body' | 'faint' | 'model' | 'runs' | 'done' | 'fail', Ink>

const palettes = {
  // Greys alone; only a failure keeps its color, so it can still be noticed.
  soft: {
    total: { color: 'inactive' },
    heading: { color: 'subtle' },
    body: { color: 'inactive' },
    faint: { color: 'subtle' },
    model: { color: 'inactive' },
    runs: { color: 'inactive' },
    done: { color: 'subtle' },
    fail: { color: 'error' },
  },
  normal: {
    total: { color: 'warning', weight: 'bold' },
    heading: { color: 'text', weight: 'bold' },
    body: { color: 'text' },
    faint: { color: 'inactive' },
    model: { color: 'suggestion' },
    runs: { color: 'warning' },
    done: { color: 'success' },
    fail: { color: 'error' },
  },
  high: {
    total: { color: 'text', weight: 'bold' },
    heading: { color: 'text', weight: 'bold' },
    body: { color: 'text' },
    faint: { color: 'text' },
    model: { color: 'suggestion', weight: 'bold' },
    runs: { color: 'warning', weight: 'bold' },
    done: { color: 'success', weight: 'bold' },
    fail: { color: 'error', weight: 'bold' },
  },
} satisfies Record<string, Palette>

const PLACEMENTS = ['side', 'band', 'off'] as const
const CONTRASTS = ['soft', 'normal', 'high'] as const
const BACKGROUNDS = ['clear', 'default', 'solid'] as const
// A cell is filled or not: a terminal takes no alpha. `clear` fills nothing, so a
// see-through terminal window shows through the pane; `default` asks for no color.
const grounds = { clear: 'transparent', default: undefined, solid: 'userMessageBackground' } as const
const pick = <T extends string>(value: unknown, all: readonly T[], otherwise: T): T =>
  all.find(one => one === value) ?? otherwise

export const lookOf = (options: PluginOptions) => {
  const contrast = pick(options.contrast, CONTRASTS, 'high')
  const ground = grounds[pick(options.background, BACKGROUNDS, 'clear')]
  const width = options.width
  return {
    placement: pick(options.placement, PLACEMENTS, 'side'),
    ink: palettes[contrast] as Palette,
    // Left out rather than undefined: the engine's own width and ground stand.
    seat: {
      // Clamped here: a manifest `min` or `max` would stop the whole module.
      ...(typeof width === 'number' && Number.isFinite(width) && width > 0
        ? { columns: Math.min(200, Math.max(24, Math.floor(width))) }
        : {}),
      ...(ground ? { backgroundColor: ground } : {}),
    },
  }
}
