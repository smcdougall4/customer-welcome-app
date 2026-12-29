/*
 * Fixtures, tests and sources must not carry real personal data, tokens or captured raw events.
 * The only email allowed is the reserved example.com domain used by synthetic fixtures.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const SKIP = new Set(['node_modules', '.git', 'dist', '.parcel-cache', '.generated']);

async function files(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith('.env') || entry.name === '.aio') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await files(path));
    else if (/\.(js|jsx|ts|tsx|json|ya?ml|md)$/.test(entry.name) && entry.name !== 'package-lock.json') out.push(path);
  }
  return out;
}

test('no real emails, tokens or raw event captures in the repository sources and fixtures', async () => {
  const offenders = [];
  for (const path of [...await files(join(root, 'src')), ...await files(join(root, 'test')), ...await files(join(root, 'scripts'))]) {
    const text = await readFile(path, 'utf8');
    const rel = relative(root, path);
    for (const email of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []) {
      if (!/@example\.(com|org|net)$/.test(email)) offenders.push(`${rel}: email ${email}`);
    }
    if (/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text)) offenders.push(`${rel}: JWT-like token`);
    if (/Bearer [A-Za-z0-9._-]{20,}/.test(text)) offenders.push(`${rel}: bearer token`);
    if (/"(firstname|lastname|street|telephone)"\s*:/.test(text)) offenders.push(`${rel}: customer profile field`);
    if (/"event_id"\s*:\s*"[0-9a-f-]{36}"/.test(text)) offenders.push(`${rel}: captured I/O event`);
  }
  assert.deepEqual(offenders, []);
});
