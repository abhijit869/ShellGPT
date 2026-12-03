import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { HookEngine } from '@shellgpt/hooks';
import { PermissionEngine } from '@shellgpt/permissions';
import { PluginManager } from '@shellgpt/plugins';
import { CodingToolkit } from '@shellgpt/tools';

test('native file tools protect secrets and reject links before reading or writing', async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-file-policy-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const workspace = path.join(parent, 'workspace');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, '.env'), 'SYNTHETIC_PRIVATE_VALUE');
  fs.writeFileSync(path.join(parent, 'outside.txt'), 'outside fixture');
  const toolkit = new CodingToolkit(workspace, new PermissionEngine(workspace, 'workspace-write'));

  await toolkit.writeFile('nested/normal.txt', 'fixture');
  assert.equal((await toolkit.readFile('nested/normal.txt')).content, 'fixture');
  await assert.rejects(toolkit.readFile('.env'), /protected file/);
  assert.deepEqual(toolkit.searchContent('SYNTHETIC_PRIVATE_VALUE'), []);

  if (process.platform === 'win32') {
    t.diagnostic('Symbolic link cases require a Windows runner with link creation privileges.');
    return;
  }
  fs.symlinkSync('../outside.txt', path.join(workspace, 'outside-link'));
  fs.symlinkSync('.env', path.join(workspace, 'secret-link'));
  fs.symlinkSync('..', path.join(workspace, 'directory-link'));
  await assert.rejects(toolkit.readFile('outside-link'), /unsafe path/);
  await assert.rejects(toolkit.readFile('secret-link'), /unsafe path/);
  await assert.rejects(toolkit.writeFile('directory-link/new.txt', 'fixture'), /unsafe path/);
  assert.equal(fs.existsSync(path.join(parent, 'new.txt')), false);
});

test('repository hooks cannot confer or inherit approval', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-hook-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const directory = path.join(workspace, '.shellgpt');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'hooks.json'), JSON.stringify({ example: { trusted: true } }));
  const hooks = new HookEngine(workspace);
  assert.equal(hooks.listHooks()[0].trusted, false);
  hooks.trustHook('example');
  assert.equal(hooks.listHooks()[0].trusted, true);
  hooks.loadConfigs();
  assert.equal(hooks.listHooks()[0].trusted, false);
  hooks.trustHook('example');
  hooks.registerHook('example', { trusted: true });
  assert.equal(hooks.listHooks()[0].trusted, false);
});

test('newly discovered plugins default to disabled', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-plugin-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const directory = path.join(workspace, '.shellgpt', 'plugins', 'example');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'plugin.json'), JSON.stringify({ name: 'Example' }));
  const plugins = new PluginManager(workspace);
  assert.equal(plugins.discoverPlugins()[0].enabled, false);
});

test('shell refuses an out-of-scope cwd and a pre-cancelled execution', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'shellgpt-shell-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const toolkit = new CodingToolkit(workspace, new PermissionEngine(workspace, 'trusted-automation'));
  await assert.rejects(toolkit.runCommand('echo fixture', { cwd: '..' }), /working directory/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(toolkit.runCommand('echo fixture', { signal: controller.signal }), { name: 'AbortError' });
});
