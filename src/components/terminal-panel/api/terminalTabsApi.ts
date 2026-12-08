import { authenticatedFetch } from '../../../utils/api';

export type TerminalTabInfo = { tab: number; cwd: string };

const base = (sessionId: string) => `/api/terminal-tabs/${encodeURIComponent(sessionId)}`;

export class TerminalTabsError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const failure = async (response: Response): Promise<TerminalTabsError> => {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  return new TerminalTabsError(
    response.status,
    typeof body.error === 'string' ? body.error : `HTTP ${response.status}`,
  );
};

/** Tabs of a conversation that tmux keeps running, plus the next free number. */
export async function listTabs(sessionId: string): Promise<{ tabs: TerminalTabInfo[]; nextTab: number }> {
  const response = await authenticatedFetch(base(sessionId));
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { tabs?: unknown; nextTab?: unknown };
  const tabs = Array.isArray(body.tabs)
    ? body.tabs.filter(
        (item): item is TerminalTabInfo =>
          Boolean(item) && typeof (item as TerminalTabInfo).tab === 'number',
      )
    : [];
  return { tabs, nextTab: typeof body.nextTab === 'number' ? body.nextTab : 1 };
}

/** Plain text (no colour codes) of a tab's screen and recent history. */
export async function readTabText(sessionId: string, tab: number, lines: number): Promise<string> {
  const response = await authenticatedFetch(`${base(sessionId)}/${tab}/text?lines=${lines}`);
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { text?: unknown };
  return typeof body.text === 'string' ? body.text : '';
}

/** Types text into a tab without pressing Enter. 404: the tab's tmux session does not exist yet. */
export async function insertIntoTab(sessionId: string, tab: number, text: string): Promise<void> {
  const response = await authenticatedFetch(`${base(sessionId)}/${tab}/insert`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
  if (!response.ok) throw await failure(response);
}

/** Ends a tab's tmux session. */
export async function closeTab(sessionId: string, tab: number): Promise<void> {
  const response = await authenticatedFetch(`${base(sessionId)}/${tab}`, { method: 'DELETE' });
  if (!response.ok) throw await failure(response);
}
