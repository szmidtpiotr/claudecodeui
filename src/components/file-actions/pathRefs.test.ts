import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePathRef } from './pathRefs';

test('paths written by the agent become links', () => {
  const pdf = parsePathRef('.19:/home/claude/dane/rtk-pomiar-2026-12-04/raport-rtk-2026-12-04.pdf');
  assert.equal(pdf?.isLocal, true);
  assert.equal(pdf?.path, '/home/claude/dane/rtk-pomiar-2026-12-04/raport-rtk-2026-12-04.pdf');

  assert.equal(parsePathRef('.19:/tmp/rtkshook_debug.log')?.path, '/tmp/rtkshook_debug.log');
  assert.equal(parsePathRef('/home/claude/projects/x/src/a.ts:120:4')?.path, '/home/claude/projects/x/src/a.ts');
  assert.equal(parsePathRef('~/notes/todo.md')?.path, '~/notes/todo.md');

  const folder = parsePathRef('.170:/home/piotrszmidt/bench-cam/');
  assert.equal(folder?.isLocal, false);
  assert.equal(folder?.host, '.170');
  assert.equal(folder?.looksLikeDirectory, true);
  assert.equal(folder?.path, '/home/piotrszmidt/bench-cam');
});

test('commands and other inline code stay plain text', () => {
  for (const text of [
    'rtk gain',
    "sed -i 's|a|b|' raport.html",
    '/model',
    '/',
    'https://example.com/a/b',
    'src/foo.ts',
    'feat/chat-path-menu',
    'ls -la /home/claude',
    '$HOME/x/y',
  ]) {
    assert.equal(parsePathRef(text), null, text);
  }
});
