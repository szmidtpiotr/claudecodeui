/**
 * Code blocks in chat answers that can go to the terminal panel with "▶":
 * shell languages (or no language) and exactly one line, so nothing can run
 * by itself — the command is typed without Enter.
 */
const SHELL_LANGUAGES = new Set(['', 'bash', 'sh', 'shell', 'console', 'zsh']);

export const isRunnableCommand = (language: string | undefined, raw: string): boolean => {
  if (!SHELL_LANGUAGES.has((language ?? '').toLowerCase())) return false;
  // A fenced block arrives with its closing newline; only inner lines count.
  const command = raw.trim();
  // Any control character but Tab is refused by the server (Ctrl-O, for one,
  // makes bash run the line), so such a block gets no button either.
  // eslint-disable-next-line no-control-regex
  return command !== '' && command.length <= 4000 && !/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(command);
};

/** The command to type: trimmed, and without the `$ ` prompt of console blocks. */
export const commandFromBlock = (language: string | undefined, raw: string): string => {
  const command = raw.trim();
  if ((language ?? '').toLowerCase() === 'console' && command.startsWith('$ ')) {
    return command.slice(2).trim();
  }
  return command;
};

/** "▶" is shown only for a runnable block in a conversation that has an id. */
export const canRunInTerminal = (
  sessionId: string | null | undefined,
  language: string | undefined,
  raw: string,
): boolean => Boolean(sessionId) && isRunnableCommand(language, raw);
