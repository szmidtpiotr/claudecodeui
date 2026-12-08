import { MessageSquare, Terminal, SquareTerminal, Folder, GitBranch, ClipboardCheck, type LucideIcon } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip, PillBar, Pill } from '../../../../shared/view/ui';
import type { AppTab } from '../../../../types/app';
import type { TerminalPanelToggle } from '../../types/types';
import { usePlugins } from '../../../../contexts/PluginsContext';
import PluginIcon from '../../../plugins/view/PluginIcon';

type MainContentTabSwitcherProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  shouldShowTasksTab: boolean;
  terminalPanelToggle?: TerminalPanelToggle;
};

type BuiltInTab = {
  kind: 'builtin';
  id: AppTab;
  labelKey: string;
  icon: LucideIcon;
};

type PluginTab = {
  kind: 'plugin';
  id: AppTab;
  label: string;
  pluginName: string;
  iconFile: string;
};

type TabDefinition = BuiltInTab | PluginTab;

const BASE_TABS: BuiltInTab[] = [
  { kind: 'builtin', id: 'chat',  labelKey: 'tabs.chat',  icon: MessageSquare },
  { kind: 'builtin', id: 'shell', labelKey: 'tabs.shell', icon: Terminal },
  { kind: 'builtin', id: 'files', labelKey: 'tabs.files', icon: Folder },
  { kind: 'builtin', id: 'git',   labelKey: 'tabs.git',   icon: GitBranch },
];

const TASKS_TAB: BuiltInTab = {
  kind: 'builtin',
  id: 'tasks',
  labelKey: 'tabs.tasks',
  icon: ClipboardCheck,
};

export default function MainContentTabSwitcher({
  activeTab,
  setActiveTab,
  shouldShowTasksTab,
  terminalPanelToggle,
}: MainContentTabSwitcherProps) {
  const { t } = useTranslation();
  const { plugins } = usePlugins();

  let builtInTabs: BuiltInTab[] = [...BASE_TABS];
  if (shouldShowTasksTab) builtInTabs = [...builtInTabs, TASKS_TAB];

  const pluginTabs: PluginTab[] = plugins
    .filter((p) => p.enabled)
    // Notification-channel plugins render inside Settings → Notifications, not the top bar.
    .filter((p) => !p.capabilities?.includes('notificationChannel'))
    .map((p) => ({
      kind: 'plugin',
      id: `plugin:${p.name}` as AppTab,
      label: p.displayName,
      pluginName: p.name,
      iconFile: p.icon,
    }));

  const tabs: TabDefinition[] = [...builtInTabs, ...pluginTabs];

  // "CMD" is not a tab: it opens the terminal panel beside the chat, so it
  // switches to the chat first when another tab is showing.
  const renderTerminalPanelPill = () => {
    if (!terminalPanelToggle) return null;
    const { isOpen, isAvailable, onToggle } = terminalPanelToggle;
    const isActive = isOpen && activeTab === 'chat';
    const label = t('terminalPanel.tabLabel', { ns: 'chat', defaultValue: 'CMD' });
    const tooltip = isAvailable
      ? t('terminalPanel.toggle', { ns: 'chat', defaultValue: 'Terminal beside the chat' })
      : t('terminalPanel.sendMessageFirst', { ns: 'chat', defaultValue: 'Send a message first' });
    return (
      <Tooltip key="terminal-panel" content={tooltip} position="bottom">
        <Pill
          isActive={isActive}
          onClick={() => {
            if (!isAvailable) return;
            if (activeTab !== 'chat') {
              setActiveTab('chat');
              if (!isOpen) onToggle();
              return;
            }
            onToggle();
          }}
          // aria-disabled, not disabled: a disabled button gets no hover, so no tooltip.
          aria-disabled={!isAvailable}
          aria-pressed={isActive}
          aria-label={tooltip}
          className="px-2.5 py-[5px] aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
        >
          <SquareTerminal className="h-3.5 w-3.5" strokeWidth={isActive ? 2.2 : 1.8} />
          <span className="hidden lg:inline">{label}</span>
        </Pill>
      </Tooltip>
    );
  };

  return (
    <PillBar>
      {tabs.flatMap((tab) => {
        const isActive = tab.id === activeTab;
        const displayLabel = tab.kind === 'builtin' ? t(tab.labelKey) : tab.label;

        const pill = (
          <Tooltip key={tab.id} content={displayLabel} position="bottom">
            <Pill
              isActive={isActive}
              onClick={() => setActiveTab(tab.id)}
              className="px-2.5 py-[5px]"
            >
              {tab.kind === 'builtin' ? (
                <tab.icon className="h-3.5 w-3.5" strokeWidth={isActive ? 2.2 : 1.8} />
              ) : (
                <PluginIcon
                  pluginName={tab.pluginName}
                  iconFile={tab.iconFile}
                  className="flex h-3.5 w-3.5 items-center justify-center [&>svg]:h-full [&>svg]:w-full"
                />
              )}
              <span className="hidden lg:inline">{displayLabel}</span>
            </Pill>
          </Tooltip>
        );
        return tab.id === 'shell' ? [pill, renderTerminalPanelPill()] : [pill];
      })}
    </PillBar>
  );
}
