#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const realSelf = fs.realpathSync(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(path.dirname(realSelf), '..');
const pkgRootUrl = pathToFileURL(pkgRoot).href.replace(/\/$/, '') + '/';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@shellgpt/')) {
      const sub = specifier.slice('@shellgpt/'.length);
      const localEntry = path.join(pkgRoot, 'packages', sub, 'src', 'index.ts');
      if (fs.existsSync(localEntry)) {
        return nextResolve(pathToFileURL(localEntry).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (
      url.startsWith(pkgRootUrl) &&
      url.endsWith('.ts') &&
      url.toLowerCase().includes('/node_modules/')
    ) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, 'utf8');
      const stripped = stripTypeScriptTypes(raw, { mode: 'strip', sourceUrl: url });
      return { format: 'module', shortCircuit: true, source: stripped };
    }
    return nextLoad(url, context);
  },
});

const cliUrl = pathToFileURL(path.join(pkgRoot, 'apps', 'cli', 'src', 'index.ts')).href;
const mod = await import(cliUrl);
await mod.main(process.argv.slice(2));
