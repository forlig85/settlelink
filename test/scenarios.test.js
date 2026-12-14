import test from 'node:test';
import assert from 'node:assert/strict';
import { runScenarios } from '../src/scenarios.js';

const results = await runScenarios();

for (const result of results) {
  test(result.name, () => {
    assert.ok(result.passed, result.detail);
  });
}

test('suite coverage', () => {
  assert.ok(results.length >= 12, `expected at least 12 checks, found ${results.length}`);
});
