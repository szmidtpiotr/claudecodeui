import type { Terminal } from '@xterm/xterm';

import { copyTextToClipboard } from '../../../utils/clipboard';

type ClipboardReader = { readText?: () => Promise<string> } | undefined;

/**
 * OSC 52 names the clipboard in its first field. Programs say 'c'; tmux sends
 * an empty field when its own selection is copied (checked: `ESC ]52;;<base64>`).
 * The browser has one clipboard, so both mean it; 'p' (X11 primary) does not.
 */
export function isSystemClipboard(selection: string): boolean {
  return selection === 'c' || selection === '';
}

/** Right-click pastes unless it came from a finger or Shift asks for the browser menu. */
export function shouldPasteOnRightClick(event: { shiftKey: boolean }, lastPointerType: string): boolean {
  return !event.shiftKey && lastPointerType === 'mouse';
}

/**
 * Mouse clipboard like a classic terminal (PuTTY): selecting text copies it,
 * right-click pastes.
 *
 * Inside tmux a drag selects in tmux, which copies on release and passes the
 * text out as OSC 52 (handled by the clipboard addon). This covers xterm.js's
 * own selection: Shift+drag, or a terminal without tmux. Shift+right-click
 * keeps the browser menu; touch keeps its long-press.
 */
export function attachMouseClipboard(
  container: HTMLElement,
  terminal: Terminal,
  clipboard: ClipboardReader = typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
): () => void {
  let lastPointerType = 'mouse';

  const handlePointerDown = (event: PointerEvent) => {
    lastPointerType = event.pointerType || 'mouse';
  };

  const handleMouseUp = (event: MouseEvent) => {
    if (event.button !== 0) {
      return;
    }
    // xterm.js finishes the selection after this event.
    window.setTimeout(() => {
      const selection = terminal.hasSelection() ? terminal.getSelection() : '';
      if (selection) {
        void copyTextToClipboard(selection).then(() => terminal.focus());
      }
    }, 0);
  };

  const handleContextMenu = (event: MouseEvent) => {
    if (!shouldPasteOnRightClick(event, lastPointerType) || !clipboard?.readText) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    clipboard.readText().then(
      (text) => {
        if (text) {
          terminal.paste(text);
        }
        terminal.focus();
      },
      (error: unknown) => console.warn('[Shell] Right-click paste: clipboard not readable', error),
    );
  };

  container.addEventListener('pointerdown', handlePointerDown, true);
  container.addEventListener('mouseup', handleMouseUp);
  container.addEventListener('contextmenu', handleContextMenu, true);

  return () => {
    container.removeEventListener('pointerdown', handlePointerDown, true);
    container.removeEventListener('mouseup', handleMouseUp);
    container.removeEventListener('contextmenu', handleContextMenu, true);
  };
}
