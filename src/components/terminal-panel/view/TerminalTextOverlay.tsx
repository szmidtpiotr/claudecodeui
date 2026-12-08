import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Loader2, MessageSquarePlus, X } from 'lucide-react';

import { copyTextToClipboard } from '../../../utils/clipboard';
import { readTabText } from '../api/terminalTabsApi';

const OVERLAY_LINES = 500;

type TerminalTextOverlayProps = {
  sessionId: string;
  tab: number;
  onSendToChat: (text: string) => void;
  onClose: () => void;
};

/**
 * The terminal's text as a plain page: xterm draws on a canvas, so phones
 * cannot select in it. Here the system's own selection gestures work.
 */
export default function TerminalTextOverlay({ sessionId, tab, onSendToChat, onClose }: TerminalTextOverlayProps) {
  const { t } = useTranslation('chat');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let cancelled = false;
    readTabText(sessionId, tab, OVERLAY_LINES)
      .then((value) => {
        if (!cancelled) setText(value);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, tab]);

  // The newest output is at the bottom.
  useEffect(() => {
    const pre = preRef.current;
    if (pre && text !== null) pre.scrollTop = pre.scrollHeight;
  }, [text]);

  /** The selection inside the text, or all of it when nothing is selected. */
  const chosenText = useCallback((): string => {
    const selection = window.getSelection();
    const pre = preRef.current;
    if (selection && pre && !selection.isCollapsed && pre.contains(selection.anchorNode)) {
      const selected = selection.toString();
      if (selected.trim()) return selected;
    }
    return text ?? '';
  }, [text]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-gray-950/95">
      <div className="flex shrink-0 items-center gap-1 border-b border-gray-700 px-2 py-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate text-gray-400">
          {t('terminalPanel.overlay.hint', { defaultValue: 'Select text, then send it to the chat or copy it.' })}
        </span>
        <button
          type="button"
          disabled={!text}
          onClick={() => {
            const chosen = chosenText();
            if (chosen) onSendToChat(chosen);
          }}
          className="flex items-center gap-1 rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700 disabled:opacity-40"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          {t('terminalPanel.toChat', { defaultValue: 'To chat' })}
        </button>
        <button
          type="button"
          disabled={!text}
          onClick={() => {
            void copyTextToClipboard(chosenText()).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            });
          }}
          className="flex items-center gap-1 rounded bg-gray-700 px-2 py-1 text-gray-100 hover:bg-gray-600 disabled:opacity-40"
        >
          <Copy className="h-3.5 w-3.5" />
          {copied
            ? t('codeBlock.copied', { defaultValue: 'Copied' })
            : t('terminalPanel.overlay.copy', { defaultValue: 'Copy' })}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-gray-300 hover:bg-gray-700"
          title={t('terminalPanel.overlay.close', { defaultValue: 'Close' })}
          aria-label={t('terminalPanel.overlay.close', { defaultValue: 'Close' })}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {error ? (
        <div role="alert" className="p-3 text-sm text-red-300">
          {t('terminalPanel.overlay.failed', { defaultValue: 'Could not read the terminal' })}: {error}
        </div>
      ) : text === null ? (
        <div className="flex flex-1 items-center justify-center text-gray-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : (
        <pre
          ref={preRef}
          className="min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-gray-100"
          style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
        >
          {text}
        </pre>
      )}
    </div>
  );
}
