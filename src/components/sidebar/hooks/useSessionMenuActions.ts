import { useRef, useState } from 'react';

import type { LLMProvider } from '../../../types/app';
import { api } from '../../../utils/api';
import { copyTextToClipboard } from '../../../utils/clipboard';

type CopyState = 'loading' | 'idle' | 'copying' | 'copied' | 'error';
type TitleState = 'idle' | 'generating' | 'error';

export const PROVIDER_LABELS: Record<LLMProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  azure: 'Azure',
};

/**
 * State behind the "Copy session ID" and "Generate title" entries of a
 * session's "..." menu. Shared by the project list rows and the "Recent
 * sessions" rows so both menus behave the same.
 */
export function useSessionMenuActions(sessionId: string, provider: LLMProvider) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [titleState, setTitleState] = useState<TitleState>('idle');
  const [providerSessionId, setProviderSessionId] = useState<string | null>(null);
  const providerIdRequestRef = useRef(0);
  const providerLabel = PROVIDER_LABELS[provider] ?? provider;

  const loadProviderSessionId = async () => {
    const requestId = ++providerIdRequestRef.current;
    setCopyState('loading');
    try {
      const response = await api.providerSessionId(sessionId);
      const payload = await response.json();
      const loadedSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof loadedSessionId !== 'string' || !loadedSessionId) {
        throw new Error('Provider session ID is unavailable');
      }

      if (requestId !== providerIdRequestRef.current) return;
      setProviderSessionId(loadedSessionId);
      setCopyState('idle');
    } catch {
      if (requestId !== providerIdRequestRef.current) return;
      setProviderSessionId(null);
      setCopyState('error');
    }
  };

  /** Call when the menu opens or closes: opening fetches the provider id to copy. */
  const setOptionsOpen = (open: boolean) => {
    if (open) {
      setProviderSessionId(null);
      void loadProviderSessionId();
    } else {
      providerIdRequestRef.current += 1;
      setCopyState('idle');
      setProviderSessionId(null);
    }
  };

  const copyProviderSessionId = async () => {
    if (!providerSessionId) {
      setCopyState('error');
      return;
    }

    setCopyState('copying');
    const didCopy = await copyTextToClipboard(providerSessionId);
    setCopyState(didCopy ? 'copied' : 'error');
  };

  const handleCopyAction = () => {
    if (copyState === 'error' && !providerSessionId) {
      void loadProviderSessionId();
    } else {
      void copyProviderSessionId();
    }
  };

  // Regenerating always passes `force`: the user asking for a new title is an
  // explicit override of whatever title is currently stored.
  const regenerateTitle = async () => {
    if (titleState === 'generating') {
      return;
    }

    setTitleState('generating');
    try {
      const response = await api.generateSessionTitle(sessionId, true);
      const payload = await response.json();
      setTitleState(response.ok && payload?.data?.title ? 'idle' : 'error');
    } catch {
      setTitleState('error');
    }
  };

  const isTitleGenerating = titleState === 'generating';
  const titleLabel = isTitleGenerating
    ? 'Generating title…'
    : titleState === 'error'
      ? "Couldn't generate a title"
      : 'Generate title';

  const isCopyPending = copyState === 'loading' || copyState === 'copying';
  const isCopied = copyState === 'copied';
  const copyLabel = copyState === 'loading'
    ? `Loading ${providerLabel} session ID…`
    : copyState === 'copied'
      ? `${providerLabel} session ID copied`
      : copyState === 'error'
        ? providerSessionId
          ? `Couldn't copy ${providerLabel} session ID`
          : `${providerLabel} session ID unavailable`
        : `Copy ${providerLabel} session ID`;

  return {
    providerLabel,
    setOptionsOpen,
    handleCopyAction,
    regenerateTitle,
    isTitleGenerating,
    titleLabel,
    titleFailed: titleState === 'error',
    isCopyPending,
    isCopied,
    copyFailed: copyState === 'error',
    copyLabel,
  };
}
