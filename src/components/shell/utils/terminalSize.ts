/**
 * A terminal in a hidden tab (display:none) has a 0x0 container. Fitting it
 * there gives a tiny size, and sending that shrinks the shared tmux window
 * for every device until something resizes it again.
 */
export type ContainerSize = { width: number; height: number };

export const MIN_TERMINAL_COLS = 20;
export const MIN_TERMINAL_ROWS = 5;

/** Fit only a visible container of an active terminal. */
export const canFitTerminal = (size: ContainerSize | null, isActive: boolean): boolean =>
  isActive && size !== null && size.width > 0 && size.height > 0;

/** The server ignores anything smaller, so it is not worth sending. */
export const isUsableTerminalSize = (cols: number, rows: number): boolean =>
  cols >= MIN_TERMINAL_COLS && rows >= MIN_TERMINAL_ROWS;
