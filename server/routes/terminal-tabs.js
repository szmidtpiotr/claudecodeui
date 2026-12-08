import express from 'express';

import {
  captureTerminalTab,
  insertIntoTerminalTab,
  isInsertableText,
  killTerminalTab,
  listTerminalTabs,
  nextFreeTab,
  parseTabParams,
} from '../modules/websocket/index.js';

/**
 * Terminal tabs beside the chat (plain bash in tmux, one set per
 * conversation). Opening a tab is done by the shell websocket (`init` with
 * `terminalTab`); these routes list, read, type into and close them.
 */
const router = express.Router();

function readParams(req, res, { needsTab }) {
  const params = parseTabParams(req.params.sessionId, req.params.tab, req.query?.lines);
  if (!params || (needsTab && params.tab === null)) {
    res.status(400).json({ error: 'Invalid terminal tab' });
    return null;
  }
  return params;
}

// GET /api/terminal-tabs/:sessionId — the open tabs of a conversation
router.get('/:sessionId', (req, res) => {
  const params = readParams(req, res, { needsTab: false });
  if (!params) return;
  const tabs = listTerminalTabs(params.sessionId);
  res.json({ tabs, nextTab: nextFreeTab(tabs.map((entry) => entry.tab)) });
});

// GET /api/terminal-tabs/:sessionId/:tab/text?lines=500 — plain text of a tab
router.get('/:sessionId/:tab/text', (req, res) => {
  const params = readParams(req, res, { needsTab: true });
  if (!params) return;
  const text = captureTerminalTab(params.sessionId, params.tab, params.lines);
  if (text === null) {
    return res.status(404).json({ error: 'Terminal tab not found' });
  }
  res.json({ text });
});

// POST /api/terminal-tabs/:sessionId/:tab/insert { text } — types without Enter;
// 409 while a program other than the shell runs in the tab
router.post('/:sessionId/:tab/insert', (req, res) => {
  const params = readParams(req, res, { needsTab: true });
  if (!params) return;
  const text = req.body?.text;
  if (!isInsertableText(text)) {
    return res.status(400).json({ error: 'Text must be one line of at most 4000 characters, without control characters' });
  }
  const result = insertIntoTerminalTab(params.sessionId, params.tab, text);
  if (result === 'busy') {
    return res.status(409).json({ error: 'Terminal is busy: a program is running in it. Finish it first.' });
  }
  if (result === 'invalid') {
    return res.status(400).json({ error: 'Invalid terminal tab' });
  }
  if (result === 'missing') {
    return res.status(404).json({ error: 'Terminal tab not found' });
  }
  res.json({ ok: true });
});

// DELETE /api/terminal-tabs/:sessionId/:tab — closes the tab (kills its tmux session)
router.delete('/:sessionId/:tab', (req, res) => {
  const params = readParams(req, res, { needsTab: true });
  if (!params) return;
  res.json({ ok: killTerminalTab(params.sessionId, params.tab) });
});

export default router;
