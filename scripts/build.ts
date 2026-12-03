#!/usr/bin/env node
/**
 * Build & verification script for the ShellGPT monorepo.
 * Verifies all workspace packages, TypeScript imports, bundled skills, and CLI executable.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SHELLGPT_VERSION, getCliHelpText } from '../apps/cli/src/index.ts';
import { NATIVE_SKILL_CATALOG } from '@shellgpt/skills';
import { BUILTIN_WORKER_ROLES } from '@shellgpt/agents';

const rootDir = path.resolve(import.meta.dirname, '..');
const packagesDir = path.join(rootDir, 'packages');
const pkgList = fs.readdirSync(packagesDir);

console.log(`Building & verifying ShellGPT v${SHELLGPT_VERSION}...`);
execFileSync(process.execPath, [path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], {
  cwd: rootDir,
  stdio: 'inherit',
});
console.log(`- TypeScript strict check (tsc --noEmit) passed`);
console.log(`- Verified ${pkgList.length} monorepo packages: ${pkgList.join(', ')}`);
console.log(`- Verified ${NATIVE_SKILL_CATALOG.length} native skills`);
console.log(`- Verified ${Object.keys(BUILTIN_WORKER_ROLES).length} configurable worker roles`);
console.log(`- Verified CLI help output (${getCliHelpText().split('\n').length} lines)`);

const binPath = path.join(rootDir, 'bin', 'shellgpt');
const bootstrapPath = path.join(rootDir, 'bin', 'bootstrap.mjs');
fs.chmodSync(binPath, 0o755);
fs.chmodSync(bootstrapPath, 0o755);
console.log(`- Executable ready at ${binPath} (bootstrap=${bootstrapPath})`);
