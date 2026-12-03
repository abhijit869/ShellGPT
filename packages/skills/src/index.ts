import { ClaudeConfigCompatibilityEngine, type CompatibilityMode } from '../../claude-compat/src/index.ts';
import { sanitizeUntrustedContent } from '@shellgpt/permissions';
import { redactSecrets } from '@shellgpt/telemetry';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import YAML from 'yaml';

export interface SkillDefinition {
  name: string;
  namespace: 'workspace' | 'bundled' | 'global' | 'ecosystem';
  description: string;
  version: string;
  enabled: boolean;
  filePath: string;
  agentScope?: string[];
  dependencies?: string[];
  fullContent?: string; // Loaded on-demand via progressive disclosure
}

export type LearnedSkillReviewStatus =
  | 'PROPOSED'
  | 'REVIEWED'
  | 'APPROVED'
  | 'ENABLED'
  | 'REJECTED'
  | 'DISABLED';

export interface LearnedSkillReviewRecord {
  name: string;
  status: LearnedSkillReviewStatus;
  pendingPath: string;
  reviewPath: string;
  approvedPath?: string;
  sourceTask: string;
  evidence: string;
  scope: 'workspace' | 'session';
  applicableTools: string[];
  requiredPermissions: string[];
  securityReviewStatus: 'clean' | 'neutralized_warnings';
  reviewNotes?: string;
  createdAt: string;
  updatedAt: string;
}

const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SKILL_BYTES = 256 * 1024;

export const NATIVE_SKILL_CATALOG: Array<{
  name: string;
  description: string;
  instructions: string;
}> = [
  {
    name: 'code-generation',
    description: 'Use when generating new TypeScript, Python, or full-stack modules following project architecture and strict typing.',
    instructions: `# Code Generation Skill\n1. Inspect neighboring modules and tsconfig/package conventions.\n2. Define explicit interfaces and Zod schemas before implementation.\n3. Verify generated files compile and pass unit tests.`,
  },
  {
    name: 'debugging',
    description: 'Use when diagnosing failing tests, runtime exceptions, compilation errors, or unexpected behavior.',
    instructions: `# Debugging Skill\n1. Reproduce the failure and capture exact stack traces.\n2. Formulate a root-cause hypothesis and inspect relevant symbols.\n3. Apply a minimal fix and verify with automated tests.`,
  },
  {
    name: 'code-review',
    description: 'Use when reviewing diffs or pull requests for correctness, security, edge cases, and maintainability.',
    instructions: `# Code Review Skill\n1. Inspect git diff and modified files.\n2. Check permission boundaries, error handling, and type safety.\n3. Report findings ranked by severity with file and line references.`,
  },
  {
    name: 'test-generation',
    description: 'Use when creating deterministic unit, integration, or end-to-end test suites.',
    instructions: `# Test Generation Skill\n1. Identify target functions, edge cases, and failure modes.\n2. Mock external network/API boundaries for deterministic unit tests.\n3. Run the test runner and confirm zero flakiness.`,
  },
  {
    name: 'api-implementation',
    description: 'Use when designing or building REST, GraphQL, JSON-RPC, or SSE streaming endpoints.',
    instructions: `# API Implementation Skill\n1. Validate request payloads and headers with strict schemas.\n2. Implement structured error envelopes and status codes.\n3. Add request timeout, rate-limit, and authentication guards.`,
  },
  {
    name: 'database-migration',
    description: 'Use when creating or migrating SQLite or PostgreSQL schemas and queries.',
    instructions: `# Database Migration Skill\n1. Use idempotent schema migrations and transactions.\n2. Parameterize all SQL queries to prevent SQL injection.\n3. Verify forward migration and data preservation.`,
  },
  {
    name: 'security-auditing',
    description: 'Use when auditing code, permissions, secrets handling, sandboxing, and untrusted input sanitization.',
    instructions: `# Security Auditing Skill\n1. Scan for hardcoded secrets, unsafe shell execution, and path traversal.\n2. Verify untrusted external/MCP data is sanitized against prompt injection.\n3. Confirm child agents never exceed parent permission modes.`,
  },
  {
    name: 'documentation',
    description: 'Use when writing READMEs, architecture references, CLI usage guides, and feature matrices.',
    instructions: `# Documentation Skill\n1. Document real verified commands and configuration options.\n2. Maintain an accurate feature parity matrix with honest statuses.\n3. Include troubleshooting steps for missing credentials or external runtimes.`,
  },
  {
    name: 'devops-deployment',
    description: 'Use when configuring CI/CD workflows, installation scripts, packaging, or container environments.',
    instructions: `# DevOps Deployment Skill\n1. Create reproducible build and test pipelines.\n2. Gate destructive or production deployment steps behind explicit approval.\n3. Verify cross-platform compatibility (Linux, macOS, Windows, WSL).`,
  },
  {
    name: 'git-workflows',
    description: 'Use when managing branches, diffs, worktrees, checkpoints, conflict detection, and safe commits.',
    instructions: `# Git Workflows Skill\n1. Inspect git status and diff before staging changes.\n2. Use isolated Git worktrees for concurrent multi-agent write tasks.\n3. Never overwrite uncommitted user changes or force-push without explicit approval.`,
  },
  {
    name: 'rea-reverse-engineering',
    description: 'Use when performing authorized reverse-engineering analysis on JavaScript bundles, web apps, Android APKs, or native binaries via REA MCP.',
    instructions: `# REA Reverse Engineering Skill\n1. Confirm user ownership/authorization for the target path.\n2. Discover real available tools from the connected REA MCP server.\n3. Capture structured evidence and sanitize untrusted target strings.`,
  },
  {
    name: 'project-planning',
    description: 'Use when breaking down large software-engineering requests into multi-agent task plans and dependency graphs.',
    instructions: `# Project Planning Skill\n1. Analyze user goals and inspect existing repository state.\n2. Partition work into independent tasks with non-overlapping file scopes.\n3. Assign appropriate worker roles (Antigravity for planning/research, Codex for coding/testing) and define verification commands.`,
  },
  {
    name: 'performance-optimization',
    description: 'Use when reducing execution latency, memory usage, I/O bottlenecks, or LLM context token consumption.',
    instructions: `# Performance Optimization Skill\n1. Measure baseline latency and token/memory metrics.\n2. Apply bounded concurrency, caching, or context compaction.\n3. Re-measure and verify no behavioral regressions.`,
  },
];

function discoverDynamicReaSkillsDir(): string | undefined {
  try {
    const reaBin = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['rea'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(/\r?\n/)[0];
    if (!reaBin) return undefined;
    const real = fs.realpathSync(reaBin);
    const candidate = path.resolve(path.dirname(real), '..', 'skills');
    if (fs.existsSync(candidate) && !fs.lstatSync(candidate).isSymbolicLink()) {
      return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export class SkillManager {
  private readonly workspaceDir: string;
  private readonly bundledSkillsDir: string;
  private readonly compatibilityMode: CompatibilityMode;
  private readonly skills = new Map<string, SkillDefinition>();

  constructor(workspaceDir: string = process.cwd(), compatibilityMode: CompatibilityMode = 'native') {
    this.compatibilityMode = compatibilityMode;
    this.workspaceDir = path.resolve(workspaceDir);
    this.bundledSkillsDir = path.join(this.workspaceDir, 'skills');
    this.ensureBundledSkillsOnDisk();
    this.discoverAll();
  }

  public ensureBundledSkillsOnDisk(): void {
    for (const item of NATIVE_SKILL_CATALOG) {
      const dir = path.join(this.bundledSkillsDir, item.name);
      const skillFile = path.join(dir, 'SKILL.md');
      if (!fs.existsSync(skillFile)) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          const content = [
            `---`,
            `name: ${item.name}`,
            `description: >-`,
            `  ${item.description}`,
            `version: "1.0.0"`,
            `---`,
            ``,
            item.instructions,
            ``,
          ].join('\n');
          fs.writeFileSync(skillFile, content, 'utf8');
        } catch {
          // Ignore write error if read-only
        }
      }
    }
  }

  private safeReadSkillFile(filePath: string): string {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refusing symlinked skill file: ${filePath}`);
    }
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) {
        throw new Error(`Skill file exceeds safety limits: ${filePath}`);
      }
      return fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  }

  private parseSkillFile(
    filePath: string,
    namespace: SkillDefinition['namespace'],
  ): SkillDefinition | undefined {
    if (!fs.existsSync(filePath)) return undefined;
    try {
      const raw = this.safeReadSkillFile(filePath);
      const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
      let name = path.basename(path.dirname(filePath));
      let description = 'ShellGPT skill workflow';
      let version = '1.0.0';

      if (fmMatch) {
        const doc = YAML.parseDocument(fmMatch[1], { uniqueKeys: true });
        if (doc.errors.length === 0) {
          const parsed = doc.toJS({ maxAliasCount: 20 }) as Record<string, unknown> | null;
          if (parsed && !Object.keys(parsed).some((k) => ['__proto__', 'prototype', 'constructor'].includes(k))) {
            if (typeof parsed.name === 'string') name = parsed.name;
            if (typeof parsed.description === 'string') description = parsed.description;
            if (typeof parsed.version === 'string') version = parsed.version;
          }
        }
      }

      return {
        name,
        namespace,
        description: description.replace(/\s+/g, ' ').trim(),
        version,
        enabled: true,
        filePath,
      };
    } catch {
      return undefined;
    }
  }

  public registerExternalSkillFile(
    filePath: string,
    namespace: SkillDefinition['namespace'] = 'ecosystem',
  ): SkillDefinition | undefined {
    const parsed = this.parseSkillFile(filePath, namespace);
    if (parsed) {
      this.skills.set(parsed.name, parsed);
    }
    return parsed;
  }

  public discoverAll(): SkillDefinition[] {
    this.skills.clear();

    const searchRoots: Array<{ dir: string; namespace: SkillDefinition['namespace'] }> = [];
    const dynamicReaSkills = discoverDynamicReaSkillsDir();
    if (dynamicReaSkills) {
      searchRoots.push({ dir: dynamicReaSkills, namespace: 'ecosystem' });
    }
    searchRoots.push(
      { dir: path.join(os.homedir(), '.gemini', 'config', 'skills'), namespace: 'global' },
      { dir: path.join(os.homedir(), '.shellgpt', 'skills'), namespace: 'global' },
      { dir: this.bundledSkillsDir, namespace: 'bundled' },
      { dir: path.join(this.workspaceDir, '.agents', 'skills'), namespace: 'workspace' },
      { dir: path.join(this.workspaceDir, '.shellgpt', 'skills'), namespace: 'workspace' },
    );

    if (this.compatibilityMode === 'claude-compatible' || this.compatibilityMode === 'hybrid') {
      for (const entry of new ClaudeConfigCompatibilityEngine(this.workspaceDir).inventory({ global: true })) {
        if (entry.kind !== 'skills' || entry.status !== 'compatible') continue;
        const skill = this.parseSkillFile(entry.source, entry.scope === 'user' ? 'global' : 'workspace');
        if (skill) this.skills.set(skill.name, skill);
      }
    }

    for (const root of searchRoots) {
      if (!fs.existsSync(root.dir) || fs.lstatSync(root.dir).isSymbolicLink() || !fs.statSync(root.dir).isDirectory()) {
        continue;
      }
      for (const entry of fs.readdirSync(root.dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const skillMd = path.join(root.dir, entry.name, 'SKILL.md');
        const parsed = this.parseSkillFile(skillMd, root.namespace);
        if (parsed) {
          this.skills.set(parsed.name, parsed);
        }
      }
    }

    return this.listSkills();
  }

  public listSkills(): SkillDefinition[] {
    return Array.from(this.skills.values());
  }

  public setSkillEnabled(name: string, enabled: boolean): boolean {
    const skill = this.skills.get(name);
    if (!skill) return false;
    skill.enabled = enabled;
    return true;
  }

  /**
   * Progressive disclosure: neutralizes prompt injection in non-bundled workspace/ecosystem skill descriptions.
   */
  public getProgressiveDisclosureSummary(): string {
    const active = this.listSkills().filter((s) => s.enabled);
    return active
      .map((s) => {
        if (s.namespace === 'bundled') {
          return `- ${s.name} (${s.namespace}): ${s.description}`;
        }
        const safeDesc = sanitizeUntrustedContent(s.description, `skill:${s.name}`).sanitized;
        return `- ${s.name} (${s.namespace}): ${safeDesc}`;
      })
      .join('\n');
  }

  /**
   * Loads the full SKILL.md body on demand when a skill is activated.
   */
  public activateSkill(name: string): SkillDefinition | undefined {
    const skill = this.skills.get(name);
    if (!skill || !skill.enabled) return undefined;
    if (!skill.fullContent && fs.existsSync(skill.filePath)) {
      const raw = this.safeReadSkillFile(skill.filePath);
      skill.fullContent =
        skill.namespace === 'bundled'
          ? raw
          : sanitizeUntrustedContent(raw, `skill:${skill.name}`).sanitized;
    }
    return skill;
  }

  /**
   * Renders skill content with Claude-compatible `$ARGUMENTS` and `$1..$9` substitution safely.
   */
  public loadSkillContent(
    name: string,
    rawArgs = '',
  ): { skill: SkillDefinition; renderedContent: string } | undefined {
    const skill = this.activateSkill(name);
    if (!skill || !skill.fullContent) return undefined;
    const trimmed = rawArgs.trim();
    const positional =
      trimmed.match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
    let rendered = skill.fullContent.replace(/\$ARGUMENTS\b/g, trimmed);
    for (let i = 1; i <= 9; i++) {
      rendered = rendered.replace(new RegExp(`\\$${i}\\b`, 'g'), positional[i - 1] ?? '');
    }
    return { skill, renderedContent: rendered };
  }

  public installLocalSkill(params: {
    name: string;
    description: string;
    instructions: string;
  }): SkillDefinition {
    if (!SAFE_SKILL_NAME.test(params.name)) {
      throw new Error(
        `Invalid skill name "${params.name}". Skill names must match ${SAFE_SKILL_NAME.source}.`,
      );
    }
    const skillsRoot = path.join(this.workspaceDir, '.shellgpt', 'skills');
    const dir = path.resolve(skillsRoot, params.name);
    if (!dir.startsWith(skillsRoot + path.sep)) {
      throw new Error('Unsafe skill installation path.');
    }
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, 'SKILL.md');
    const content = [
      `---`,
      `name: ${params.name}`,
      `description: >-`,
      `  ${params.description}`,
      `version: "1.0.0"`,
      `---`,
      ``,
      params.instructions,
      ``,
    ].join('\n');
    fs.writeFileSync(filePath, content, 'utf8');
    const def: SkillDefinition = {
      name: params.name,
      namespace: 'workspace',
      description: params.description,
      version: '1.0.0',
      enabled: true,
      filePath,
      fullContent: content,
    };
    this.skills.set(params.name, def);
    return def;
  }

  private writeNoFollowFile(filePath: string, content: string): void {
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refusing symlinked target: ${filePath}`);
    }
    const fd = fs.openSync(
      filePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Hermes-inspired reviewable skill learning V6:
   * PROPOSED -> REVIEWED -> APPROVED -> ENABLED (plus REJECTED / DISABLED).
   */
  public proposeLearnedSkill(params: {
    name: string;
    description: string;
    instructions: string;
    evidenceSummary?: string;
    sourceTask?: string;
    scope?: 'workspace' | 'session';
    applicableTools?: string[];
    requiredPermissions?: string[];
  }): {
    pendingPath: string;
    reviewPath: string;
    name: string;
    status: LearnedSkillReviewStatus;
    review: LearnedSkillReviewRecord;
  } {
    if (!SAFE_SKILL_NAME.test(params.name)) {
      throw new Error(
        `Invalid skill name "${params.name}". Skill names must match ${SAFE_SKILL_NAME.source}.`,
      );
    }
    const shellgptRoot = path.join(this.workspaceDir, '.shellgpt');
    if (fs.existsSync(shellgptRoot) && fs.lstatSync(shellgptRoot).isSymbolicLink()) {
      throw new Error('Refusing symlinked .shellgpt directory.');
    }
    const pendingRoot = path.join(shellgptRoot, 'skills-pending');
    if (fs.existsSync(pendingRoot) && fs.lstatSync(pendingRoot).isSymbolicLink()) {
      throw new Error('Refusing symlinked pending skills directory.');
    }
    const dir = path.resolve(pendingRoot, params.name);
    if (!dir.startsWith(pendingRoot + path.sep)) {
      throw new Error('Unsafe pending skill path.');
    }
    fs.mkdirSync(dir, { recursive: true });
    if (fs.lstatSync(dir).isSymbolicLink()) {
      throw new Error('Refusing symlinked pending skill entry directory.');
    }
    const pendingPath = path.join(dir, 'SKILL.md');
    const reviewPath = path.join(dir, 'review.json');
    if (
      (fs.existsSync(pendingPath) && fs.lstatSync(pendingPath).isSymbolicLink()) ||
      (fs.existsSync(reviewPath) && fs.lstatSync(reviewPath).isSymbolicLink())
    ) {
      throw new Error('Refusing symlinked pending SKILL.md or review target.');
    }
    const safeDesc = sanitizeUntrustedContent(params.description, `learned:${params.name}`).sanitized
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    const neutralizeBody = (raw: string): string =>
      redactSecrets(raw)
        .replace(/^\s*---\s*$/gm, '\\---')
        .replace(/!\$\(/g, '!\\$(')
        .replace(/!`/g, '!\\`');
    const safeInstructions = neutralizeBody(params.instructions);
    const safeEvidence = params.evidenceSummary ? neutralizeBody(params.evidenceSummary) : '';
    const hadDangerousPatterns =
      safeInstructions !== params.instructions ||
      (params.evidenceSummary ? safeEvidence !== params.evidenceSummary : false);
    const securityReviewStatus: LearnedSkillReviewRecord['securityReviewStatus'] = hadDangerousPatterns
      ? 'neutralized_warnings'
      : 'clean';

    const content = [
      `---`,
      `name: ${params.name}`,
      `description: >-`,
      `  ${safeDesc}`,
      `version: "1.0.0"`,
      `review_status: PROPOSED`,
      `---`,
      ``,
      safeInstructions,
      ...(safeEvidence ? ['', `## Learning Evidence`, safeEvidence] : []),
      ``,
    ].join('\n');
    this.writeNoFollowFile(pendingPath, content);

    const now = new Date().toISOString();
    const review: LearnedSkillReviewRecord = {
      name: params.name,
      status: 'PROPOSED',
      pendingPath,
      reviewPath,
      sourceTask: redactSecrets(params.sourceTask || 'user-learned-workflow'),
      evidence: safeEvidence || 'Recorded during workspace engineering execution.',
      scope: params.scope || 'workspace',
      applicableTools: params.applicableTools ?? [],
      requiredPermissions: params.requiredPermissions ?? [],
      securityReviewStatus,
      createdAt: now,
      updatedAt: now,
    };
    this.writeNoFollowFile(reviewPath, JSON.stringify(review, null, 2));
    return { pendingPath, reviewPath, name: params.name, status: 'PROPOSED', review };
  }

  private readReviewMetadata(name: string): LearnedSkillReviewRecord | undefined {
    if (!SAFE_SKILL_NAME.test(name)) return undefined;
    const pendingDir = path.join(this.workspaceDir, '.shellgpt', 'skills-pending', name);
    const reviewPath = path.join(pendingDir, 'review.json');
    const pendingPath = path.join(pendingDir, 'SKILL.md');
    if (fs.existsSync(reviewPath) && !fs.lstatSync(reviewPath).isSymbolicLink()) {
      try {
        const raw = JSON.parse(this.safeReadSkillFile(reviewPath)) as LearnedSkillReviewRecord;
        // Canonicalize paths locally so untrusted review.json fields cannot redirect file I/O
        return {
          ...raw,
          name,
          pendingPath,
          reviewPath,
        };
      } catch {
        // Fallback below
      }
    }
    if (fs.existsSync(pendingPath)) {
      const now = new Date().toISOString();
      return {
        name,
        status: 'PROPOSED',
        pendingPath,
        reviewPath,
        sourceTask: 'legacy-pending-skill',
        evidence: '',
        scope: 'workspace',
        applicableTools: [],
        requiredPermissions: [],
        securityReviewStatus: 'clean',
        createdAt: now,
        updatedAt: now,
      };
    }
    return undefined;
  }

  public listPendingLearnedSkills(): Array<{
    name: string;
    filePath: string;
    status: LearnedSkillReviewStatus;
    securityReviewStatus: string;
    sourceTask: string;
  }> {
    const shellgptRoot = path.join(this.workspaceDir, '.shellgpt');
    if (fs.existsSync(shellgptRoot) && fs.lstatSync(shellgptRoot).isSymbolicLink()) {
      throw new Error('Refusing symlinked .shellgpt directory.');
    }
    const pendingRoot = path.join(shellgptRoot, 'skills-pending');
    if (!fs.existsSync(pendingRoot) || fs.lstatSync(pendingRoot).isSymbolicLink()) return [];
    const out: Array<{
      name: string;
      filePath: string;
      status: LearnedSkillReviewStatus;
      securityReviewStatus: string;
      sourceTask: string;
    }> = [];
    for (const entry of fs.readdirSync(pendingRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !SAFE_SKILL_NAME.test(entry.name)) continue;
      const skillMd = path.join(pendingRoot, entry.name, 'SKILL.md');
      if (fs.existsSync(skillMd)) {
        const meta = this.readReviewMetadata(entry.name);
        out.push({
          name: entry.name,
          filePath: skillMd,
          status: meta?.status || 'PROPOSED',
          securityReviewStatus: meta?.securityReviewStatus || 'clean',
          sourceTask: meta?.sourceTask || 'unknown',
        });
      }
    }
    return out;
  }

  public reviewLearnedSkill(
    name: string,
    reviewNotes = 'Reviewed for safety and clarity',
  ): LearnedSkillReviewRecord | undefined {
    const meta = this.readReviewMetadata(name);
    if (!meta || !fs.existsSync(meta.pendingPath)) return undefined;
    meta.status = 'REVIEWED';
    meta.reviewNotes = redactSecrets(reviewNotes);
    meta.updatedAt = new Date().toISOString();
    this.writeNoFollowFile(meta.reviewPath, JSON.stringify(meta, null, 2));
    return meta;
  }

  public editLearnedSkill(
    name: string,
    patch: { description?: string; instructions?: string },
  ): LearnedSkillReviewRecord | undefined {
    const meta = this.readReviewMetadata(name);
    if (!meta || !fs.existsSync(meta.pendingPath)) return undefined;
    const parsed = this.parseSkillFile(meta.pendingPath, 'workspace');
    const currentRaw = this.safeReadSkillFile(meta.pendingPath);
    const bodyMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/.exec(currentRaw);
    const nextProp = this.proposeLearnedSkill({
      name,
      description: patch.description ?? parsed?.description ?? `Learned skill: ${name}`,
      instructions: patch.instructions ?? bodyMatch?.[1]?.trim() ?? currentRaw,
      evidenceSummary: meta.evidence,
      sourceTask: meta.sourceTask,
      scope: meta.scope,
      applicableTools: meta.applicableTools,
      requiredPermissions: meta.requiredPermissions,
    });
    return nextProp.review;
  }

  public rejectLearnedSkill(name: string, _reason = 'Rejected during review'): boolean {
    if (!SAFE_SKILL_NAME.test(name)) return false;
    const dir = path.join(this.workspaceDir, '.shellgpt', 'skills-pending', name);
    if (!fs.existsSync(dir) || fs.lstatSync(dir).isSymbolicLink()) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  public approveLearnedSkill(name: string): SkillDefinition | undefined {
    if (!SAFE_SKILL_NAME.test(name)) return undefined;
    const pendingFile = path.join(this.workspaceDir, '.shellgpt', 'skills-pending', name, 'SKILL.md');
    if (!fs.existsSync(pendingFile) || fs.lstatSync(pendingFile).isSymbolicLink()) return undefined;
    const parsed = this.parseSkillFile(pendingFile, 'workspace');
    if (!parsed) return undefined;
    const raw = this.safeReadSkillFile(pendingFile);
    const bodyMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/.exec(raw);
    const meta = this.readReviewMetadata(name);
    const def = this.installLocalSkill({
      name,
      description: parsed.description,
      instructions: bodyMatch?.[1]?.trim() || raw,
    });
    if (meta) {
      meta.status = 'ENABLED';
      meta.approvedPath = def.filePath;
      meta.updatedAt = new Date().toISOString();
      this.writeNoFollowFile(path.join(path.dirname(def.filePath), 'review.json'), JSON.stringify(meta, null, 2));
    }
    fs.rmSync(path.dirname(pendingFile), { recursive: true, force: true });
    return def;
  }

  public disableLearnedSkill(name: string): boolean {
    return this.setSkillEnabled(name, false);
  }

  public deleteLearnedSkill(name: string): boolean {
    if (!SAFE_SKILL_NAME.test(name)) return false;
    const skill = this.skills.get(name);
    if (skill && skill.namespace === 'bundled') {
      throw new Error(`Cannot delete bundled skill "${name}".`);
    }
    const targetDir = path.join(this.workspaceDir, '.shellgpt', 'skills', name);
    let removed = false;
    if (fs.existsSync(targetDir) && !fs.lstatSync(targetDir).isSymbolicLink()) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      removed = true;
    }
    if (this.rejectLearnedSkill(name, 'Deleted')) {
      removed = true;
    }
    this.skills.delete(name);
    return removed;
  }
}
