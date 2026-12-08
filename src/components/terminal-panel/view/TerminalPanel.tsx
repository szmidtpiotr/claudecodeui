import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TouchEvent as ReactTouchEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, MessageSquarePlus, PanelRightClose, Plus, TextSelect, X } from 'lucide-react';

import Shell from '../../shell/view/Shell';
import type { Project } from '../../../types/app';
import { sendTextToChat } from '../../../utils/chatBridge';
import type { TerminalPanelController } from '../hooks/useTerminalPanel';
import { pruneSelections } from '../utils/terminalPanelState';

import TerminalTextOverlay from './TerminalTextOverlay';

// Holding a finger this long on the terminal opens the text overlay.
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;

type TerminalPanelProps = {
  panel: TerminalPanelController;
  selectedProject: Project;
  isMobile: boolean;
  /** False while another main tab (files, git…) is shown: stay mounted, hidden. */
  isVisible: boolean;
};

type TabShellProps = {
  selectedProject: Project;
  sessionId: string;
  tab: number;
  /** Just added here: the first connect may create the tmux session. */
  create: boolean;
  isActive: boolean;
  onSelectionChange: (tab: number, text: string) => void;
  onLongPress: () => void;
  onError: (message: string) => void;
  onExited: (tab: number) => void;
  onSocketClosed: () => void;
};

function TabShell({
  selectedProject,
  sessionId,
  tab,
  create,
  isActive,
  onSelectionChange,
  onLongPress,
  onError,
  onExited,
  onSocketClosed,
}: TabShellProps) {
  const terminalTab = useMemo(() => ({ sessionId, tab, create }), [sessionId, tab, create]);
  const handleExited = useCallback(() => onExited(tab), [onExited, tab]);
  // A hidden tab has no size to give tmux: it connects the first time it is shown.
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  useEffect(() => {
    if (isActive) setHasBeenActive(true);
  }, [isActive]);
  const handleSelection = useCallback((text: string) => onSelectionChange(tab, text), [onSelectionChange, tab]);

  // Long press on a touch screen (xterm itself has no touch selection).
  const pressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancelPress = useCallback(() => {
    if (pressRef.current) {
      window.clearTimeout(pressRef.current.timer);
      pressRef.current = null;
    }
  }, []);
  useEffect(() => cancelPress, [cancelPress]);
  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    cancelPress();
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    pressRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      timer: window.setTimeout(() => {
        pressRef.current = null;
        onLongPress();
      }, LONG_PRESS_MS),
    };
  };
  const handleTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    const touch = event.touches[0];
    if (press && touch && Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > LONG_PRESS_SLOP_PX) {
      cancelPress();
    }
  };

  return (
    <div
      className={isActive ? 'h-full w-full' : 'hidden'}
      onTouchStartCapture={handleTouchStart}
      onTouchMoveCapture={handleTouchMove}
      onTouchEndCapture={cancelPress}
      onTouchCancelCapture={cancelPress}
    >
      <Shell
        selectedProject={selectedProject}
        terminalTab={terminalTab}
        autoConnect={hasBeenActive}
        isActive={isActive}
        onSelectionChange={handleSelection}
        onServerError={onError}
        onTabExited={handleExited}
        onTabSocketClosed={onSocketClosed}
      />
    </div>
  );
}

export default function TerminalPanel({ panel, selectedProject, isMobile, isVisible }: TerminalPanelProps) {
  const { t } = useTranslation('chat');
  const { sessionId, tabs, activeTab } = panel;
  const [selections, setSelections] = useState<Record<number, string>>({});
  const [overlayTab, setOverlayTab] = useState<number | null>(null);

  const handleSelectionChange = useCallback((tab: number, text: string) => {
    setSelections((previous) => (previous[tab] === text ? previous : { ...previous, [tab]: text }));
  }, []);

  // The overlay and selections belong to the conversation's tabs.
  useEffect(() => {
    setSelections({});
    setOverlayTab(null);
  }, [sessionId]);

  // A closed or ended tab takes its selection (and its overlay) with it.
  useEffect(() => {
    setSelections((previous) => pruneSelections(previous, tabs));
    setOverlayTab((previous) => (previous !== null && !tabs.includes(previous) ? null : previous));
  }, [tabs]);

  const activeSelection = activeTab !== null ? selections[activeTab] ?? '' : '';

  const sendToChat = useCallback(
    (text: string) => {
      sendTextToChat(text);
      setOverlayTab(null);
      // On a phone the panel covers the chat: go back to it.
      if (isMobile) panel.close();
    },
    [isMobile, panel],
  );

  // Any tab's connection closing may mean tabs changed elsewhere: re-read the list.
  const { refreshTabs } = panel;
  const refreshAfterClose = useCallback(() => {
    void refreshTabs();
  }, [refreshTabs]);

  const openOverlay = useCallback(() => {
    if (activeTab !== null) setOverlayTab(activeTab);
  }, [activeTab]);

  if (!panel.isOpen) {
    return null;
  }

  const handleAdd = () => {
    panel.addTab().catch((err: unknown) => panel.setError(err instanceof Error ? err.message : String(err)));
  };

  const desktopStyle = isMobile ? undefined : { width: panel.width, minWidth: 280, flexShrink: 1 };

  return (
    <div
      ref={panel.panelRef}
      style={desktopStyle}
      className={`relative min-h-0 flex-col overflow-hidden border-border/60 bg-gray-900 ${
        isMobile ? 'w-full flex-1' : 'border-l'
      } ${isVisible ? 'flex' : 'hidden'}`}
    >
      {!isMobile && (
        <div
          role="separator"
          aria-orientation="vertical"
          onMouseDown={panel.startResize}
          className="absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize hover:bg-blue-500/40"
          title={t('terminalPanel.resize', { defaultValue: 'Drag to resize' })}
        />
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-gray-700/80 bg-gray-800 px-2 py-1">
        {isMobile && (
          <button
            type="button"
            onClick={panel.close}
            className="mr-1 flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-200 hover:bg-gray-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t('terminalPanel.backToChat', { defaultValue: 'Chat' })}
          </button>
        )}

        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab === activeTab;
            return (
              <div
                key={tab}
                className={`flex shrink-0 items-center rounded text-xs ${
                  isActive ? 'bg-gray-700 text-white' : 'text-gray-400 hover:bg-gray-700/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => panel.setActiveTab(tab)}
                  className="px-2 py-1 font-mono"
                  title={t('terminalPanel.tabTitle', { tab, defaultValue: 'Terminal {{tab}}' })}
                >
                  {tab}
                </button>
                <button
                  type="button"
                  onClick={() => void panel.closeTab(tab)}
                  className="rounded px-1 py-1 text-gray-400 hover:text-red-300"
                  title={t('terminalPanel.closeTab', { tab, defaultValue: 'Close terminal {{tab}} (ends it)' })}
                  aria-label={t('terminalPanel.closeTab', { tab, defaultValue: 'Close terminal {{tab}} (ends it)' })}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={handleAdd}
            disabled={!sessionId || !panel.tabsLoaded}
            className="shrink-0 rounded px-1.5 py-1 text-gray-300 hover:bg-gray-700 disabled:opacity-40"
            title={t('terminalPanel.newTab', { defaultValue: 'New terminal' })}
            aria-label={t('terminalPanel.newTab', { defaultValue: 'New terminal' })}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={openOverlay}
          disabled={activeTab === null || !sessionId}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-40"
          title={t('terminalPanel.selectTitle', { defaultValue: 'Show the terminal text to select from' })}
        >
          <TextSelect className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t('terminalPanel.select', { defaultValue: 'Select' })}</span>
        </button>
        <button
          type="button"
          onClick={() => sendToChat(activeSelection)}
          disabled={!activeSelection}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-40"
          title={t('terminalPanel.toChatTitle', { defaultValue: 'Send the selected text to the chat (Shift+drag selects)' })}
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t('terminalPanel.toChat', { defaultValue: 'To chat' })}</span>
        </button>

        {!isMobile && (
          <button
            type="button"
            onClick={panel.close}
            className="shrink-0 rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-gray-200"
            title={t('terminalPanel.hide', { defaultValue: 'Hide the terminal panel (terminals keep running)' })}
            aria-label={t('terminalPanel.hide', { defaultValue: 'Hide the terminal panel (terminals keep running)' })}
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        )}
      </div>

      {panel.error && (
        <div role="alert" className="flex shrink-0 items-center gap-2 bg-red-900/40 px-3 py-1 text-xs text-red-200">
          <span className="min-w-0 flex-1 truncate">{panel.error}</span>
          <button type="button" onClick={() => panel.setError(null)} className="text-red-200 hover:text-white">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {!sessionId ? (
          <div className="flex h-full items-center justify-center p-4 text-center text-sm text-gray-400">
            {t('terminalPanel.needsSession', { defaultValue: 'Send a message first: terminals belong to a conversation.' })}
          </div>
        ) : tabs.length === 0 ? (
          <div className="flex h-full items-center justify-center p-4">
            <button
              type="button"
              onClick={handleAdd}
              disabled={!panel.tabsLoaded}
              className="flex items-center gap-2 rounded-md bg-gray-700 px-3 py-2 text-sm text-gray-100 hover:bg-gray-600 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              {t('terminalPanel.newTab', { defaultValue: 'New terminal' })}
            </button>
          </div>
        ) : (
          tabs.map((tab) => (
            <TabShell
              key={`${sessionId}:${tab}`}
              selectedProject={selectedProject}
              sessionId={sessionId}
              tab={tab}
              create={panel.freshTabs.includes(tab)}
              isActive={isVisible && tab === activeTab}
              onSelectionChange={handleSelectionChange}
              onLongPress={openOverlay}
              onError={panel.setError}
              onExited={panel.removeTab}
              onSocketClosed={refreshAfterClose}
            />
          ))
        )}

        {sessionId && overlayTab !== null && (
          <TerminalTextOverlay
            key={`${sessionId}:${overlayTab}`}
            sessionId={sessionId}
            tab={overlayTab}
            onSendToChat={sendToChat}
            onClose={() => setOverlayTab(null)}
          />
        )}
      </div>
    </div>
  );
}
