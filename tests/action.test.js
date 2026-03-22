/**
 * Tests for effector-action validation logic.
 *
 * We test the run() function directly by mocking environment variables
 * to simulate GitHub Actions inputs.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';

// Prevent auto-run in main.js
process.env.EFFECTOR_ACTION_TEST = '1';

const { run } = await import('../src/main.js');

const FIXTURES = join(import.meta.dirname, 'fixtures');

function setInputs(inputs) {
  for (const [key, value] of Object.entries(inputs)) {
    process.env[`INPUT_${key.toUpperCase().replace(/-/g, '_')}`] = value;
  }
}

function clearInputs() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('INPUT_')) delete process.env[key];
  }
}

// ─── Valid manifest ───────────────────────────────────────

test('valid manifest: zero errors and warnings', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'valid') });
  const result = await run();
  assert.strictEqual(result.errors, 0);
  assert.strictEqual(result.warnings, 0);
  assert.strictEqual(result.filesChecked, 1);
});

// ─── Invalid manifest ─────────────────────────────────────

test('invalid manifest: reports errors for missing required fields', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'invalid') });
  const result = await run();
  assert.ok(result.errors > 0, 'Should have at least one error');
});

test('invalid manifest: has schema-error code', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'invalid') });
  const result = await run();
  const allResults = result.results.flatMap(r => r.results);
  assert.ok(allResults.some(r => r.code === 'schema-error'));
});

// ─── Unknown types ────────────────────────────────────────

test('unknown-types: warns about non-standard types', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'unknown-types') });
  const result = await run();
  assert.ok(result.warnings > 0, 'Should warn about unknown types');
  const allResults = result.results.flatMap(r => r.results);
  assert.ok(allResults.some(r => r.code === 'unknown-type'));
});

test('unknown-types: detects all three unknown types', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'unknown-types') });
  const result = await run();
  const unknowns = result.results.flatMap(r => r.results).filter(r => r.code === 'unknown-type');
  assert.ok(unknowns.length >= 3, `Expected 3+ unknown type warnings, got ${unknowns.length}`);
});

// ─── Permission mismatch ──────────────────────────────────

test('perm-mismatch: warns about credential context without env-read', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'perm-mismatch') });
  const result = await run();
  const allResults = result.results.flatMap(r => r.results);
  assert.ok(allResults.some(r => r.code === 'perm-mismatch'));
});

// ─── All fixtures ─────────────────────────────────────────

test('all fixtures: finds all 4 effector.toml files', async () => {
  clearInputs();
  setInputs({ path: FIXTURES });
  const result = await run();
  assert.strictEqual(result.filesChecked, 4);
});

// ─── Empty directory ──────────────────────────────────────

test('empty directory: reports zero files', async () => {
  clearInputs();
  setInputs({ path: '/tmp' });
  const result = await run();
  assert.strictEqual(result.filesChecked, 0);
  assert.strictEqual(result.errors, 0);
});

// ─── JSON output mode ─────────────────────────────────────

test('json mode: produces valid output', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'valid'), json: 'true' });
  const result = await run();
  assert.strictEqual(result.errors, 0);
});

// ─── Outputs ──────────────────────────────────────────────

test('outputs: sets errors, warnings, and files-checked', async () => {
  clearInputs();
  setInputs({ path: join(FIXTURES, 'valid') });
  // Just verify run completes without throwing
  const result = await run();
  assert.ok('errors' in result);
  assert.ok('warnings' in result);
  assert.ok('filesChecked' in result);
});
