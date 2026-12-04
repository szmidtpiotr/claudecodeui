// A tiny global store, so any chat message can open the one window mounted in
// MainContent without threading callbacks through the message tree.
export type BrowserState = { path: string; highlight: string | null } | null;
let browserState: BrowserState = null;
const listeners = new Set<() => void>();
export const setBrowserState = (next: BrowserState) => {
  browserState = next;
  listeners.forEach((listener) => listener());
};
export const subscribeBrowserState = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Opens the folder window at `path`, optionally highlighting one entry. */
export function openFolderBrowser(path: string, highlight: string | null = null) {
  setBrowserState({ path, highlight });
}

export const getBrowserState = (): BrowserState => browserState;
