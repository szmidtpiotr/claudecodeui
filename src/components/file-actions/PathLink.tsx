import { useCallback, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Download, ExternalLink, FolderOpen } from 'lucide-react';

import { ActionMenu, type ActionMenuItem } from '../../shared/view/ui';
import { usePaletteOps } from '../../contexts/PaletteOpsContext';
import { copyTextToClipboard } from '../../utils/clipboard';

import { downloadFile, statPath, type PathStat } from './fileActions';
import { openFileRef } from './openFileRef';
import { baseName, isInsideDirectory, parentDirectory, type PathRef } from './pathRefs';
import { openFolderBrowser } from './folderBrowserStore';

type PathLinkProps = {
  pathRef: PathRef;
  className?: string;
  children: ReactNode;
};

type LookupState =
  | { status: 'idle' | 'loading' }
  | { status: 'done'; stat: PathStat }
  | { status: 'error'; message: string };

/**
 * Inline code that names a file or folder. A click opens a small menu:
 * open file, open containing folder, copy path, download.
 */
export default function PathLink({ pathRef, className, children }: PathLinkProps) {
  const { t } = useTranslation('chat');
  const { openFileInEditor, revealInFiles, getProjectRoot } = usePaletteOps();
  const [lookup, setLookup] = useState<LookupState>({ status: 'idle' });
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number>();

  const flash = useCallback((message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2500);
  }, []);

  // Ask the server what the path is each time the menu opens (the agent may
  // create or delete the file after the message was written).
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open || !pathRef.isLocal) return;
    setLookup({ status: 'loading' });
    statPath(pathRef.path)
      .then((stat) => setLookup({ status: 'done', stat }))
      .catch((error: Error) => setLookup({ status: 'error', message: error.message }));
  }, [pathRef]);

  const items = useMemo<ActionMenuItem[]>(() => {
    const copyItem: ActionMenuItem = {
      key: 'copy',
      label: t('pathMenu.copyPath', { defaultValue: 'Copy path' }),
      icon: Copy,
      showDividerBefore: true,
      onSelect: () => {
        copyTextToClipboard(pathRef.text).then((ok) => {
          if (ok) flash(t('pathMenu.copied', { defaultValue: 'Path copied' }));
        });
      },
    };

    // Why the other actions are greyed out, shown under the first one.
    let unavailable: string | null = null;
    if (!pathRef.isLocal) {
      unavailable = t('pathMenu.otherMachine', {
        defaultValue: 'On another machine ({{host}}) — only copying works',
        host: pathRef.host,
      });
    } else if (lookup.status === 'error') {
      unavailable = lookup.message;
    } else if (lookup.status === 'done' && !lookup.stat.allowed) {
      unavailable = t('pathMenu.outsideRoot', {
        defaultValue: 'Outside {{root}} — the server does not share it',
        root: lookup.stat.workspaceRoot ?? '~',
      });
    } else if (lookup.status === 'done' && !lookup.stat.exists) {
      unavailable = t('pathMenu.notFound', { defaultValue: 'File not found' });
    }

    const loading = pathRef.isLocal && (lookup.status === 'loading' || lookup.status === 'idle');
    const stat = lookup.status === 'done' && lookup.stat.allowed && lookup.stat.exists ? lookup.stat : null;
    const absolutePath = stat?.path ?? pathRef.path;
    const isDirectory = stat ? stat.type === 'directory' : pathRef.looksLikeDirectory;
    const disabled = !stat;

    const report = (promise: Promise<unknown>) => {
      promise.catch((error: Error) => flash(error.message));
    };

    const showFolder = (folder: string, highlight: string | null) => {
      if (isInsideDirectory(folder, getProjectRoot())) {
        revealInFiles(folder);
      } else {
        openFolderBrowser(folder, highlight);
      }
    };

    const list: ActionMenuItem[] = [];
    if (isDirectory) {
      list.push({
        key: 'open-folder',
        label: t('pathMenu.openFolder', { defaultValue: 'Open folder' }),
        description: unavailable ?? undefined,
        icon: FolderOpen,
        disabled,
        loading,
        onSelect: () => showFolder(absolutePath, null),
      });
    } else {
      list.push(
        {
          key: 'open-file',
          label: t('pathMenu.openFile', { defaultValue: 'Open file' }),
          description: unavailable ?? undefined,
          icon: ExternalLink,
          disabled,
          loading,
          onSelect: () => report(openFileRef(absolutePath, getProjectRoot(), openFileInEditor)),
        },
        {
          key: 'open-parent',
          label: t('pathMenu.openContainingFolder', { defaultValue: 'Open containing folder' }),
          icon: FolderOpen,
          disabled,
          loading,
          onSelect: () => showFolder(parentDirectory(absolutePath), baseName(absolutePath)),
        },
      );
    }
    list.push(copyItem);
    if (!isDirectory) {
      list.push({
        key: 'download',
        label: t('pathMenu.download', { defaultValue: 'Download' }),
        icon: Download,
        disabled,
        loading,
        onSelect: () => report(downloadFile(absolutePath)),
      });
    }
    return list;
  }, [t, pathRef, lookup, flash, getProjectRoot, revealInFiles, openFileInEditor]);

  return (
    <ActionMenu
      label={pathRef.text}
      ariaLabel={t('pathMenu.ariaLabel', { defaultValue: 'File actions for {{path}}', path: pathRef.text })}
      items={items}
      portal
      portalAnchor="start"
      onOpenChange={handleOpenChange}
      renderTrigger={({ ref, ...triggerProps }) => (
        <>
          <code
            ref={ref as React.Ref<HTMLElement>}
            role="button"
            tabIndex={0}
            className={`${className ?? ''} cursor-pointer decoration-dotted underline-offset-2 hover:underline`}
            title={t('pathMenu.hint', { defaultValue: 'Click for file actions' })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                (event.currentTarget as HTMLElement).click();
              }
            }}
            {...triggerProps}
          >
            {children}
          </code>
          {notice && (
            <span className="ml-1 text-xs text-muted-foreground" role="status">{notice}</span>
          )}
        </>
      )}
    />
  );
}
