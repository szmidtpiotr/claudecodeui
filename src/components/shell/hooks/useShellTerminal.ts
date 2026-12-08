import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { ClipboardAddon, type IClipboardProvider } from '@xterm/addon-clipboard';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';

import type { Project } from '../../../types/app';
import {
  CODEX_DEVICE_AUTH_URL,
  TERMINAL_INIT_DELAY_MS,
  TERMINAL_OPTIONS,
  TERMINAL_RESIZE_DELAY_MS,
} from '../constants/constants';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { isCodexLoginCommand } from '../utils/auth';
import { sendSocketMessage } from '../utils/socket';
import { canFitTerminal, isUsableTerminalSize } from '../utils/terminalSize';
import { ensureXtermFocusStyles } from '../utils/terminalStyles';
import { attachTouchScroll } from '../utils/touchScroll';
import { attachImeDirectInput } from '../utils/imeDirectInput';
import { attachMouseClipboard, isSystemClipboard } from '../utils/mouseClipboard';
import { hasSoftKeyboard } from '../../../utils/device';
import { isShiftEnter, NEWLINE_SEQUENCE } from '../utils/newlineKey';
import { claimLink, createLinkClickTracker, openableLink, openInNewTab } from '../utils/openLink';

/**
 * A link clicked in the terminal. Links a program marked up (OSC 8, as the
 * Claude CLI prints them) can show other text than where they lead, so those
 * ask first, as xterm.js does by default. A link the CLI forwarded for the
 * same click opens only once (see utils/openLink.ts).
 */
function activateTerminalLink(text: string, askFirst: boolean): void {
  const url = openableLink(text);
  if (!url || !claimLink(url)) {
    return;
  }
  if (askFirst && !window.confirm(`Do you want to navigate to ${url}?\n\nWARNING: This link could potentially be dangerous`)) {
    return;
  }
  openInNewTab(url);
}

// CLIs running inside the pty (e.g. `claude auth login`'s "press c to copy"
// device-flow prompt) write to the clipboard via an OSC 52 escape sequence,
// not a browser event — xterm.js ignores OSC 52 unless a clipboard addon is
// loaded. Routes writes through the same fallback-aware helper the terminal's
// own selection-copy shortcut uses, since `navigator.clipboard` is often
// unavailable on self-hosted, non-HTTPS deployments.
// `ClipboardSelectionType.SYSTEM` is `'c'` (vs. `'p'` for the X11 primary
// selection); tmux sends an empty field (see isSystemClipboard).
const oscClipboardProvider: IClipboardProvider = {
  readText: async (selection) => {
    if (!isSystemClipboard(selection)) {
      return '';
    }
    try {
      return (await navigator.clipboard?.readText?.()) || '';
    } catch {
      return '';
    }
  },
  writeText: async (selection, text) => {
    if (!isSystemClipboard(selection)) {
      return;
    }
    await copyTextToClipboard(text);
  },
};

// The addon's published typings declare a single `(provider?)` constructor
// param, but the shipped runtime actually takes `(base64?, provider?)` — see
// node_modules/@xterm/addon-clipboard/lib/addon-clipboard.js. Cast to call it
// the way it's really implemented.
const ClipboardAddonCtor = ClipboardAddon as unknown as new (
  base64?: unknown,
  provider?: IClipboardProvider,
) => ClipboardAddon;

type UseShellTerminalOptions = {
  terminalContainerRef: RefObject<HTMLDivElement>;
  terminalRef: MutableRefObject<Terminal | null>;
  fitAddonRef: MutableRefObject<FitAddon | null>;
  wsRef: MutableRefObject<WebSocket | null>;
  selectedProject: Project | null | undefined;
  minimal: boolean;
  isRestarting: boolean;
  initialCommandRef: MutableRefObject<string | null | undefined>;
  isPlainShellRef: MutableRefObject<boolean>;
  authUrlRef: MutableRefObject<string>;
  copyAuthUrlToClipboard: (url?: string) => Promise<boolean>;
  closeSocket: () => void;
  inputTransformRef?: MutableRefObject<((data: string) => string) | null>;
  onImageFilesRef?: MutableRefObject<((files: File[]) => void) | null>;
  /** False while the terminal's tab is hidden: it is then never fitted or resized. */
  isActive?: boolean;
};

type UseShellTerminalResult = {
  isInitialized: boolean;
  /** Fits xterm to its container when visible and active; false when skipped. */
  fitIfVisible: () => boolean;
  /** Fits and tells the server the new size (only when visible and active). */
  fitAndSendResize: () => void;
  clearTerminalScreen: () => void;
  disposeTerminal: () => void;
};

export function useShellTerminal({
  terminalContainerRef,
  terminalRef,
  fitAddonRef,
  wsRef,
  selectedProject,
  minimal,
  isRestarting,
  initialCommandRef,
  isPlainShellRef,
  authUrlRef,
  copyAuthUrlToClipboard,
  closeSocket,
  inputTransformRef,
  onImageFilesRef,
  isActive = true,
}: UseShellTerminalOptions): UseShellTerminalResult {
  const [isInitialized, setIsInitialized] = useState(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const fitIfVisible = useCallback((): boolean => {
    const container = terminalContainerRef.current;
    const fitAddon = fitAddonRef.current;
    const size = container ? { width: container.clientWidth, height: container.clientHeight } : null;
    if (!fitAddon || !terminalRef.current || !canFitTerminal(size, isActiveRef.current)) {
      return false;
    }
    fitAddon.fit();
    return true;
  }, [fitAddonRef, terminalContainerRef, terminalRef]);

  const sendCurrentSize = useCallback(() => {
    const currentTerminal = terminalRef.current;
    if (!currentTerminal || !isUsableTerminalSize(currentTerminal.cols, currentTerminal.rows)) {
      return;
    }
    sendSocketMessage(wsRef.current, {
      type: 'resize',
      cols: currentTerminal.cols,
      rows: currentTerminal.rows,
    });
  }, [terminalRef, wsRef]);

  const fitAndSendResize = useCallback(() => {
    if (fitIfVisible()) {
      sendCurrentSize();
    }
  }, [fitIfVisible, sendCurrentSize]);
  const fitAndSendResizeRef = useRef(fitAndSendResize);
  fitAndSendResizeRef.current = fitAndSendResize;
  const fitIfVisibleRef = useRef(fitIfVisible);
  fitIfVisibleRef.current = fitIfVisible;
  const sendCurrentSizeRef = useRef(sendCurrentSize);
  sendCurrentSizeRef.current = sendCurrentSize;

  // A tab that becomes visible again takes the size of its container.
  useEffect(() => {
    if (!isActive || !isInitialized) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => fitAndSendResizeRef.current());
    return () => window.cancelAnimationFrame(frame);
  }, [isActive, isInitialized]);
  const resizeTimeoutRef = useRef<number | null>(null);
  const selectedProjectKey = selectedProject?.fullPath || selectedProject?.path || '';
  const hasSelectedProject = Boolean(selectedProject);

  useEffect(() => {
    ensureXtermFocusStyles();
  }, []);

  const clearTerminalScreen = useCallback(() => {
    if (!terminalRef.current) {
      return;
    }

    terminalRef.current.clear();
    terminalRef.current.write('\x1b[2J\x1b[H');
  }, [terminalRef]);

  const disposeTerminal = useCallback(() => {
    if (terminalRef.current) {
      terminalRef.current.dispose();
      terminalRef.current = null;
    }

    fitAddonRef.current = null;
    setIsInitialized(false);
  }, [fitAddonRef, terminalRef]);

  useEffect(() => {
    if (!terminalContainerRef.current || !hasSelectedProject || isRestarting || terminalRef.current) {
      return;
    }

    const linkClicks = createLinkClickTracker(activateTerminalLink);
    const nextTerminal = new Terminal({
      ...TERMINAL_OPTIONS,
      linkHandler: {
        activate: (_event, text) => activateTerminalLink(text, true),
        hover: (_event, text) => linkClicks.hover(text, true),
        leave: (_event, text) => linkClicks.leave(text),
      },
    });
    terminalRef.current = nextTerminal;

    const nextFitAddon = new FitAddon();
    fitAddonRef.current = nextFitAddon;
    nextTerminal.loadAddon(nextFitAddon);
    nextTerminal.loadAddon(new ClipboardAddonCtor(undefined, oscClipboardProvider));

    // Avoid wrapped partial links in compact login flows.
    if (!minimal) {
      nextTerminal.loadAddon(new WebLinksAddon((_event, uri) => activateTerminalLink(uri, false), {
        hover: (_event, uri) => linkClicks.hover(uri, false),
        leave: (_event, uri) => linkClicks.leave(uri),
      }));
    }

    try {
      nextTerminal.loadAddon(new WebglAddon());
    } catch {
      console.warn('[Shell] WebGL renderer unavailable, using Canvas fallback');
    }

    nextTerminal.open(terminalContainerRef.current);

    const copyTerminalSelection = async () => {
      const selection = nextTerminal.getSelection();
      if (!selection) {
        return false;
      }

      return copyTextToClipboard(selection);
    };

    const handleTerminalCopy = (event: ClipboardEvent) => {
      if (!nextTerminal.hasSelection()) {
        return;
      }

      const selection = nextTerminal.getSelection();
      if (!selection) {
        return;
      }

      event.preventDefault();

      if (event.clipboardData) {
        event.clipboardData.setData('text/plain', selection);
        return;
      }

      void copyTextToClipboard(selection);
    };

    terminalContainerRef.current.addEventListener('copy', handleTerminalCopy);

    // Files (images or anything else) pasted or dropped onto the terminal are
    // handed to the Shell, which saves them on the server and types their paths. Without a receiver the
    // events keep their default behaviour.
    const handleTerminalPaste = (event: ClipboardEvent) => {
      const images = Array.from(event.clipboardData?.files ?? []);
      if (images.length === 0 || !onImageFilesRef?.current) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      onImageFilesRef.current(images);
    };

    const handleTerminalDragOver = (event: DragEvent) => {
      if (onImageFilesRef?.current && event.dataTransfer?.types.includes('Files')) {
        event.preventDefault();
      }
    };

    const handleTerminalDrop = (event: DragEvent) => {
      const images = Array.from(event.dataTransfer?.files ?? []);
      if (images.length === 0 || !onImageFilesRef?.current) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      onImageFilesRef.current(images);
    };

    const terminalContainer = terminalContainerRef.current;
    terminalContainer.addEventListener('paste', handleTerminalPaste, true);
    // Before xterm.js sees the button (capture): see createLinkClickTracker.
    const handleLinkPress = (event: MouseEvent) => linkClicks.down(event);
    const handleLinkRelease = (event: MouseEvent) => linkClicks.up(event);
    terminalContainer.addEventListener('mousedown', handleLinkPress, true);
    terminalContainer.addEventListener('mouseup', handleLinkRelease, true);
    terminalContainer.addEventListener('dragover', handleTerminalDragOver);
    terminalContainer.addEventListener('drop', handleTerminalDrop);

    const detachTouchScroll = attachTouchScroll(terminalContainer, () => terminalRef.current);
    const detachMouseClipboard = attachMouseClipboard(terminalContainer, nextTerminal);

    // A terminal shared with another device has one size. Touching it, or
    // coming back to this tab, claims the size of this screen.
    const claimTerminalSize = () => {
      if (document.visibilityState !== 'visible' || !fitIfVisibleRef.current()) {
        return;
      }
      sendCurrentSizeRef.current();
    };
    terminalContainer.addEventListener('pointerdown', claimTerminalSize, true);
    document.addEventListener('visibilitychange', claimTerminalSize);
    window.addEventListener('focus', claimTerminalSize);
    const detachImeDirectInput = hasSoftKeyboard()
      ? attachImeDirectInput(terminalContainer, nextTerminal)
      : () => {};

    nextTerminal.attachCustomKeyEventHandler((event) => {
      const activeAuthUrl = isCodexLoginCommand(initialCommandRef.current)
        ? CODEX_DEVICE_AUTH_URL
        : authUrlRef.current;

      if (
        event.type === 'keydown' &&
        minimal &&
        isPlainShellRef.current &&
        activeAuthUrl &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key?.toLowerCase() === 'c'
      ) {
        event.preventDefault();
        event.stopPropagation();
        void copyAuthUrlToClipboard(activeAuthUrl);
        return false;
      }

      if (
        event.type === 'keydown' &&
        (event.ctrlKey || event.metaKey) &&
        event.key?.toLowerCase() === 'c' &&
        nextTerminal.hasSelection()
      ) {
        event.preventDefault();
        event.stopPropagation();
        void copyTerminalSelection();
        return false;
      }

      if (
        event.type === 'keydown' &&
        (event.ctrlKey || event.metaKey) &&
        event.key?.toLowerCase() === 'v'
      ) {
        // Leave the paste to the browser: its paste event carries text and
        // images alike and works without clipboard permission (plain HTTP
        // included). xterm.js pastes the text; an image is picked up by the
        // paste listener above and attached as a file. Returning false only
        // keeps xterm.js from sending a literal Ctrl+V to the program.
        return false;
      }

      // Shift+Enter: a new line in the prompt instead of sending it. All
      // event types are swallowed, so xterm.js never sends its own "\r".
      if (isShiftEnter(event)) {
        if (event.type === 'keydown') {
          event.preventDefault();
          sendSocketMessage(wsRef.current, { type: 'input', data: NEWLINE_SEQUENCE });
        }
        return false;
      }

      return true;
    });

    window.setTimeout(() => fitAndSendResizeRef.current(), TERMINAL_INIT_DELAY_MS);

    setIsInitialized(true);

    const dataSubscription = nextTerminal.onData((data) => {
      sendSocketMessage(wsRef.current, {
        type: 'input',
        data: inputTransformRef?.current ? inputTransformRef.current(data) : data,
      });
    });

    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimeoutRef.current !== null) {
        window.clearTimeout(resizeTimeoutRef.current);
      }

      resizeTimeoutRef.current = window.setTimeout(() => fitAndSendResizeRef.current(), TERMINAL_RESIZE_DELAY_MS);
    });

    resizeObserver.observe(terminalContainerRef.current);

    return () => {
      terminalContainerRef.current?.removeEventListener('copy', handleTerminalCopy);
      terminalContainer.removeEventListener('paste', handleTerminalPaste, true);
      terminalContainer.removeEventListener('mousedown', handleLinkPress, true);
      terminalContainer.removeEventListener('mouseup', handleLinkRelease, true);
      terminalContainer.removeEventListener('dragover', handleTerminalDragOver);
      terminalContainer.removeEventListener('drop', handleTerminalDrop);
      detachTouchScroll();
      detachMouseClipboard();
      terminalContainer.removeEventListener('pointerdown', claimTerminalSize, true);
      document.removeEventListener('visibilitychange', claimTerminalSize);
      window.removeEventListener('focus', claimTerminalSize);
      detachImeDirectInput();
      resizeObserver.disconnect();
      if (resizeTimeoutRef.current !== null) {
        window.clearTimeout(resizeTimeoutRef.current);
        resizeTimeoutRef.current = null;
      }
      dataSubscription.dispose();
      closeSocket();
      disposeTerminal();
    };
  }, [
    authUrlRef,
    closeSocket,
    copyAuthUrlToClipboard,
    disposeTerminal,
    fitAddonRef,
    initialCommandRef,
    isPlainShellRef,
    isRestarting,
    minimal,
    hasSelectedProject,
    inputTransformRef,
    onImageFilesRef,
    selectedProjectKey,
    terminalContainerRef,
    terminalRef,
    wsRef,
  ]);

  return {
    isInitialized,
    fitIfVisible,
    fitAndSendResize,
    clearTerminalScreen,
    disposeTerminal,
  };
}
