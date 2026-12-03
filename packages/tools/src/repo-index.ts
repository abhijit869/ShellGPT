import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import ignoreLib from 'ignore';
import type { PermissionEngine } from '@shellgpt/permissions';

export interface IndexedSymbol {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'method';
  line: number;
}

export interface RepoIndexedFile {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
  language: string;
  isTest: boolean;
  isConfig: boolean;
  importanceScore: number;
  imports: string[];
  symbols: IndexedSymbol[];
}

export interface RepoIndexData {
  version: 1;
  workspaceDir: string;
  builtAt: string;
  gitHead?: string;
  fileCount: number;
  languages: Record<string, number>;
  directoryMap: Record<string, number>;
  recentGitChanges: string[];
  files: RepoIndexedFile[];
}

export interface RepoIndexBuildSummary {
  indexPath: string;
  fileCount: number;
  indexedCount: number;
  reusedCount: number;
  removedCount: number;
  languages: Record<string, number>;
  durationMs: number;
}

export interface RepoIndexSearchHit {
  path: string;
  score: number;
  language: string;
  isTest: boolean;
  isConfig: boolean;
  matchedSymbols: string[];
  imports: string[];
}

export interface RepoIndexStatus {
  exists: boolean;
  indexPath: string;
  builtAt?: string;
  fileCount: number;
  languages: Record<string, number>;
  topDirectories: Array<{ dir: string; files: number }>;
  recentGitChanges: string[];
  staleCount: number;
}

const HARD_EXCLUDES = [
  '.git',
  'node_modules',
  '.shellgpt',
  'dist',
  'build',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.env',
  '.env.*',
  '*.env',
  '*.pem',
  '*.key',
  '*.p12',
  'secrets.enc',
  '.local-key',
  'id_rsa*',
  'id_ed25519*',
];

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.cs',
  '.rb',
  '.php',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.md',
  '.sh',
  '.ps1',
  '.sql',
]);

function detectLanguage(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  const base = path.basename(relPath).toLowerCase();
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'javascript';
  if (ext === '.py') return 'python';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rust';
  if (ext === '.json') return 'json';
  if (ext === '.yaml' || ext === '.yml') return 'yaml';
  if (ext === '.md') return 'markdown';
  if (ext === '.sh') return 'shell';
  if (ext === '.ps1') return 'powershell';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'docker';
  if (base === 'makefile') return 'make';
  return ext ? ext.slice(1) : 'other';
}

function isSensitiveBasename(relPath: string): boolean {
  const base = path.basename(relPath).toLowerCase();
  return (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.env') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base === 'secrets.enc' ||
    base === '.local-key' ||
    base.startsWith('id_rsa') ||
    base.startsWith('id_ed25519')
  );
}

function extractSymbolsAndImports(
  content: string,
  language: string,
): { symbols: IndexedSymbol[]; imports: string[] } {
  const symbols: IndexedSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length && i < 2000; i++) {
    const line = lines[i];

    // Imports
    const esImport = /(?:import|export)\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/.exec(line);
    if (esImport && esImport[1]) imports.add(esImport[1]);
    const reqImport = /require\(\s*['"]([^'"]+)['"]\s*\)/.exec(line);
    if (reqImport && reqImport[1]) imports.add(reqImport[1]);
    if (language === 'python') {
      const pyImport = /^\s*(?:from\s+([a-zA-Z0-9_.]+)\s+import|import\s+([a-zA-Z0-9_.]+))/.exec(line);
      if (pyImport) {
        const mod = pyImport[1] || pyImport[2];
        if (mod) imports.add(mod);
      }
    }

    if (symbols.length >= 60) continue;

    // Symbols
    if (language === 'typescript' || language === 'javascript') {
      let m = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (m) {
        symbols.push({ name: m[1], kind: 'function', line: i + 1 });
        continue;
      }
      m = /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (m) {
        symbols.push({ name: m[1], kind: 'class', line: i + 1 });
        continue;
      }
      m = /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (m) {
        symbols.push({ name: m[1], kind: 'interface', line: i + 1 });
        continue;
      }
      m = /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
      if (m) {
        symbols.push({ name: m[1], kind: 'type', line: i + 1 });
        continue;
      }
      m = /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
      if (m) {
        symbols.push({ name: m[1], kind: 'const', line: i + 1 });
        continue;
      }
      m = /^\s*(?:public|private|protected)\s+(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(line);
      if (m && m[1] !== 'constructor') {
        symbols.push({ name: m[1], kind: 'method', line: i + 1 });
      }
    } else if (language === 'python') {
      const fn = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(line);
      if (fn) {
        symbols.push({ name: fn[1], kind: 'function', line: i + 1 });
        continue;
      }
      const cls = /^\s*class\s+([A-Za-z_]\w*)/.exec(line);
      if (cls) {
        symbols.push({ name: cls[1], kind: 'class', line: i + 1 });
      }
    } else if (language === 'go' || language === 'rust') {
      const fn = /^\s*(?:pub\s+)?(?:async\s+)?(?:func|fn)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/.exec(
        line,
      );
      if (fn) {
        symbols.push({ name: fn[1], kind: 'function', line: i + 1 });
      }
    }
  }

  return { symbols, imports: Array.from(imports).slice(0, 40) };
}

/**
 * Local Incremental Repository Indexer persisted cleanly at `.shellgpt/index.json`.
 * Never reads or persists secrets, protected paths, or symlinked targets outside policy.
 */
export class RepoIndex {
  private readonly workspaceDir: string;
  private readonly permissions: PermissionEngine;
  private readonly indexPath: string;
  private cached?: RepoIndexData;

  constructor(workspaceDir: string, permissions: PermissionEngine) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.permissions = permissions;
    this.indexPath = path.join(this.workspaceDir, '.shellgpt', 'index.json');
  }

  public getIndexPath(): string {
    return this.indexPath;
  }

  private createMatcher() {
    const ig = ignoreLib();
    ig.add(HARD_EXCLUDES);
    for (const ignoreFile of ['.gitignore', path.join('.shellgpt', 'indexignore')]) {
      const abs = path.join(this.workspaceDir, ignoreFile);
      try {
        if (fs.existsSync(abs) && this.permissions.canReadPath(abs)) {
          ig.add(this.permissions.safeReadFileSync(abs, 256 * 1024).toString('utf8'));
        }
      } catch {
        // Ignore unreadable ignore file
      }
    }
    return ig;
  }

  private collectCandidateFiles(): string[] {
    const ig = this.createMatcher();
    const results: string[] = [];

    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(this.workspaceDir, full).replace(/\\/g, '/');
        if (!rel || isSensitiveBasename(rel) || ig.ignores(rel)) continue;
        if (this.permissions.isPathProtected(full) || !this.permissions.canReadPath(full)) continue;
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          results.push(rel);
        }
      }
    };

    walk(this.workspaceDir);
    return results.sort();
  }

  private readRecentGitMetadata(): { gitHead?: string; recentGitChanges: string[] } {
    try {
      const gitHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const changed = new Set<string>();
      const porcelain = execFileSync('git', ['status', '--porcelain'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of porcelain.split(/\r?\n/)) {
        const f = line.slice(3).trim();
        if (f && !isSensitiveBasename(f)) changed.add(f);
      }
      const recentLog = execFileSync('git', ['log', '-n', '5', '--name-only', '--pretty=format:'], {
        cwd: this.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of recentLog.split(/\r?\n/)) {
        const f = line.trim();
        if (f && !isSensitiveBasename(f)) changed.add(f);
      }
      return { gitHead, recentGitChanges: Array.from(changed).slice(0, 40) };
    } catch {
      return { gitHead: undefined, recentGitChanges: [] };
    }
  }

  public load(): RepoIndexData | undefined {
    if (this.cached) return this.cached;
    try {
      if (!fs.existsSync(this.indexPath)) return undefined;
      const st = fs.lstatSync(this.indexPath);
      if (st.isSymbolicLink() || !st.isFile()) return undefined;
      const raw = fs.readFileSync(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as RepoIndexData;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.files)) {
        this.cached = parsed;
        return parsed;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  public build(options: { force?: boolean; maxFileBytes?: number } = {}): RepoIndexBuildSummary {
    const start = Date.now();
    const maxFileBytes = options.maxFileBytes ?? 512 * 1024;
    const prior = options.force ? undefined : this.load();
    const priorByPath = new Map<string, RepoIndexedFile>(
      (prior?.files ?? []).map((f) => [f.path, f]),
    );

    const relPaths = this.collectCandidateFiles();
    const currentSet = new Set(relPaths);
    const removedCount = Array.from(priorByPath.keys()).filter((p) => !currentSet.has(p)).length;

    const { gitHead, recentGitChanges } = this.readRecentGitMetadata();
    const recentSet = new Set(recentGitChanges);
    const languages: Record<string, number> = {};
    const directoryMap: Record<string, number> = {};
    const files: RepoIndexedFile[] = [];
    let reusedCount = 0;
    let indexedCount = 0;

    for (const rel of relPaths) {
      const full = path.join(this.workspaceDir, rel);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
      } catch {
        continue;
      }

      const topDir = rel.includes('/') ? rel.split('/').slice(0, 2).join('/') : '.';
      directoryMap[topDir] = (directoryMap[topDir] ?? 0) + 1;

      const existing = priorByPath.get(rel);
      if (
        existing &&
        existing.sizeBytes === st.size &&
        Math.abs(existing.mtimeMs - st.mtimeMs) < 1
      ) {
        files.push(existing);
        languages[existing.language] = (languages[existing.language] ?? 0) + 1;
        reusedCount += 1;
        continue;
      }

      const language = detectLanguage(rel);
      languages[language] = (languages[language] ?? 0) + 1;
      const low = rel.toLowerCase();
      const isTest =
        /(?:^|\/)(?:tests?|__tests__|spec)\//.test(low) ||
        /\.(?:test|spec)\.[a-z0-9]+$/.test(low) ||
        /^test_.*\.py$/.test(path.basename(low));
      const isConfig =
        /(?:package\.json|tsconfig.*\.json|\.ya?ml|\.toml|\.ini)$/.test(low) ||
        rel.startsWith('.shellgpt/') ||
        path.basename(low) === 'agents.md';

      let symbols: IndexedSymbol[] = [];
      let imports: string[] = [];
      const ext = path.extname(rel).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext) && st.size <= maxFileBytes) {
        try {
          const text = this.permissions.safeReadFileSync(full, maxFileBytes).toString('utf8');
          const extracted = extractSymbolsAndImports(text, language);
          symbols = extracted.symbols;
          imports = extracted.imports;
        } catch {
          // Non-fatal: keep metadata entry without symbols
        }
      }

      let importanceScore = 10;
      if (isConfig) importanceScore += 20;
      if (!isTest) importanceScore += 8;
      if (recentSet.has(rel)) importanceScore += 15;
      importanceScore += Math.min(25, symbols.length * 2);

      files.push({
        path: rel,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        language,
        isTest,
        isConfig,
        importanceScore,
        imports,
        symbols,
      });
      indexedCount += 1;
    }

    const data: RepoIndexData = {
      version: 1,
      workspaceDir: this.workspaceDir,
      builtAt: new Date().toISOString(),
      gitHead,
      fileCount: files.length,
      languages,
      directoryMap,
      recentGitChanges,
      files,
    };

    const metaDir = path.dirname(this.indexPath);
    if (fs.existsSync(metaDir) && fs.lstatSync(metaDir).isSymbolicLink()) {
      throw new Error('Refusing to write index inside symlinked .shellgpt directory.');
    }
    fs.mkdirSync(metaDir, { recursive: true });
    if (
      !this.permissions.isPathWithinWorkspace(this.indexPath) ||
      (fs.existsSync(this.indexPath) && fs.lstatSync(this.indexPath).isSymbolicLink())
    ) {
      throw new Error('Refusing unsafe or symlinked index file path.');
    }
    const tmpPath = `${this.indexPath}.tmp.${process.pid}.${Date.now()}`;
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, this.indexPath);
    this.cached = data;

    return {
      indexPath: this.indexPath,
      fileCount: files.length,
      indexedCount,
      reusedCount,
      removedCount,
      languages,
      durationMs: Date.now() - start,
    };
  }

  public status(): RepoIndexStatus {
    const data = this.load();
    if (!data) {
      return {
        exists: false,
        indexPath: this.indexPath,
        fileCount: 0,
        languages: {},
        topDirectories: [],
        recentGitChanges: [],
        staleCount: 0,
      };
    }

    let staleCount = 0;
    for (const f of data.files) {
      const full = path.join(this.workspaceDir, f.path);
      try {
        const st = fs.lstatSync(full);
        if (st.size !== f.sizeBytes || Math.abs(st.mtimeMs - f.mtimeMs) >= 1) {
          staleCount += 1;
        }
      } catch {
        staleCount += 1;
      }
    }

    const topDirectories = Object.entries(data.directoryMap)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([dir, files]) => ({ dir, files }));

    return {
      exists: true,
      indexPath: this.indexPath,
      builtAt: data.builtAt,
      fileCount: data.fileCount,
      languages: data.languages,
      topDirectories,
      recentGitChanges: data.recentGitChanges,
      staleCount,
    };
  }

  public search(query: string, limit = 15): RepoIndexSearchHit[] {
    const data = this.load() ?? (this.build(), this.cached!);
    const terms = Array.from(
      new Set(
        query
          .toLowerCase()
          .split(/[^a-z0-9_.-]+/)
          .filter((t) => t.length >= 2),
      ),
    );
    if (terms.length === 0) {
      return data.files
        .slice()
        .sort((a, b) => b.importanceScore - a.importanceScore || a.path.localeCompare(b.path))
        .slice(0, limit)
        .map((f) => ({
          path: f.path,
          score: f.importanceScore,
          language: f.language,
          isTest: f.isTest,
          isConfig: f.isConfig,
          matchedSymbols: f.symbols.slice(0, 5).map((s) => s.name),
          imports: f.imports,
        }));
    }

    const hits: RepoIndexSearchHit[] = [];
    for (const f of data.files) {
      if (isSensitiveBasename(f.path)) continue;
      const full = path.join(this.workspaceDir, f.path);
      if (this.permissions.isPathProtected(full)) continue;

      const lowPath = f.path.toLowerCase();
      let score = 0;
      const matchedSymbols: string[] = [];

      for (const term of terms) {
        if (lowPath.includes(term)) score += 6;
        for (const sym of f.symbols) {
          if (sym.name.toLowerCase().includes(term)) {
            score += sym.name.toLowerCase() === term ? 10 : 5;
            if (!matchedSymbols.includes(sym.name)) matchedSymbols.push(sym.name);
          }
        }
        for (const imp of f.imports) {
          if (imp.toLowerCase().includes(term)) score += 3;
        }
      }

      if (score > 0) {
        score += Math.round(f.importanceScore * 0.15);
        hits.push({
          path: f.path,
          score,
          language: f.language,
          isTest: f.isTest,
          isConfig: f.isConfig,
          matchedSymbols: matchedSymbols.slice(0, 8),
          imports: f.imports,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return hits.slice(0, limit);
  }

  public clear(): boolean {
    this.cached = undefined;
    if (!fs.existsSync(this.indexPath)) return false;
    const st = fs.lstatSync(this.indexPath);
    if (st.isSymbolicLink()) {
      throw new Error('Refusing to unlink symlinked index path.');
    }
    fs.unlinkSync(this.indexPath);
    return true;
  }
}
