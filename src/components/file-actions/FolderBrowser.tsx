import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUp,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  Folder,
  Loader2,
  X as XIcon,
} from 'lucide-react';

import { Button, Dialog, DialogContent, DialogTitle } from '../../shared/view/ui';
import { usePaletteOps } from '../../contexts/PaletteOpsContext';
import { copyTextToClipboard } from '../../utils/clipboard';
import { cn } from '../../lib/utils';

import { downloadFile, formatBytes, listDirectory, type DirectoryListing } from './fileActions';
import { openFileRef } from './openFileRef';
import { getBrowserState, setBrowserState, subscribeBrowserState } from './folderBrowserStore';

export default function FolderBrowserHost() {
  const state = useSyncExternalStore(subscribeBrowserState, getBrowserState);
  if (!state) {
    return null;
  }
  return <FolderBrowser key={state.path} initialPath={state.path} highlight={state.highlight} />;
}

function FolderBrowser({ initialPath, highlight }: { initialPath: string; highlight: string | null }) {
  const { t } = useTranslation('chat');
  const { openFileInEditor, getProjectRoot } = usePaletteOps();
  const [path, setPath] = useState(initialPath);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listDirectory(path)
      .then((result) => {
        if (!cancelled) setListing(result);
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setListing(null);
          setError(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  // Scroll the highlighted entry (the file the chat link pointed at) into view.
  useEffect(() => {
    if (!listing || !highlight || path !== initialPath) return;
    document
      .querySelector(`[data-folder-entry="${CSS.escape(highlight)}"]`)
      ?.scrollIntoView({ block: 'center' });
  }, [listing, highlight, path, initialPath]);

  const close = useCallback(() => setBrowserState(null), []);

  const run = (action: () => Promise<unknown>) => {
    action().catch((err: Error) => setNotice(err.message));
  };

  const copyPath = (value: string) => {
    copyTextToClipboard(value).then((ok) => {
      if (ok) setNotice(t('pathMenu.copied', { defaultValue: 'Path copied' }));
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="flex h-[min(80dvh,40rem)] w-[calc(100vw-1rem)] max-w-2xl flex-col overflow-hidden p-0">
        <DialogTitle>{t('pathMenu.folderTitle', { defaultValue: 'Folder' })}</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            disabled={!listing?.parent}
            onClick={() => listing?.parent && setPath(listing.parent)}
            title={t('pathMenu.up', { defaultValue: 'Up one folder' })}
            aria-label={t('pathMenu.up', { defaultValue: 'Up one folder' })}
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
          <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={path}>
            {path}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={() => copyPath(path)}
            title={t('pathMenu.copyPath', { defaultValue: 'Copy path' })}
            aria-label={t('pathMenu.copyPath', { defaultValue: 'Copy path' })}
          >
            <Copy className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0"
            onClick={close}
            aria-label={t('pathMenu.close', { defaultValue: 'Close' })}
          >
            <XIcon className="h-4 w-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {loading && (
            <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('pathMenu.loading', { defaultValue: 'Loading…' })}
            </div>
          )}
          {!loading && error && (
            <div className="p-6 text-center text-sm text-red-600 dark:text-red-400">{error}</div>
          )}
          {!loading && listing && listing.entries.length === 0 && (
            <div className="p-6 text-center text-sm text-muted-foreground">
              {t('pathMenu.emptyFolder', { defaultValue: 'This folder is empty' })}
            </div>
          )}
          {!loading && listing?.entries.map((entry) => {
            const isHighlighted = path === initialPath && entry.name === highlight;
            return (
              <div
                key={entry.path}
                data-folder-entry={entry.name}
                className={cn(
                  'group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent',
                  isHighlighted && 'bg-primary/10 ring-1 ring-primary/40',
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() =>
                    entry.type === 'directory'
                      ? setPath(entry.path)
                      : run(() => openFileInNewTabOrEditor(entry.path))
                  }
                  title={entry.type === 'directory'
                    ? t('pathMenu.openFolder', { defaultValue: 'Open folder' })
                    : t('pathMenu.openFile', { defaultValue: 'Open file' })}
                >
                  {entry.type === 'directory'
                    ? <Folder className="h-4 w-4 flex-shrink-0 text-blue-500" />
                    : <FileIcon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />}
                  <span className="truncate">{entry.name}</span>
                </button>
                {entry.type === 'file' && (
                  <span className="hidden flex-shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">
                    {formatBytes(entry.size)}
                  </span>
                )}
                {entry.modified && (
                  <span className="hidden flex-shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">
                    {new Date(entry.modified).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                )}
                <div className="flex flex-shrink-0 items-center opacity-60 group-hover:opacity-100">
                  {entry.type === 'file' && (
                    <>
                      <button
                        type="button"
                        className="rounded p-1 hover:bg-background"
                        onClick={() => run(() => openFileInNewTabOrEditor(entry.path))}
                        title={t('pathMenu.openFile', { defaultValue: 'Open file' })}
                        aria-label={t('pathMenu.openFile', { defaultValue: 'Open file' })}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="rounded p-1 hover:bg-background"
                        onClick={() => run(() => downloadFile(entry.path))}
                        title={t('pathMenu.download', { defaultValue: 'Download' })}
                        aria-label={t('pathMenu.download', { defaultValue: 'Download' })}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="rounded p-1 hover:bg-background"
                    onClick={() => copyPath(entry.path)}
                    title={t('pathMenu.copyPath', { defaultValue: 'Copy path' })}
                    aria-label={t('pathMenu.copyPath', { defaultValue: 'Copy path' })}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {listing?.truncated && (
            <div className="p-2 text-center text-xs text-muted-foreground">
              {t('pathMenu.truncated', { defaultValue: 'Only the first 2000 entries are shown' })}
            </div>
          )}
        </div>

        {notice && (
          <div className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">{notice}</div>
        )}
      </DialogContent>
    </Dialog>
  );

  function openFileInNewTabOrEditor(filePath: string) {
    return openFileRef(filePath, getProjectRoot(), (p) => {
      close();
      openFileInEditor(p);
    });
  }
}
