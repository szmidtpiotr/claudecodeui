import { authenticatedFetch } from '../../utils/api';

import { baseName } from './pathRefs';

export type PathStat = {
  allowed: boolean;
  exists: boolean;
  path?: string;
  type?: 'file' | 'directory';
  size?: number;
  modified?: string;
  reason?: string;
  workspaceRoot?: string;
};

export type DirectoryEntry = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  modified: string | null;
};

export type DirectoryListing = {
  path: string;
  parent: string | null;
  workspaceRoot: string;
  entries: DirectoryEntry[];
  truncated: boolean;
};

export async function statPath(filePath: string): Promise<PathStat> {
  const response = await authenticatedFetch(`/api/files/stat?path=${encodeURIComponent(filePath)}`);
  if (!response.ok) {
    throw new Error(`stat failed (${response.status})`);
  }
  return response.json();
}

export async function listDirectory(dirPath: string): Promise<DirectoryListing> {
  const response = await authenticatedFetch(`/api/files/list?path=${encodeURIComponent(dirPath)}`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.error || `list failed (${response.status})`);
  }
  return body as DirectoryListing;
}

async function fetchRaw(filePath: string): Promise<Blob> {
  const response = await authenticatedFetch(`/api/files/raw?path=${encodeURIComponent(filePath)}`);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.error || `HTTP ${response.status}`);
  }
  return response.blob();
}

const extensionOf = (filePath: string): string => {
  const name = baseName(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

// Types the browser can show safely in a tab of the app's own origin. HTML,
// SVG and XML are deliberately missing: a blob URL runs in this origin, so an
// agent-written page could read the login token. Those open as plain text.
const INLINE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

/** PDFs, images and media open in a browser tab even for project files. */
export const opensInBrowserTab = (filePath: string): boolean => extensionOf(filePath) in INLINE_TYPES;

// Heuristic: a NUL byte in the first 8 KB means binary.
async function looksBinary(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 8192).arrayBuffer());
  return head.includes(0);
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Opens a file in a new browser tab. Must be called directly from a click
 * handler: the tab is opened synchronously (so the popup blocker allows it)
 * and filled once the file has been fetched.
 */
export function openFileInNewTab(filePath: string): Promise<void> {
  const tab = window.open('', '_blank');
  if (tab) {
    tab.document.title = baseName(filePath);
    tab.document.body.style.cssText = 'font:14px system-ui;color:#888;background:#111;padding:16px';
    tab.document.body.textContent = `Loading ${baseName(filePath)}…`;
  }

  return (async () => {
    try {
      const blob = await fetchRaw(filePath);
      const inlineType = INLINE_TYPES[extensionOf(filePath)];
      let typed: Blob;
      if (inlineType) {
        typed = new Blob([blob], { type: inlineType });
      } else if (await looksBinary(blob)) {
        tab?.close();
        saveBlob(blob, baseName(filePath));
        return;
      } else {
        typed = new Blob([blob], { type: 'text/plain;charset=utf-8' });
      }
      const url = URL.createObjectURL(typed);
      if (tab) {
        tab.location.href = url;
      } else {
        window.open(url, '_blank');
      }
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    } catch (error) {
      if (tab) {
        tab.document.body.textContent = `Could not open ${filePath}: ${(error as Error).message}`;
      }
      throw error;
    }
  })();
}

export async function downloadFile(filePath: string): Promise<void> {
  const blob = await fetchRaw(filePath);
  saveBlob(blob, baseName(filePath));
}

export const formatBytes = (bytes: number): string => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 || value >= 10 ? 0 : 1)} ${units[exponent]}`;
};
