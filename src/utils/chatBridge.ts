/**
 * Window events between the terminal panel and the chat. They keep the two
 * components independent: neither needs a reference to the other.
 */
export const CHAT_ADD_BLOCK_EVENT = 'ccui:chat-add-block';
export const TERMINAL_INSERT_EVENT = 'ccui:terminal-insert';

export type ChatAddBlockDetail = { text: string };
export type TerminalInsertDetail = { command: string };

/** Adds text to the chat composer as a collapsed block. */
export function sendTextToChat(text: string): void {
  if (!text) return;
  window.dispatchEvent(new CustomEvent<ChatAddBlockDetail>(CHAT_ADD_BLOCK_EVENT, { detail: { text } }));
}

/** Types a one-line command into the active terminal tab, without Enter. */
export function sendCommandToTerminal(command: string): void {
  if (!command) return;
  window.dispatchEvent(new CustomEvent<TerminalInsertDetail>(TERMINAL_INSERT_EVENT, { detail: { command } }));
}
