import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Keep the remembered windows out of the real data directory.
process.env.CLAUDE_CONTEXT_WINDOWS_FILE = path.join(os.tmpdir(), `ccui-context-windows-test-${process.pid}.json`);

import {
  buildClaudeContextBudget,
  getClaudeModelContextWindow,
  getReportedClaudeContextWindow,
  readReportedClaudeContextWindow,
  rememberClaudeContextWindow,
  resolveClaudeContextWindow,
} from '@/shared/utils.js';

const result = (modelUsage: Record<string, unknown> | undefined) => ({
  type: 'result',
  ...(modelUsage ? { modelUsage } : {}),
});

test('the main thread model picks its own window, not a subagent model', () => {
  const message = result({
    'claude-haiku-4-5': { contextWindow: 200_000 },
    'claude-sonnet-5-5[1m]': { contextWindow: 1_000_000 },
  });

  assert.equal(readReportedClaudeContextWindow(message, 'claude-sonnet-5-5'), 1_000_000);
  assert.equal(readReportedClaudeContextWindow(message, 'claude-haiku-4-5'), 200_000);
});

test('canonicalModel matches the bare id', () => {
  const message = result({
    'opus-alias': { contextWindow: 1_000_000, canonicalModel: 'claude-opus-5-5' },
    'claude-haiku-4-5': { contextWindow: 200_000 },
  });

  assert.equal(readReportedClaudeContextWindow(message, 'claude-opus-5-5'), 1_000_000);
});

test('a single billed model is used whatever it is called', () => {
  assert.equal(readReportedClaudeContextWindow(result({ 'local-model': { contextWindow: 32_000 } }), null), 32_000);
});

test('no window is read from non-result messages or results without one', () => {
  assert.equal(readReportedClaudeContextWindow({ type: 'assistant', modelUsage: { m: { contextWindow: 1 } } }, 'm'), null);
  assert.equal(readReportedClaudeContextWindow(result(undefined), 'm'), null);
  assert.equal(readReportedClaudeContextWindow(result({ m: { contextWindow: 0 } }), 'm'), null);
  // Two models, neither the main one: ambiguous, so no window.
  assert.equal(readReportedClaudeContextWindow(result({ a: { contextWindow: 1 }, b: { contextWindow: 2 } }), 'c'), null);
});

test('resolve falls back to CONTEXT_WINDOW, then 160000', () => {
  const previous = process.env.CONTEXT_WINDOW;
  try {
    delete process.env.CONTEXT_WINDOW;
    assert.equal(resolveClaudeContextWindow(null), 160_000);
    process.env.CONTEXT_WINDOW = '200000';
    assert.equal(resolveClaudeContextWindow(undefined), 200_000);
    assert.equal(resolveClaudeContextWindow(1_000_000), 1_000_000);
  } finally {
    if (previous === undefined) delete process.env.CONTEXT_WINDOW;
    else process.env.CONTEXT_WINDOW = previous;
  }
});

test('a remembered window is returned per session and invalid values are ignored', () => {
  rememberClaudeContextWindow('session-a', 1_000_000);
  rememberClaudeContextWindow('session-a', 0);
  rememberClaudeContextWindow('', 5);

  assert.equal(getReportedClaudeContextWindow('session-a'), 1_000_000);
  assert.equal(getReportedClaudeContextWindow('session-b'), undefined);
  assert.equal(getReportedClaudeContextWindow(null), undefined);
});

test('the context budget counts cached input, not only the uncached tail', () => {
  const usage = { input_tokens: 2, cache_creation_input_tokens: 1304, cache_read_input_tokens: 102192, output_tokens: 395 };
  const budget = buildClaudeContextBudget(usage, 1_000_000);
  assert.equal(budget?.used, 103_893);
  assert.equal(budget?.total, 1_000_000);
  assert.equal(budget?.cacheReadTokens, 102_192);
  assert.equal(budget?.windowReported, true);
});

test('without a reported window a context past the fallback assumes the 1M window', () => {
  const previous = process.env.CONTEXT_WINDOW;
  process.env.CONTEXT_WINDOW = '160000';
  try {
    assert.equal(buildClaudeContextBudget({ input_tokens: 1, cache_read_input_tokens: 500_000 }, null)?.total, 1_000_000);
    assert.equal(buildClaudeContextBudget({ input_tokens: 1, cache_read_input_tokens: 50_000 }, null)?.total, 160_000);
  } finally {
    if (previous === undefined) delete process.env.CONTEXT_WINDOW; else process.env.CONTEXT_WINDOW = previous;
  }
});

test('an empty or missing usage gives no budget', () => {
  assert.equal(buildClaudeContextBudget(null, 1_000_000), null);
  assert.equal(buildClaudeContextBudget({ input_tokens: 0, output_tokens: 0 }, 1_000_000), null);
});

test('a reported window is remembered for the model too, without the variant suffix', () => {
  rememberClaudeContextWindow('session-model-test', 1_000_000, 'claude-opus-5-5[1m]');
  assert.equal(getClaudeModelContextWindow('claude-opus-5-5'), 1_000_000);
  assert.equal(getClaudeModelContextWindow('claude-opus-5-5[1m]'), 1_000_000);
  assert.equal(getClaudeModelContextWindow('claude-haiku-4-5'), undefined);
});
