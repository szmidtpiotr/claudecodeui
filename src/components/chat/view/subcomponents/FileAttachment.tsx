import { useTranslation } from 'react-i18next';
import { FileIcon, XIcon } from 'lucide-react';

import type { AttachedFile } from '../../hooks/useChatComposerState';

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** A file waiting to go with the message: name, size and remove. */
export default function FileAttachment({ file, onRemove }: { file: AttachedFile; onRemove: () => void }) {
  const { t } = useTranslation('chat');

  return (
    <div
      className="flex max-w-full items-center gap-2 rounded-lg border border-border/60 bg-background px-2 py-1.5 text-xs"
      title={file.path}
    >
      <FileIcon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
      <span className="truncate font-medium text-foreground">{file.name}</span>
      {file.size > 0 && <span className="flex-shrink-0 text-muted-foreground">{formatSize(file.size)}</span>}
      <button
        type="button"
        onClick={onRemove}
        className="flex-shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        title={t('input.removeFile', { defaultValue: 'Remove file' })}
        aria-label={t('input.removeFile', { defaultValue: 'Remove file' })}
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
