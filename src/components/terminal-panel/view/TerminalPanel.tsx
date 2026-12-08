import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, PanelRightClose, Plus, X } from 'lucide-react';

import Shell from '../../shell/view/Shell';
import type { Project } from '../../../types/app';
import type { TerminalPanelController } from '../hooks/useTerminalPanel';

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
  isActive: boolean;
};

function TabShell({ selectedProject, sessionId, tab, isActive }: TabShellProps) {
  const terminalTab = useMemo(() => ({ sessionId, tab }), [sessionId, tab]);
  return (
    <div className={isActive ? 'h-full w-full' : 'hidden'}>
      <Shell selectedProject={selectedProject} terminalTab={terminalTab} autoConnect isActive={isActive} />
    </div>
  );
}

export default function TerminalPanel({ panel, selectedProject, isMobile, isVisible }: TerminalPanelProps) {
  const { t } = useTranslation('chat');
  const { sessionId, tabs, activeTab } = panel;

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
            disabled={!sessionId}
            className="shrink-0 rounded px-1.5 py-1 text-gray-300 hover:bg-gray-700 disabled:opacity-40"
            title={t('terminalPanel.newTab', { defaultValue: 'New terminal' })}
            aria-label={t('terminalPanel.newTab', { defaultValue: 'New terminal' })}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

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
              className="flex items-center gap-2 rounded-md bg-gray-700 px-3 py-2 text-sm text-gray-100 hover:bg-gray-600"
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
              isActive={isVisible && tab === activeTab}
            />
          ))
        )}
      </div>
    </div>
  );
}
