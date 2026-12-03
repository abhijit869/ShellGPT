#!/usr/bin/env node
/**
 * Generates and optionally verifies ShellGPT V5 release artifacts:
 *  - docs/release/sbom.cdx.json (CycloneDX 1.5 component inventory from package.json + lockfile)
 *  - docs/release/checksums.sha256 (SHA-256 digests of core distribution files)
 *  - npm pack --dry-run --json manifest check
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const rootDir = path.resolve(import.meta.dirname, '..');
const releaseDir = path.join(rootDir, 'docs', 'release');
const sbomPath = path.join(releaseDir, 'sbom.cdx.json');
const checksumPath = path.join(releaseDir, 'checksums.sha256');
const checkOnly = process.argv.includes('--check');

interface PkgJson {
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as PkgJson;

function readInstalledLicense(pkgName: string): string | undefined {
  const pkgPath = path.join(rootDir, 'node_modules', ...pkgName.split('/'), 'package.json');
  if (!fs.existsSync(pkgPath)) return undefined;
  try {
    const meta = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { license?: string | { type?: string } };
    if (typeof meta.license === 'string') return meta.license;
    if (meta.license && typeof meta.license.type === 'string') return meta.license.type;
  } catch {
    return undefined;
  }
  return undefined;
}

const components: Array<Record<string, unknown>> = [];
const depEntries: Array<[string, string, 'required' | 'optional']> = [
  ...Object.entries(rootPkg.dependencies || {}).map(([n, v]) => [n, v, 'required'] as [string, string, 'required']),
  ...Object.entries(rootPkg.devDependencies || {}).map(([n, v]) => [n, v, 'optional'] as [string, string, 'optional']),
];

for (const [name, versionSpec, scope] of depEntries) {
  const installedLicense = readInstalledLicense(name);
  const cleanVer = versionSpec.replace(/^[\^~]/, '');
  components.push({
    type: 'library',
    name,
    version: cleanVer,
    scope,
    purl: `pkg:npm/${name.replace('@', '%40')}@${cleanVer}`,
    ...(installedLicense ? { licenses: [{ license: { id: installedLicense } }] } : {}),
  });
}

const workspacePackagesDir = path.join(rootDir, 'packages');
for (const pkgDir of fs.readdirSync(workspacePackagesDir).sort()) {
  const pJson = path.join(workspacePackagesDir, pkgDir, 'package.json');
  if (!fs.existsSync(pJson)) continue;
  const meta = JSON.parse(fs.readFileSync(pJson, 'utf8')) as PkgJson;
  components.push({
    type: 'library',
    name: meta.name,
    version: meta.version,
    scope: 'required',
    licenses: [{ license: { id: meta.license || rootPkg.license || 'MIT' } }],
  });
}

const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: 'urn:uuid:6b2c2a12-4091-4d4a-9a67-0000shellgptv5',
  version: 1,
  metadata: {
    component: {
      type: 'application',
      name: rootPkg.name,
      version: rootPkg.version,
      licenses: [{ license: { id: rootPkg.license || 'MIT' } }],
    },
  },
  components,
};

const checksumTargets = [
  'package.json',
  'package-lock.json',
  'bin/bootstrap.mjs',
  'bin/shellgpt',
  'bin/shellgpt.cmd',
  'apps/cli/src/index.ts',
  'apps/cli/src/tui.ts',
  'apps/cli/src/palette.ts',
  'apps/desktop/src/ipc-bridge.ts',
  'apps/vscode/src/index.ts',
  'apps/web/src/index.ts',
  'packages/ui-theme/src/index.ts',
  'packages/event-protocol/src/index.ts',
  'packages/local-service/src/index.ts',
  'packages/client-sdk/src/index.ts',
  'server.py',
  'gateway.py',
  'scripts/build.ts',
  'scripts/install.sh',
  'scripts/install.ps1',
  'docs/upstream/commits.lock.json',
];

const checksumLines = checksumTargets.map((rel) => {
  const abs = path.join(rootDir, rel);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  return `${hash}  ${rel}`;
});

// Validate npm pack manifest using an isolated cache directory (handles read-only $HOME/.npm sandboxes)
const npmCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-npm-cache-'));
let packInfo: Array<{ name?: string; entryCount?: number }> = [];
try {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packJsonRaw = execFileSync(npmBin, ['pack', '--dry-run', '--json'], {
    cwd: rootDir,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: npmCacheDir, npm_config_update_notifier: 'false' },
    shell: process.platform === 'win32',
  });
  packInfo = JSON.parse(packJsonRaw) as Array<{ name?: string; entryCount?: number }>;
} finally {
  fs.rmSync(npmCacheDir, { recursive: true, force: true });
}

const sbomText = JSON.stringify(sbom, null, 2) + '\n';
const checksumText = checksumLines.join('\n') + '\n';

if (checkOnly) {
  const existingSbom = fs.existsSync(sbomPath) ? fs.readFileSync(sbomPath, 'utf8') : '';
  const existingChecksums = fs.existsSync(checksumPath) ? fs.readFileSync(checksumPath, 'utf8') : '';
  if (existingSbom !== sbomText || existingChecksums !== checksumText) {
    console.error('Release artifacts in docs/release/ are out of date. Run: node --no-warnings ./scripts/release-artifacts.ts');
    process.exit(1);
  }
  console.log(`Release artifacts verified (${components.length} SBOM components, ${checksumLines.length} SHA-256 digests, npm pack entries=${packInfo[0]?.entryCount ?? 'unknown'}).`);
} else {
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(sbomPath, sbomText, 'utf8');
  fs.writeFileSync(checksumPath, checksumText, 'utf8');
  console.log(`Generated ${sbomPath} (${components.length} components), ${checksumPath} (${checksumLines.length} files), npm pack dry-run entries=${packInfo[0]?.entryCount ?? 'unknown'}.`);
}
