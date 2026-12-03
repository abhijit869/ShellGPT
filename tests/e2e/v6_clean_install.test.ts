import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runtimeEnvironment } from '../../packages/config/src/index.ts';

test('V6 Clean Package Installation: packs clean tarball, audits contents, and runs CLI commands outside dev repo', () => {
  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-v6-clean-'));
  const cacheDir = path.join(tmpRoot, 'npm-cache');
  const packDir = path.join(tmpRoot, 'pack');
  const installPrefix = path.join(tmpRoot, 'installed');
  const cleanWorkspace = path.join(tmpRoot, 'user-project');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(installPrefix, { recursive: true });
  fs.mkdirSync(cleanWorkspace, { recursive: true });

  try {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const env = runtimeEnvironment({
      ...process.env,
      npm_config_cache: cacheDir,
      npm_config_update_notifier: 'false',
    });

    const packOut = execFileSync(npmBin, ['pack', '--pack-destination', packDir, '--json'], {
      cwd: rootDir,
      encoding: 'utf8',
      env,
      shell: process.platform === 'win32',
    });
    const packMeta = JSON.parse(packOut) as Array<{ filename: string }>;
    const tgzPath = path.join(packDir, packMeta[0].filename);
    assert.ok(fs.existsSync(tgzPath), 'Expected tarball to be generated');

    const tarList = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean);

    // Must include CLI executable, packages, skills, templates, docs, notices
    const requiredEntries = [
      'package/bin/bootstrap.mjs',
      'package/bin/shellgpt',
      'package/bin/shellgpt.cmd',
      'package/apps/cli/src/index.ts',
      'package/packages/core/src/index.ts',
      'package/skills/code-generation/SKILL.md',
      'package/templates/shellgpt.config.yaml',
      'package/.env.example',
      'package/LICENSE',
      'package/THIRD_PARTY_NOTICES.md',
    ];
    for (const reqEntry of requiredEntries) {
      assert.ok(tarList.includes(reqEntry), `Missing required packaged file: ${reqEntry}`);
    }

    // Must NOT contain private credentials, SQLite DBs, test suites, logs, or raw upstream tree TSVs
    for (const forbiddenRx of [
      /^package\/\.env$/,
      /^package\/\.shellgpt\//,
      /^package\/tests\//,
      /^package\/\.github\//,
      /\.db(?:-wal|-shm)?$/,
      /secrets\.enc$/,
      /\.local-key$/,
      /-tracked-tree\.tsv$/,
    ]) {
      const bad = tarList.filter((e) => forbiddenRx.test(e));
      assert.deepEqual(bad, [], `Tarball contains forbidden artifact matching ${forbiddenRx}: ${bad.join(', ')}`);
    }

    // Simulate clean standalone package installation outside repo (offline container uses installed third-party deps)
    const nmRoot = path.join(installPrefix, 'node_modules');
    const pkgDest = path.join(nmRoot, 'shellgpt-monorepo');
    const binDir = path.join(nmRoot, '.bin');
    fs.mkdirSync(pkgDest, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    execFileSync('tar', ['-xzf', tgzPath, '-C', pkgDest, '--strip-components=1'], {
      encoding: 'utf8',
    });

    // Provide third-party dependencies only (NEVER linking @shellgpt workspace symlinks!)
    const sourceNm = path.join(rootDir, 'node_modules');
    for (const depName of fs.readdirSync(sourceNm)) {
      if (depName === '@shellgpt' || depName === '.bin' || depName === 'shellgpt-monorepo') continue;
      fs.symlinkSync(path.join(sourceNm, depName), path.join(nmRoot, depName), 'junction');
    }

    const binWrapper = path.join(binDir, 'shellgpt');
    fs.symlinkSync(path.join(pkgDest, 'bin', 'bootstrap.mjs'), binWrapper);
    fs.chmodSync(path.join(pkgDest, 'bin', 'bootstrap.mjs'), 0o755);

    const runInstalled = (cliArgs: string[]): string =>
      execFileSync(process.execPath, ['--no-warnings', binWrapper, ...cliArgs], {
        cwd: cleanWorkspace,
        encoding: 'utf8',
        env: runtimeEnvironment({
          ...process.env,
          HOME: path.join(tmpRoot, 'clean-home'),
        }),
      });

    const verOut = runInstalled(['--version']);
    assert.match(verOut, /ShellGPT v1\.0\.0/);

    const helpOut = runInstalled(['--help']);
    assert.match(helpOut, /shellgpt runtime/);
    assert.match(helpOut, /shellgpt verify live/);

    const docOut = runInstalled(['doctor', '--json']);
    const docParsed = JSON.parse(docOut) as { version: string; skillsCount: number };
    assert.equal(docParsed.version, '1.0.0');
    assert.ok(docParsed.skillsCount >= 13);

    const setupOut = runInstalled(['setup', '--dry-run', '--json']);
    const setupParsed = JSON.parse(setupOut) as { dryRun: boolean; status: string };
    assert.equal(setupParsed.dryRun, true);
    assert.equal(setupParsed.status, 'planned');

    const rtOut = runInstalled(['runtime', 'list', '--json']);
    const rtParsed = JSON.parse(rtOut) as { runtimes: Array<{ runtimeId: string }> };
    assert.equal(rtParsed.runtimes.length, 5);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
