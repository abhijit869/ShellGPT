import { z } from 'zod';

export type ColorCapability = 'truecolor' | 'ansi256' | 'ansi16' | 'monochrome' | 'no-color';

export const V7ThemeIdSchema = z.enum([
  'ultimate-fusion',
  'claude-hermes-hybrid',
  'cyberpunk-intelligence',
  'minimal-professional',
  'autonomous-agent-command-center',
  'universal-provider-model-studio',
  'hacker-matrix',
  'enterprise-developer',
]);
export type V7ThemeId = z.infer<typeof V7ThemeIdSchema>;

export const BuiltinConfigThemeSchema = z.enum([
  'ultimate-fusion',
  'claude-hermes-hybrid',
  'cyberpunk-intelligence',
  'minimal-professional',
  'autonomous-agent-command-center',
  'universal-provider-model-studio',
  'hacker-matrix',
  'enterprise-developer',
  'dark',
  'light',
  'custom',
  'accessible',
]);
export const ConfigThemeNameSchema = z.union([
  BuiltinConfigThemeSchema,
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
]);
export type ConfigThemeName = z.infer<typeof ConfigThemeNameSchema>;

export const LayoutModeSchema = z.enum(['minimal', 'balanced', 'dashboard']);
export type LayoutMode = z.infer<typeof LayoutModeSchema>;

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const DesignTokensSchema = z.object({
  background: HexColorSchema,
  surface: HexColorSchema,
  foreground: HexColorSchema,
  accent: HexColorSchema,
  muted: HexColorSchema,
  border: HexColorSchema,
  success: HexColorSchema,
  warning: HexColorSchema,
  error: HexColorSchema,
  syntax: z.object({
    keyword: HexColorSchema,
    string: HexColorSchema,
    comment: HexColorSchema,
    code: HexColorSchema,
    path: HexColorSchema,
  }),
  agents: z.object({
    antigravity: HexColorSchema,
    codex: HexColorSchema,
    hermes: HexColorSchema,
    custom: HexColorSchema,
    local: HexColorSchema,
  }),
  diff: z.object({
    added: HexColorSchema,
    removed: HexColorSchema,
    hunk: HexColorSchema,
    header: HexColorSchema,
  }),
});
export type DesignTokens = z.infer<typeof DesignTokensSchema>;

export const CustomThemeFileSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/),
  displayName: z.string().min(1).max(120),
  description: z.string().max(400).default('Custom ShellGPT V7 Theme'),
  isLight: z.boolean().default(false),
  tokens: DesignTokensSchema,
});
export type CustomThemeDefinition = z.infer<typeof CustomThemeFileSchema>;

export interface ThemeDefinition {
  id: V7ThemeId | string;
  displayName: string;
  description: string;
  isLight: boolean;
  tokens: DesignTokens;
}

export interface CompiledAnsiTheme {
  name: string;
  displayName: string;
  capability: ColorCapability;
  border: string;
  headerBg: string;
  accent: string;
  muted: string;
  success: string;
  warning: string;
  error: string;
  code: string;
  path: string;
  reset: string;
  tokens: {
    background: string;
    surface: string;
    foreground: string;
    syntax: {
      keyword: string;
      string: string;
      comment: string;
      code: string;
      path: string;
    };
    agents: {
      antigravity: string;
      codex: string;
      hermes: string;
      custom: string;
      local: string;
    };
    diff: {
      added: string;
      removed: string;
      hunk: string;
      header: string;
    };
  };
  definition: ThemeDefinition;
}

export const DEFAULT_THEME_ID: V7ThemeId = 'ultimate-fusion';
export const DEFAULT_LAYOUT_MODE: LayoutMode = 'balanced';

export const THEME_CATALOG: Record<V7ThemeId, ThemeDefinition> = {
  'ultimate-fusion': {
    id: 'ultimate-fusion',
    displayName: 'Ultimate Fusion',
    description: 'Signature ShellGPT V7 cosmic obsidian palette blending Claude, Hermes, Antigravity & Codex telemetry.',
    isLight: false,
    tokens: {
      background: '#0b1020',
      surface: '#131a2e',
      foreground: '#e6edf7',
      accent: '#38bdf8',
      muted: '#8892b0',
      border: '#334155',
      success: '#34d399',
      warning: '#fbbf24',
      error: '#f87171',
      syntax: {
        keyword: '#c084fc',
        string: '#34d399',
        comment: '#64748b',
        code: '#fde68a',
        path: '#7dd3fc',
      },
      agents: {
        antigravity: '#38bdf8',
        codex: '#10b981',
        hermes: '#a78bfa',
        custom: '#f59e0b',
        local: '#94a3b8',
      },
      diff: {
        added: '#34d399',
        removed: '#f87171',
        hunk: '#38bdf8',
        header: '#a78bfa',
      },
    },
  },
  'claude-hermes-hybrid': {
    id: 'claude-hermes-hybrid',
    displayName: 'Claude Hermes Hybrid',
    description: 'Warm amber Anthropic coding contrast paired with Hermes azure multi-provider accents.',
    isLight: false,
    tokens: {
      background: '#161412',
      surface: '#211d19',
      foreground: '#f5efe6',
      accent: '#e08b4f',
      muted: '#a69888',
      border: '#4a4036',
      success: '#5ec269',
      warning: '#eab308',
      error: '#ef4444',
      syntax: {
        keyword: '#e08b4f',
        string: '#86efac',
        comment: '#8c7d6d',
        code: '#fed7aa',
        path: '#60a5fa',
      },
      agents: {
        antigravity: '#60a5fa',
        codex: '#34d399',
        hermes: '#f59e0b',
        custom: '#e08b4f',
        local: '#cbd5e1',
      },
      diff: {
        added: '#5ec269',
        removed: '#ef4444',
        hunk: '#60a5fa',
        header: '#e08b4f',
      },
    },
  },
  'cyberpunk-intelligence': {
    id: 'cyberpunk-intelligence',
    displayName: 'Cyberpunk Intelligence',
    description: 'High-voltage neon magenta and laser cyan tactical interface.',
    isLight: false,
    tokens: {
      background: '#0a0717',
      surface: '#160f2b',
      foreground: '#f0e7ff',
      accent: '#f43f5e',
      muted: '#9d8ec9',
      border: '#6d28d9',
      success: '#00f5d4',
      warning: '#fde047',
      error: '#ff2a6d',
      syntax: {
        keyword: '#ff2a6d',
        string: '#00f5d4',
        comment: '#7c6fa0',
        code: '#f9a8d4',
        path: '#22d3ee',
      },
      agents: {
        antigravity: '#22d3ee',
        codex: '#00f5d4',
        hermes: '#c084fc',
        custom: '#fde047',
        local: '#f472b6',
      },
      diff: {
        added: '#00f5d4',
        removed: '#ff2a6d',
        hunk: '#22d3ee',
        header: '#fde047',
      },
    },
  },
  'minimal-professional': {
    id: 'minimal-professional',
    displayName: 'Minimal Professional',
    description: 'Clean daylight high-clarity coding surface tuned for distraction-free focus.',
    isLight: true,
    tokens: {
      background: '#f8fafc',
      surface: '#ffffff',
      foreground: '#0f172a',
      accent: '#0284c7',
      muted: '#64748b',
      border: '#cbd5e1',
      success: '#15803d',
      warning: '#b45309',
      error: '#b91c1c',
      syntax: {
        keyword: '#7c3aed',
        string: '#15803d',
        comment: '#64748b',
        code: '#9a3412',
        path: '#0369a1',
      },
      agents: {
        antigravity: '#0284c7',
        codex: '#059669',
        hermes: '#7c3aed',
        custom: '#d97706',
        local: '#475569',
      },
      diff: {
        added: '#15803d',
        removed: '#b91c1c',
        hunk: '#0284c7',
        header: '#334155',
      },
    },
  },
  'autonomous-agent-command-center': {
    id: 'autonomous-agent-command-center',
    displayName: 'Autonomous Agent Command Center',
    description: 'Mission-control DAG telemetry palette highlighting multi-agent coordination states.',
    isLight: false,
    tokens: {
      background: '#091217',
      surface: '#102028',
      foreground: '#e2f1f8',
      accent: '#14b8a6',
      muted: '#7ea2b3',
      border: '#254b5c',
      success: '#22c55e',
      warning: '#f59e0b',
      error: '#ef4444',
      syntax: {
        keyword: '#2dd4bf',
        string: '#84cc16',
        comment: '#5d7d8c',
        code: '#bae6fd',
        path: '#38bdf8',
      },
      agents: {
        antigravity: '#38bdf8',
        codex: '#22c55e',
        hermes: '#a855f7',
        custom: '#f59e0b',
        local: '#94a3b8',
      },
      diff: {
        added: '#22c55e',
        removed: '#ef4444',
        hunk: '#14b8a6',
        header: '#38bdf8',
      },
    },
  },
  'universal-provider-model-studio': {
    id: 'universal-provider-model-studio',
    displayName: 'Universal Provider Model Studio',
    description: 'Studio violet and gold palette crafted for multi-provider routing and model benchmarks.',
    isLight: false,
    tokens: {
      background: '#141122',
      surface: '#1e1933',
      foreground: '#f3f0ff',
      accent: '#a855f7',
      muted: '#9b8fb8',
      border: '#4c3a75',
      success: '#10b981',
      warning: '#fbbf24',
      error: '#fb7185',
      syntax: {
        keyword: '#c084fc',
        string: '#34d399',
        comment: '#7b6f9c',
        code: '#fcd34d',
        path: '#93c5fd',
      },
      agents: {
        antigravity: '#60a5fa',
        codex: '#10b981',
        hermes: '#c084fc',
        custom: '#fbbf24',
        local: '#a5b4fc',
      },
      diff: {
        added: '#10b981',
        removed: '#fb7185',
        hunk: '#a855f7',
        header: '#fcd34d',
      },
    },
  },
  'hacker-matrix': {
    id: 'hacker-matrix',
    displayName: 'Hacker Matrix',
    description: 'Crisp monochrome phosphor green terminal styling with high-legibility contrasts.',
    isLight: false,
    tokens: {
      background: '#030b04',
      surface: '#08170a',
      foreground: '#c6f6d5',
      accent: '#22c55e',
      muted: '#4b8f5c',
      border: '#166534',
      success: '#4ade80',
      warning: '#bef264',
      error: '#f87171',
      syntax: {
        keyword: '#4ade80',
        string: '#86efac',
        comment: '#3f734d',
        code: '#bbf7d0',
        path: '#34d399',
      },
      agents: {
        antigravity: '#4ade80',
        codex: '#22c55e',
        hermes: '#86efac',
        custom: '#bef264',
        local: '#6ee7b7',
      },
      diff: {
        added: '#4ade80',
        removed: '#f87171',
        hunk: '#22c55e',
        header: '#86efac',
      },
    },
  },
  'enterprise-developer': {
    id: 'enterprise-developer',
    displayName: 'Enterprise Developer',
    description: 'Restrained charcoal and corporate steel-blue palette designed for long engineering sessions.',
    isLight: false,
    tokens: {
      background: '#11161d',
      surface: '#1b222c',
      foreground: '#e5e9f0',
      accent: '#4f9cf9',
      muted: '#8b95a5',
      border: '#323e4f',
      success: '#3fb950',
      warning: '#d29922',
      error: '#f85149',
      syntax: {
        keyword: '#79c0ff',
        string: '#a5d6ff',
        comment: '#6e7681',
        code: '#e5e9f0',
        path: '#58a6ff',
      },
      agents: {
        antigravity: '#58a6ff',
        codex: '#3fb950',
        hermes: '#bc8cff',
        custom: '#d29922',
        local: '#8b95a5',
      },
      diff: {
        added: '#3fb950',
        removed: '#f85149',
        hunk: '#58a6ff',
        header: '#79c0ff',
      },
    },
  },
};

const LEGACY_ALIASES: Record<string, V7ThemeId> = {
  dark: 'ultimate-fusion',
  light: 'minimal-professional',
  custom: 'universal-provider-model-studio',
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToAnsi256(r: number, g: number, b: number): number {
  const toCube = (v: number) => Math.round((v / 255) * 5);
  return 16 + 36 * toCube(r) + 6 * toCube(g) + toCube(b);
}

function rgbToAnsi16(r: number, g: number, b: number, bold = false): string {
  const highR = r > 128;
  const highG = g > 128;
  const highB = b > 128;
  let code = 37;
  if (highR && !highG && !highB) code = 31;
  else if (!highR && highG && !highB) code = 32;
  else if (highR && highG && !highB) code = 33;
  else if (!highR && !highG && highB) code = 34;
  else if (highR && !highG && highB) code = 35;
  else if (!highR && highG && highB) code = 36;
  else if (r < 90 && g < 90 && b < 90) code = 90;
  return bold ? `\x1b[1;${code}m` : `\x1b[${code}m`;
}

export function detectColorCapability(
  env: Record<string, string | undefined> = process.env,
): ColorCapability {
  if (env.NO_COLOR && env.NO_COLOR !== '') {
    return 'no-color';
  }
  const term = (env.TERM || '').toLowerCase();
  if (term === 'dumb' || term === 'unknown') {
    return 'monochrome';
  }
  const colorterm = (env.COLORTERM || '').toLowerCase();
  if (
    colorterm === 'truecolor' ||
    colorterm === '24bit' ||
    Boolean(env.WT_SESSION) ||
    env.TERM_PROGRAM === 'WezTerm' ||
    env.TERM_PROGRAM === 'iTerm.app'
  ) {
    return 'truecolor';
  }
  if (term.includes('256color')) {
    return 'ansi256';
  }
  if (term && term !== 'dumb') {
    return 'ansi16';
  }
  return 'ansi256';
}

function emitFg(
  hex: string,
  capability: ColorCapability,
  opts: { bold?: boolean; underline?: boolean; dim?: boolean } = {},
): string {
  if (capability === 'no-color') return '';
  if (capability === 'monochrome') {
    if (opts.bold) return '\x1b[1m';
    if (opts.underline) return '\x1b[4m';
    if (opts.dim) return '\x1b[2m';
    return '';
  }
  const [r, g, b] = hexToRgb(hex);
  const prefix = `${opts.bold ? '1;' : ''}${opts.underline ? '4;' : ''}`;
  if (capability === 'truecolor') {
    return `\x1b[${prefix}38;2;${r};${g};${b}m`;
  }
  if (capability === 'ansi256') {
    const idx = rgbToAnsi256(r, g, b);
    return `\x1b[${prefix}38;5;${idx}m`;
  }
  return rgbToAnsi16(r, g, b, opts.bold);
}

export function resolveThemeDefinition(
  name: string,
  customThemes: Record<string, ThemeDefinition> = {},
): ThemeDefinition {
  const low = name.trim().toLowerCase();
  if (low in THEME_CATALOG) {
    return THEME_CATALOG[low as V7ThemeId];
  }
  if (low in LEGACY_ALIASES) {
    return THEME_CATALOG[LEGACY_ALIASES[low]];
  }
  if (customThemes[low]) {
    return customThemes[low];
  }
  return THEME_CATALOG[DEFAULT_THEME_ID];
}

export function compileThemePalette(
  definition: ThemeDefinition,
  capability: ColorCapability = detectColorCapability(),
  nameOverride?: string,
): CompiledAnsiTheme {
  const effectiveCap: ColorCapability =
    nameOverride === 'accessible' || definition.id === 'accessible'
      ? 'no-color'
      : capability;
  const reset = effectiveCap === 'no-color' ? '' : '\x1b[0m';
  const t = definition.tokens;

  return {
    name: nameOverride || definition.id,
    displayName: definition.displayName,
    capability: effectiveCap,
    border: emitFg(t.border, effectiveCap),
    headerBg: emitFg(t.accent, effectiveCap, { bold: true }),
    accent: emitFg(t.accent, effectiveCap),
    muted: emitFg(t.muted, effectiveCap, { dim: true }),
    success: emitFg(t.success, effectiveCap),
    warning: emitFg(t.warning, effectiveCap),
    error: emitFg(t.error, effectiveCap),
    code: emitFg(t.syntax.code, effectiveCap),
    path: emitFg(t.syntax.path, effectiveCap, { underline: true }),
    reset,
    tokens: {
      background: emitFg(t.background, effectiveCap),
      surface: emitFg(t.surface, effectiveCap),
      foreground: emitFg(t.foreground, effectiveCap),
      syntax: {
        keyword: emitFg(t.syntax.keyword, effectiveCap),
        string: emitFg(t.syntax.string, effectiveCap),
        comment: emitFg(t.syntax.comment, effectiveCap, { dim: true }),
        code: emitFg(t.syntax.code, effectiveCap),
        path: emitFg(t.syntax.path, effectiveCap, { underline: true }),
      },
      agents: {
        antigravity: emitFg(t.agents.antigravity, effectiveCap),
        codex: emitFg(t.agents.codex, effectiveCap),
        hermes: emitFg(t.agents.hermes, effectiveCap),
        custom: emitFg(t.agents.custom, effectiveCap),
        local: emitFg(t.agents.local, effectiveCap),
      },
      diff: {
        added: emitFg(t.diff.added, effectiveCap),
        removed: emitFg(t.diff.removed, effectiveCap),
        hunk: emitFg(t.diff.hunk, effectiveCap),
        header: emitFg(t.diff.header, effectiveCap, { bold: true }),
      },
    },
    definition,
  };
}

export function listAvailableThemes(
  customThemes: ThemeDefinition[] = [],
): Array<{ id: string; displayName: string; description: string; isLight: boolean; isDefault: boolean }> {
  const out: Array<{
    id: string;
    displayName: string;
    description: string;
    isLight: boolean;
    isDefault: boolean;
  }> = Object.values(THEME_CATALOG).map((th) => ({
    id: th.id,
    displayName: th.displayName,
    description: th.description,
    isLight: th.isLight,
    isDefault: th.id === DEFAULT_THEME_ID,
  }));
  for (const c of customThemes) {
    if (!out.some((x) => x.id === c.id)) {
      out.push({
        id: c.id,
        displayName: c.displayName,
        description: c.description,
        isLight: c.isLight,
        isDefault: false,
      });
    }
  }
  return out;
}

export function renderThemePreview(
  definition: ThemeDefinition,
  capability: ColorCapability = detectColorCapability(),
): string {
  const c = compileThemePalette(definition, capability);
  const t = c.tokens;
  return [
    `${c.headerBg} Theme Preview: ${definition.displayName} (${definition.id}) [${capability}] ${c.reset}`,
    `${c.muted}${definition.description}${c.reset}`,
    `${c.border}${'─'.repeat(60)}${c.reset}`,
    `  Tokens : ${c.accent}accent${c.reset} | ${c.success}success${c.reset} | ${c.warning}warning${c.reset} | ${c.error}error${c.reset} | ${c.path}src/index.ts${c.reset}`,
    `  Agents : ${t.agents.antigravity}antigravity${c.reset} · ${t.agents.codex}codex${c.reset} · ${t.agents.hermes}hermes${c.reset} · ${t.agents.custom}custom-api${c.reset} · ${t.agents.local}local${c.reset}`,
    `  Syntax : ${t.syntax.keyword}const${c.reset} ${c.code}mode = ${t.syntax.string}"v7"${c.reset}; ${t.syntax.comment}// token preview${c.reset}`,
    `  Diff   : ${t.diff.added}+ added line${c.reset} | ${t.diff.removed}- removed line${c.reset} | ${t.diff.hunk}@@ -1,2 +1,2 @@${c.reset}`,
    `${c.border}${'─'.repeat(60)}${c.reset}`,
  ].join('\n');
}

export function themeToCssVariables(definition: ThemeDefinition): Record<string, string> {
  const t = definition.tokens;
  return {
    '--sgpt-bg': t.background,
    '--sgpt-surface': t.surface,
    '--sgpt-fg': t.foreground,
    '--sgpt-accent': t.accent,
    '--sgpt-muted': t.muted,
    '--sgpt-border': t.border,
    '--sgpt-success': t.success,
    '--sgpt-warning': t.warning,
    '--sgpt-error': t.error,
    '--sgpt-syntax-keyword': t.syntax.keyword,
    '--sgpt-syntax-string': t.syntax.string,
    '--sgpt-syntax-comment': t.syntax.comment,
    '--sgpt-syntax-code': t.syntax.code,
    '--sgpt-syntax-path': t.syntax.path,
    '--sgpt-agent-antigravity': t.agents.antigravity,
    '--sgpt-agent-codex': t.agents.codex,
    '--sgpt-agent-hermes': t.agents.hermes,
    '--sgpt-agent-custom': t.agents.custom,
    '--sgpt-agent-local': t.agents.local,
    '--sgpt-diff-added': t.diff.added,
    '--sgpt-diff-removed': t.diff.removed,
    '--sgpt-diff-hunk': t.diff.hunk,
    '--sgpt-diff-header': t.diff.header,
  };
}
