import { useEffect, useState } from 'react';
import { GitBranchPlus, Loader2 } from 'lucide-react';

import { Button, Dialog, DialogContent, DialogTitle } from '../../../../shared/view/ui';
import { api } from '../../../../utils/api';
import type { DerivedSessionTarget } from '../../types/types';

type NewDerivedSessionDialogProps = {
  target: DerivedSessionTarget | null;
  onClose: () => void;
  /** Called with the new session's id once the server started it. */
  onCreated: (sessionId: string, target: DerivedSessionTarget) => void;
};

/**
 * Starts a derived session by hand, the same thing the agent's
 * create_derived_session tool does: a new session in the same project works on
 * the task in the background and its final reply arrives in the parent.
 */
export default function NewDerivedSessionDialog({ target, onClose, onCreated }: NewDerivedSessionDialogProps) {
  const [title, setTitle] = useState('');
  const [task, setTask] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setTitle('');
      setTask('');
      setError(null);
      setIsSubmitting(false);
    }
  }, [target]);

  const canSubmit = title.trim().length > 0 && task.trim().length > 0 && !isSubmitting;

  const submit = async () => {
    if (!target || !canSubmit) return;
    setIsSubmitting(true);
    setError(null);
    try {
      const response = await api.createDerivedSession(target.sessionId, { title: title.trim(), task: task.trim() });
      const payload = await response.json().catch(() => null);
      const sessionId = payload?.data?.sessionId;
      if (!response.ok || typeof sessionId !== 'string') {
        setError(payload?.error?.message || payload?.message || 'Could not start the derived session.');
        setIsSubmitting(false);
        return;
      }
      onCreated(sessionId, target);
      onClose();
    } catch {
      setError('Could not start the derived session.');
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !isSubmitting) onClose(); }}>
      <DialogContent className="w-[min(32rem,calc(100vw-2rem))] p-4">
        <DialogTitle>New derived session</DialogTitle>
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <GitBranchPlus className="h-4 w-4" />
          New derived session
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Under <span className="font-medium text-foreground">{target?.sessionTitle}</span>. It starts in the same project,
          does not see this conversation, works on the task in the background and its final reply comes back to this session.
        </p>

        <label className="mt-3 block text-xs font-medium text-foreground" htmlFor="derived-session-title">Title</label>
        <input
          id="derived-session-title"
          type="text"
          value={title}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
          autoFocus
        />

        <label className="mt-3 block text-xs font-medium text-foreground" htmlFor="derived-session-task">Task</label>
        <textarea
          id="derived-session-task"
          value={task}
          maxLength={20000}
          rows={6}
          onChange={(event) => setTask(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder="What should the derived session do? Write it so it makes sense without this conversation."
          className="mt-1 w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
        />

        {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {isSubmitting && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Start
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
