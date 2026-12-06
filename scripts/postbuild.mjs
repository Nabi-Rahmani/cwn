#!/usr/bin/env node
import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binPath = path.join(root, 'dist', 'bin', 'cwn.js');
if (existsSync(binPath) && process.platform !== 'win32') {
  chmodSync(binPath, 0o755);
}
