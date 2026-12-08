import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';

import { TERMINAL_INSERT_EVENT, type TerminalInsertDetail } from '../../../utils/chatBridge';
import {
  TerminalTabsError,
  closeTab as closeTabRequest,
  insertIntoTab,
  listTabs,
} from '../api/terminalTabsApi';
import {
  MAX_TERMINAL_TAB,
  clampPanelWidth,
  confirmFreshTabs,
  mergeTabs,
  nextFreeTab,
  readPanelPrefs,
  isPanelOpenFor,
  rememberPanelOpen,
  shouldRetryInsert,
  tabAfterRemoval,
  writePanelPrefs,
} from '../utils/terminalPanelState';

/** Any part of the app can ask for the terminal panel to open. */
export const TERMINAL_PANEL_OPEN_EVENT = 'ccui:terminal-panel-open';

export const openTerminalPanel = (): void => {
  window.dispatchEvent(new CustomEvent(TERMINAL_PANEL_OPEN_EVENT));
};

// The chat column keeps at least this much room while the panel is dragged.
const MIN_CHAT_WIDTH = 200;

// A new tab's tmux session appears only once its terminal has connected.
const INSERT_RETRY_MS = 300;

const delay = (ms: number) => new Promise<void>((resolve) => {
  window.setTimeout(resolve, ms);
});

/**
 * Types into a tab, waiting while the server says the tab does not exist yet
 * (404). Any other refusal (409: a program is running there) is thrown at
 * once; its message ends up in the panel's error bar.
 */
async function insertWhenReady(sessionId: string, tab: number, text: string): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await insertIntoTab(sessionId, tab, text);
      return;
    } catch (err) {
      const status = err instanceof TerminalTabsError ? err.status : undefined;
      if (!shouldRetryInsert(status, Date.now() - started)) {
        throw err;
      }
    }
    await delay(INSERT_RETRY_MS);
  }
}

export type TerminalPanelController = {
  sessionId: string | null;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  width: number;
  panelRef: RefObject<HTMLDivElement>;
  startResize: (event: ReactMouseEvent<HTMLElement>) => void;
  tabs: number[];
  activeTab: number | null;
  setActiveTab: (tab: number) => void;
  addTab: () => Promise<number>;
  closeTab: (tab: number) => Promise<void>;
  /** Tabs added here that the server has not listed yet: they connect with `create: true`. */
  freshTabs: number[];
  /** False until the first tab list of this conversation came back: "+" waits for it. */
  tabsLoaded: boolean;
  /** The tab's process ended (server said so): drop it without asking the server. */
  removeTab: (tab: number) => void;
  /** Re-reads the conversation's tabs from the server (other devices may have changed them). */
  refreshTabs: () => Promise<number[] | null>;
  error: string | null;
  setError: (message: string | null) => void;
};

/** Focuses the visible tab's xterm (hidden tabs have no layout box). */
function focusActiveTerminal(panel: HTMLElement | null): void {
  const textareas = panel?.querySelectorAll<HTMLTextAreaElement>('textarea.xterm-helper-textarea') ?? [];
  for (const textarea of Array.from(textareas)) {
    if (textarea.closest('.hidden') === null) {
      textarea.focus();
      return;
    }
  }
}

/**
 * State of the terminal panel beside the chat: open/closed, width and the
 * conversation's tabs. Tabs are tmux sessions on the server; closing the
 * panel or switching conversation only detaches from them, the "×" of a tab
 * is the one thing that ends one.
 */
export function useTerminalPanel(sessionId: string | null, isMobile = false): TerminalPanelController {
  const [prefs] = useState(readPanelPrefs);
  // Open/closed is remembered per conversation (desktop; a phone starts on the chat).
  const [isOpen, setIsOpenState] = useState(() => !isMobile && isPanelOpenFor(sessionId));
  const [width, setWidth] = useState(prefs.width);
  const [serverTabs, setServerTabs] = useState<number[]>([]);
  const [localTabs, setLocalTabs] = useState<number[]>([]);
  const [activeTab, setActiveTabState] = useState<number | null>(null);
  const [tabsLoaded, setTabsLoaded] = useState(false);
  const tabsLoadedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const tabs = mergeTabs(serverTabs, localTabs);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const localTabsRef = useRef(localTabs);
  localTabsRef.current = localTabs;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    writePanelPrefs({ open: false, width });
  }, [width]);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  // Every change made here is remembered for this conversation (desktop only).
  const setIsOpen = useCallback((next: boolean | ((previous: boolean) => boolean)) => {
    setIsOpenState((previous) => {
      const value = typeof next === 'function' ? next(previous) : next;
      if (!isMobileRef.current) rememberPanelOpen(sessionIdRef.current, value);
      return value;
    });
  }, []);

  // Another conversation has its own tabs and its own open/closed state.
  useEffect(() => {
    setIsOpenState(!isMobileRef.current && isPanelOpenFor(sessionId));
    setServerTabs([]);
    setLocalTabs([]);
    tabsLoadedRef.current = false;
    setTabsLoaded(false);
    setActiveTabState(null);
    setError(null);
  }, [sessionId]);

  const refreshTabs = useCallback(async (): Promise<number[] | null> => {
    const currentSession = sessionIdRef.current;
    if (!currentSession) return null;
    try {
      const { tabs: listedTabs } = await listTabs(currentSession);
      // The conversation changed meanwhile: this list is not its list.
      if (sessionIdRef.current !== currentSession) return null;
      const listed = listedTabs.map((item) => item.tab);
      const fresh = confirmFreshTabs(localTabsRef.current, listed);
      localTabsRef.current = fresh;
      tabsRef.current = mergeTabs(listed, fresh);
      setServerTabs(listed);
      setLocalTabs(fresh);
      tabsLoadedRef.current = true;
      setTabsLoaded(true);
      return listed;
    } catch (err) {
      if (sessionIdRef.current === currentSession) {
        setError(err instanceof Error ? err.message : String(err));
        // A failed read still ends the wait: "+" must not stay off for good.
        tabsLoadedRef.current = true;
        setTabsLoaded(true);
      }
      return null;
    }
  }, []);

  // Every time the panel opens, the server's list is the truth (other devices).
  useEffect(() => {
    if (!isOpen || !sessionId) return;
    void refreshTabs();
  }, [isOpen, refreshTabs, sessionId]);

  // Keep a valid tab selected as the list changes.
  useEffect(() => {
    if (tabs.length === 0) {
      if (activeTab !== null) setActiveTabState(null);
      return;
    }
    if (activeTab === null || !tabs.includes(activeTab)) {
      setActiveTabState(tabs[0]);
    }
  }, [activeTab, tabs]);

  const open = useCallback(() => setIsOpen(true), [setIsOpen]);
  const close = useCallback(() => setIsOpen(false), [setIsOpen]);
  const toggle = useCallback(() => setIsOpen((previous) => !previous), [setIsOpen]);
  const setActiveTab = useCallback((tab: number) => setActiveTabState(tab), []);

  useEffect(() => {
    const handleOpen = () => setIsOpen(true);
    window.addEventListener(TERMINAL_PANEL_OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(TERMINAL_PANEL_OPEN_EVENT, handleOpen);
  }, [setIsOpen]);

  // The tmux session is created by the server when the tab's terminal connects.
  const addTab = useCallback(async (): Promise<number> => {
    // Before the server's list is known, the next free number may be taken.
    if (!tabsLoadedRef.current) {
      await refreshTabs();
    }
    const tab = nextFreeTab(tabsRef.current);
    if (tab > MAX_TERMINAL_TAB) {
      throw new Error('Too many terminal tabs');
    }
    tabsRef.current = mergeTabs(tabsRef.current, [tab]);
    localTabsRef.current = mergeTabs(localTabsRef.current, [tab]);
    setLocalTabs(localTabsRef.current);
    setActiveTabState(tab);
    setIsOpen(true);
    return tab;
  }, [refreshTabs, setIsOpen]);

  const removeTab = useCallback((tab: number) => {
    const before = tabsRef.current;
    tabsRef.current = before.filter((item) => item !== tab);
    localTabsRef.current = localTabsRef.current.filter((item) => item !== tab);
    setServerTabs((previous) => previous.filter((item) => item !== tab));
    setLocalTabs(localTabsRef.current);
    setActiveTabState((previous) => tabAfterRemoval(before, tab, previous));
  }, []);

  const closeTab = useCallback(async (tab: number) => {
    const currentSession = sessionIdRef.current;
    removeTab(tab);
    if (!currentSession) return;
    try {
      await closeTabRequest(currentSession, tab);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [removeTab]);

  // "▶" on a chat code block: open the panel, make sure a tab exists, type the
  // command into the active tab (never Enter), then focus that terminal.
  useEffect(() => {
    const handleInsert = (event: Event) => {
      const command = (event as CustomEvent<TerminalInsertDetail>).detail?.command;
      const currentSession = sessionIdRef.current;
      if (typeof command !== 'string' || !command || /[\r\n]/.test(command) || !currentSession) {
        return;
      }
      setIsOpen(true);
      setError(null);
      void (async () => {
        try {
          let known = tabsRef.current;
          if (known.length === 0 || !tabsLoadedRef.current) {
            await refreshTabs();
            if (sessionIdRef.current !== currentSession) return;
            known = tabsRef.current;
          }
          let target = activeTabRef.current !== null && known.includes(activeTabRef.current)
            ? activeTabRef.current
            : known[0];
          if (target === undefined) {
            target = await addTab();
          } else {
            setActiveTabState(target);
          }
          await insertWhenReady(currentSession, target, command);
          focusActiveTerminal(panelRef.current);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    };
    window.addEventListener(TERMINAL_INSERT_EVENT, handleInsert);
    return () => window.removeEventListener(TERMINAL_INSERT_EVENT, handleInsert);
  }, [addTab, refreshTabs, setIsOpen]);

  const startResize = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return undefined;

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const panel = panelRef.current;
      const container = panel?.parentElement;
      if (!panel || !container) return;
      // The panel's right edge stays put; its left edge follows the pointer.
      const panelRect = panel.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      // The panel may also shrink in layout (flex) when the file editor is open.
      const next = Math.min(panelRect.right - event.clientX, containerRect.width - MIN_CHAT_WIDTH);
      setWidth(clampPanelWidth(next));
    };
    const handleMouseUp = () => setIsResizing(false);

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  return {
    sessionId,
    isOpen,
    open,
    close,
    toggle,
    width,
    panelRef,
    startResize,
    tabs,
    activeTab,
    setActiveTab,
    addTab,
    closeTab,
    freshTabs: localTabs,
    tabsLoaded,
    removeTab,
    refreshTabs,
    error,
    setError,
  };
}
