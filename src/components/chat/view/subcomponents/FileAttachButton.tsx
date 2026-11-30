import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { LoaderIcon, PaperclipIcon } from 'lucide-react';

import { PromptInputButton } from '../../../../shared/view/ui';

type FileAttachButtonProps = {
  /** Files of any type; they are saved in the project and their paths typed into the message. */
  onFiles: (files: File[]) => void;
  isAttaching: boolean;
};

/** Paperclip: pick any file (text, PDF, archive…) for the agent to read by its path. */
export default function FileAttachButton({ onFiles, isAttaching }: FileAttachButtonProps) {
  const { t } = useTranslation('chat');
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <PromptInputButton
        tooltip={{ content: t('input.attachFile', { defaultValue: 'Attach a file (the agent reads it by its path)' }) }}
        onClick={() => inputRef.current?.click()}
        disabled={isAttaching}
      >
        {isAttaching ? <LoaderIcon className="animate-spin" /> : <PaperclipIcon />}
      </PromptInputButton>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Reset so the same file can be picked again.
          event.target.value = '';
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}
