#!/usr/bin/env node
// Root build launcher for komalgill.ca -> dist/
// Delegates to the active edition build (Edition 01 — Assembly).
// Usage: node tools/build.mjs [--og] [--no-og] [--no-minify] [--out <dir>]

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ACTIVE_BUILD = join(ROOT, 'editions', '01', 'build.mjs');
const args = process.argv.slice(2);
const hasOut = args.includes('--out');
const forwarded = hasOut ? args : ['--out', join(ROOT, 'dist'), '--force', ...args];

const result = spawnSync(process.execPath, [ACTIVE_BUILD, ...forwarded], {
  cwd: ROOT,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
