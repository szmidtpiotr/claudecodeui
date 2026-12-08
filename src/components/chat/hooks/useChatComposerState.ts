import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  Dispatch,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  SetStateAction,
  TouchEvent,
} from 'react';
import { useDropzone } from 'react-dropzone';

import { api, authenticatedFetch } from '../../../utils/api';
import { type EffortLevel, DEFAULT_EFFORT, EFFORT_LEVELS } from '../view/subcomponents/EffortSelector';
import { grantClaudeToolPermission } from '../utils/chatPermissions';
import {
  clearQueuedMessage,
  readQueuedMessage,
  safeLocalStorage,
  writeQueuedMessage,
  type QueuedSendOptions,
} from '../utils/chatStorage';
import type {
  ChatMessage,
  PendingPermissionRequest,
  PermissionMode,
} from '../types/types';
import type { Project, ProjectSession, LLMProvider, ProviderModelsCacheInfo } from '../../../types/app';
import { escapeRegExp } from '../utils/chatFormatting';

import { useFileMentions } from './useFileMentions';
import { type SlashCommand, useSlashCommands } from './useSlashCommands';
import { useQueuedPrompt } from './useQueuedPrompt';
import { useSteeredMessages } from './useSteeredMessages';
import { hasSoftKeyboard } from '../../../utils/device';
import { readPasteSettings } from '../../../hooks/usePasteSettings';
import {
  type PastedTextBlock,
  appendBlock,
  blocksInInput,
  expandPastedText,
  nextPastedTextId,
  parseStoredBlocks,
  pastedTextMarker,
  removePastedTextMarker,
  shouldCollapsePaste,
} from '../utils/pastedText';
import { CHAT_ADD_BLOCK_EVENT, type ChatAddBlockDetail } from '../../../utils/chatBridge';

/** A non-image file saved in the project; the agent reads it by its path. */
export type AttachedFile = { name: string; path: string; size: number };

// Paths go after the text, never first: a message starting with "/" would be
// read as a slash command.
const withAttachedFiles = (text: string, files: AttachedFile[]): string => {
  if (files.length === 0) return text;
  const list = `[Attached files]\n${files.map((file) => file.path).join('\n')}`;
  return text.trim() ? `${text}\n\n${list}` : list;
};


type PendingViewSession = {
  startedAt: number;
};

// Verify a buffer's leading bytes match a real encoded-image signature. Guards
// against the Android failure mode where a blank/raw-RGBA buffer is handed over
// as image/png — it has no PNG header, so the agent gets an unreadable file.
function hasValidImageSignature(buf: ArrayBuffer, mimeType: string): boolean {
  const b = new Uint8Array(buf.slice(0, 12));
  const starts = (sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
  // PNG
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return true;
  // JPEG
  if (starts([0xff, 0xd8, 0xff])) return true;
  // GIF87a / GIF89a
  if (starts([0x47, 0x49, 0x46, 0x38])) return true;
  // WEBP: "RIFF"...."WEBP"
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return true;
  // BMP
  if (starts([0x42, 0x4d])) return true;
  return false;
}

// Server and Claude both cap an image at 5MB, but phone photos are routinely
// 3-12MB (and iPhones hand over HEIC). Instead of rejecting those, re-encode
// in the browser: longest side capped at MAX_IMAGE_EDGE, JPEG at decreasing
// quality until it fits. Claude downsamples anything larger anyway, so no
// useful detail is lost.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Most images the composer holds at once; extra ones are refused and named. */
const MAX_ATTACHED_IMAGES = 5;
const MAX_IMAGE_EDGE = 2048;
const UPLOADABLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

async function shrinkImage(buf: ArrayBuffer, file: File): Promise<File | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([buf], { type: file.type }));
  } catch {
    // Browser cannot decode it (e.g. HEIC on Chrome/Android).
    return null;
  }
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return null;
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= MAX_IMAGE_BYTES) {
      return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
    }
  }
  return null;
}

// Per-session persistence for the thinking/effort level. Keyed by session id so
// each session keeps its own choice instead of snapping back to DEFAULT_EFFORT.
const EFFORT_STORAGE_PREFIX = 'effortLevel-';
const isValidEffort = (value: string | null): value is EffortLevel =>
  !!value && EFFORT_LEVELS.some((e) => e.id === value);

interface UseChatComposerStateArgs {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  permissionMode: PermissionMode | string;
  cyclePermissionMode: () => void;
  cursorModel: string;
  claudeModel: string;
  codexModel: string;
  opencodeModel: string;
  azureModel: string;
  isLoading: boolean;
  canAbortSession: boolean;
  tokenBudget: Record<string, unknown> | null;
  sendMessage: (message: unknown) => void;
  sendByCtrlEnter?: boolean;
  onSessionActive?: (sessionId?: string | null) => void;
  onSessionProcessing?: (sessionId?: string | null) => void;
  onInputFocusChange?: (focused: boolean) => void;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: (tab?: string) => void;
  pendingViewSessionRef: { current: PendingViewSession | null };
  scrollToBottom: () => void;
  chatMessages: ChatMessage[];
  addMessage: (msg: ChatMessage) => void;
  clearMessages: () => void;
  rewindMessages: (count: number) => void;
  removeLastUserMessage: () => void;
  setIsLoading: (loading: boolean) => void;
  setCanAbortSession: (canAbort: boolean) => void;
  setClaudeStatus: (status: { text: string; tokens: number; can_interrupt: boolean } | null) => void;
  setIsUserScrolledUp: (isScrolledUp: boolean) => void;
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  /** Realtime frames, read for the progress of steered messages. */
  latestMessage?: Record<string, unknown> | null;
}

interface MentionableFile {
  name: string;
  path: string;
}

interface CommandExecutionResult {
  type: 'builtin' | 'custom';
  action?: string;
  data?: any;
  content?: string;
  hasBashCommands?: boolean;
  hasFileIncludes?: boolean;
}

export type ModelCommandData = {
  current?: {
    provider?: string;
    providerLabel?: string;
    model?: string;
  };
  available?: Partial<Record<LLMProvider, string[]>>;
  availableModels?: string[];
  availableOptions?: Array<{
    value: string;
    label?: string;
    description?: string;
  }>;
  defaultModel?: string;
  cache?: ProviderModelsCacheInfo;
};

export type CostCommandData = {
  tokenUsage?: {
    used?: number;
    total?: number;
  };
  tokenBreakdown?: {
    input?: number;
    output?: number;
  };
  provider?: string;
  model?: string;
};

export type StatusCommandData = {
  version?: string;
  packageName?: string;
  uptime?: string;
  model?: string;
  provider?: string;
  nodeVersion?: string;
  platform?: string;
  pid?: number;
  memoryUsage?: {
    rssMb?: number;
    heapUsedMb?: number;
    heapTotalMb?: number;
  };
};

export type HelpCommandData = {
  content?: string;
  format?: string;
  commands?: Array<{
    name: string;
    description?: string;
    namespace?: string;
  }>;
};

export type CommandModalKind = 'help' | 'models' | 'cost' | 'status';

export type CommandModalPayload = {
  kind: CommandModalKind;
  data: HelpCommandData | ModelCommandData | CostCommandData | StatusCommandData;
};

export type QueuedDraft = {
  content: string;
  images: File[];
  /**
   * Send options snapshotted at queue time. Persisted with the draft so the
   * app-level auto-send can dispatch the message with the right model and
   * permission settings while another session is being viewed.
   */
  options?: QueuedSendOptions;
};

const restoreQueuedDraft = (sessionKey: string): QueuedDraft | null => {
  const saved = readQueuedMessage(sessionKey);
  // Image attachments can't survive a reload; only text and options persist.
  return saved ? { content: saved.content, images: [], options: saved.options } : null;
};

type SubmitOptions = {
  /**
   * Send the text as a chat message even when it starts with "/" (or is
   * "help"). Set only for the re-submit of a custom command's expanded body:
   * like the Claude Code CLI, that body is never read as a command again, so a
   * body that opens with its own or another command's name cannot loop or
   * run that command instead of being sent.
   */
  skipCommandInterception?: boolean;
  /**
   * While a turn runs, hold the message until it ends instead of steering it
   * into the running turn (the default for Claude).
   */
  queueOnly?: boolean;
};

const createFakeSubmitEvent = () => {
  return { preventDefault: () => undefined } as unknown as FormEvent<HTMLFormElement>;
};

const getNotificationSessionSummary = (
  selectedSession: ProjectSession | null,
  fallbackInput: string,
): string | null => {
  const sessionSummary = selectedSession?.summary || selectedSession?.name || selectedSession?.title;
  if (typeof sessionSummary === 'string' && sessionSummary.trim()) {
    const normalized = sessionSummary.replace(/\s+/g, ' ').trim();
    return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
  }

  const normalizedFallback = fallbackInput.replace(/\s+/g, ' ').trim();
  if (!normalizedFallback) {
    return null;
  }

  return normalizedFallback.length > 80 ? `${normalizedFallback.slice(0, 77)}...` : normalizedFallback;
};

/**
 * Enter that CONFIRMS an IME candidate must not also submit.
 *
 * `event.isComposing` alone is not enough: Safari fires `compositionend` BEFORE the confirming
 * Enter's `keydown`, so the flag is already `false` by the time the handler runs. A tight window
 * after `compositionend` covers it: that sequence is synchronous (microseconds), while a human
 * pressing Enter a second time takes >= 100ms and never lands inside it.
 */
const SAFARI_IME_RACE_WINDOW_MS = 30;

export function useChatComposerState({
  selectedProject,
  selectedSession,
  currentSessionId,
  provider,
  permissionMode,
  cyclePermissionMode,
  cursorModel,
  claudeModel,
  codexModel,
  opencodeModel,
  azureModel,
  isLoading,
  canAbortSession,
  tokenBudget,
  sendMessage,
  sendByCtrlEnter,
  onSessionActive,
  onSessionProcessing,
  onInputFocusChange,
  onFileOpen,
  onShowSettings,
  pendingViewSessionRef,
  scrollToBottom,
  chatMessages,
  addMessage,
  clearMessages,
  rewindMessages,
  removeLastUserMessage,
  setIsLoading,
  setCanAbortSession,
  setClaudeStatus,
  setIsUserScrolledUp,
  setPendingPermissionRequests,
  latestMessage = null,
}: UseChatComposerStateArgs) {
  const lastSubmittedInputRef = useRef<string>('');
  // Mirror chatMessages in a ref so abort callbacks always read the latest value
  // without stale closure issues (e.g. when ESC fires before the re-render that
  // adds the user message has completed).
  // Composition is tracked on `window` in the capture phase rather than on the textarea, so a
  // composition that starts in one field and ends after focus moves still closes cleanly.
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  useEffect(() => {
    const onStart = () => {
      isComposingRef.current = true;
    };
    const onEnd = () => {
      isComposingRef.current = false;
      lastCompositionEndAtRef.current = performance.now();
    };
    // `blur` does not bubble, but a capture-phase listener on `window` still sees it; otherwise
    // a composition abandoned by clicking away would stay open forever.
    const onBlur = () => {
      isComposingRef.current = false;
    };
    window.addEventListener('compositionstart', onStart, true);
    window.addEventListener('compositionend', onEnd, true);
    window.addEventListener('blur', onBlur, true);
    return () => {
      window.removeEventListener('compositionstart', onStart, true);
      window.removeEventListener('compositionend', onEnd, true);
      window.removeEventListener('blur', onBlur, true);
    };
  }, []);

  const chatMessagesRef = useRef<ChatMessage[]>(chatMessages);
  // Keep the ref current every render so abort callbacks read latest messages.
  chatMessagesRef.current = chatMessages;

  const [input, setInput] = useState(() => {
    if (typeof window !== 'undefined' && selectedProject) {
      return safeLocalStorage.getItem(`draft_input_${selectedProject.projectId}`) || '';
    }
    return '';
  });
  const [attachedImages, setAttachedImages] = useState<File[]>([]);
  // Long pastes held out of the textarea; a marker in the input stands for each.
  const [pastedBlocks, setPastedBlocks] = useState<PastedTextBlock[]>(() => (
    typeof window !== 'undefined' && selectedProject
      ? parseStoredBlocks(safeLocalStorage.getItem(`draft_pastes_${selectedProject.projectId}`))
      : []
  ));
  const pastedBlocksRef = useRef<PastedTextBlock[]>(pastedBlocks);
  pastedBlocksRef.current = pastedBlocks;
  // Read by the async image snapshot step to know how many slots are still free.
  const attachedImagesRef = useRef<File[]>(attachedImages);
  attachedImagesRef.current = attachedImages;
  // Files that are not images (text, PDF, anything) uploading into the project.
  const [isAttachingFiles, setIsAttachingFiles] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const attachedFilesRef = useRef<AttachedFile[]>(attachedFiles);
  attachedFilesRef.current = attachedFiles;
  const [uploadingImages, setUploadingImages] = useState<Map<string, number>>(new Map());
  const [imageErrors, setImageErrors] = useState<Map<string, string>>(new Map());
  const [isTextareaExpanded, setIsTextareaExpanded] = useState(false);
  const [effortLevel, setEffortLevelState] = useState<EffortLevel>(() => {
    const id = currentSessionId || selectedSession?.id;
    if (id) {
      const stored = safeLocalStorage.getItem(`${EFFORT_STORAGE_PREFIX}${id}`);
      if (isValidEffort(stored)) return stored;
    }
    return DEFAULT_EFFORT;
  });
  // Latest effort, readable from the session-change effect without making effort
  // a dependency (that would reset the value every time the user changes it).
  const effortLevelRef = useRef(effortLevel);
  effortLevelRef.current = effortLevel;

  // User-facing setter: update state and persist under the active session id.
  const setEffortLevel = useCallback((level: EffortLevel) => {
    setEffortLevelState(level);
    const id = currentSessionId || selectedSession?.id;
    if (id) {
      safeLocalStorage.setItem(`${EFFORT_STORAGE_PREFIX}${id}`, level);
    }
  }, [currentSessionId, selectedSession?.id]);

  // On session switch: load that session's saved effort, or bind the current
  // selection to a session that has none yet (covers a freshly created session
  // whose id only appears after the first message is sent).
  useEffect(() => {
    const id = currentSessionId || selectedSession?.id;
    if (!id) return;
    const stored = safeLocalStorage.getItem(`${EFFORT_STORAGE_PREFIX}${id}`);
    if (isValidEffort(stored)) {
      setEffortLevelState(stored);
    } else {
      safeLocalStorage.setItem(`${EFFORT_STORAGE_PREFIX}${id}`, effortLevelRef.current);
    }
  }, [currentSessionId, selectedSession?.id]);
  const [commandModalPayload, setCommandModalPayload] = useState<CommandModalPayload | null>(null);
  const [btwNotice, setBtwNotice] = useState<'sent' | 'no_turn' | null>(null);
  const btwNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputHighlightRef = useRef<HTMLDivElement>(null);
  const isSubmittingRef = useRef(false);
  const handleSubmitRef = useRef<
    ((
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      submitOptions?: SubmitOptions,
    ) => Promise<void>) | null
  >(null);
  const inputValueRef = useRef(input);
  const selectedProjectId = selectedProject?.projectId;

  // Prefer the stable backend-allocated id (selectedSession.id) but fall back
  // to currentSessionId for a just-established session that hasn't been
  // handed back to the parent's `selectedSession` prop yet.
  const sessionKey = selectedSession?.id || currentSessionId || null;

  const [queuedDraft, setQueuedDraft] = useState<QueuedDraft | null>(() => {
    if (typeof window === 'undefined' || !sessionKey) {
      return null;
    }
    return restoreQueuedDraft(sessionKey);
  });
  // Which session the in-memory `queuedDraft` belongs to. On a session switch
  // there is one commit where `sessionKey` already points at the new session
  // while `queuedDraft` still holds the old session's draft; the persistence
  // effect must not write across that gap.
  const queuedDraftSessionRef = useRef<string | null>(sessionKey);

  const { queuedPrompt, enqueue: enqueuePrompt, clearQueue: clearQueuedPrompt } = useQueuedPrompt({
    isLoading,
    sessionId: currentSessionId ?? selectedSession?.id,
    onFire: (text) => {
      setInput(text);
      inputValueRef.current = text;
      setTimeout(() => {
        handleSubmitRef.current?.(createFakeSubmitEvent());
      }, 0);
    },
  });

  const handleBuiltInCommand = useCallback(
    (result: CommandExecutionResult) => {
      const { action, data } = result;
      switch (action) {
        case 'help':
          setCommandModalPayload({
            kind: 'help',
            data: (data || {}) as HelpCommandData,
          });
          break;

        case 'models':
          setCommandModalPayload({
            kind: 'models',
            data: (data || {}) as ModelCommandData,
          });
          break;

        case 'cost': {
          setCommandModalPayload({
            kind: 'cost',
            data: (data || {}) as CostCommandData,
          });
          break;
        }

        case 'status': {
          setCommandModalPayload({
            kind: 'status',
            data: (data || {}) as StatusCommandData,
          });
          break;
        }

        case 'memory':
          if (data.error) {
            addMessage({
              type: 'assistant',
              content: `Warning: ${data.message}`,
              timestamp: Date.now(),
            });
          } else {
            addMessage({
              type: 'assistant',
              content: `${data.message}\n\nPath: \`${data.path}\``,
              timestamp: Date.now(),
            });
            if (data.exists && onFileOpen) {
              onFileOpen(data.path);
            }
          }
          break;

        case 'config':
          onShowSettings?.();
          break;

        default:
          console.warn('Unknown built-in command action:', action);
      }
    },
    [onFileOpen, onShowSettings, addMessage],
  );

  const closeCommandModal = useCallback(() => {
    setCommandModalPayload(null);
  }, []);

  const handleCustomCommand = useCallback(async (result: CommandExecutionResult) => {
    const { content, hasBashCommands } = result;

    if (hasBashCommands) {
      const confirmed = window.confirm(
        'This command contains bash commands that will be executed. Do you want to proceed?',
      );
      if (!confirmed) {
        addMessage({
          type: 'assistant',
          content: 'Command execution cancelled',
          timestamp: Date.now(),
        });
        return;
      }
    }

    const commandContent = content || '';
    setInput(commandContent);
    inputValueRef.current = commandContent;

    // Defer submit to next tick so the command text is reflected in UI before dispatching.
    // The expanded body is the message itself: it skips slash-command interception.
    setTimeout(() => {
      if (handleSubmitRef.current) {
        handleSubmitRef.current(createFakeSubmitEvent(), { skipCommandInterception: true });
      }
    }, 0);
  }, [addMessage]);

  const executeCommand = useCallback(
    async (command: SlashCommand, rawInput?: string) => {
      if (!command || !selectedProject) {
        return;
      }

      try {
        const effectiveInput = rawInput ?? input;
        // Everything typed after the command name is its argument text, line
        // breaks included (`[\s\S]`, unlike `.`), trimmed as the Claude Code CLI
        // does. `$ARGUMENTS` gets it verbatim; `$1`, `$2`, … get its tokens.
        // The name must open the input and end at whitespace or the end: a pick
        // from the slash menu passes the whole composer, where the name may
        // appear later or inside a longer word ("see /echo2 …" has no arguments).
        const commandMatch = effectiveInput
          .trimStart()
          .match(new RegExp(`^${escapeRegExp(command.name)}(?=\\s|$)([\\s\\S]*)`));
        const rawArgs = commandMatch ? commandMatch[1].trim() : '';
        const args = rawArgs ? rawArgs.split(/\s+/) : [];

        // The `/api/commands/execute` context sends `projectId` now instead of
        // a folder-derived project name; the path is still included verbatim.
        const context = {
          projectPath: selectedProject.fullPath || selectedProject.path,
          projectId: selectedProject.projectId,
          sessionId: currentSessionId,
          provider,
          model: provider === 'cursor'
            ? cursorModel
            : provider === 'codex'
              ? codexModel
              : provider === 'opencode'
                ? opencodeModel
                : claudeModel,
          tokenUsage: tokenBudget,
        };

        const response = await authenticatedFetch('/api/commands/execute', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            commandName: command.name,
            commandPath: command.path,
            args,
            rawArgs,
            context,
          }),
        });

        if (!response.ok) {
          let errorMessage = `Failed to execute command (${response.status})`;
          try {
            const errorData = await response.json();
            errorMessage = errorData?.message || errorData?.error || errorMessage;
          } catch {
            // Ignore JSON parse failures and use fallback message.
          }
          throw new Error(errorMessage);
        }

        const result = (await response.json()) as CommandExecutionResult;
        if (result.type === 'builtin') {
          handleBuiltInCommand(result);
          setInput('');
          inputValueRef.current = '';
        } else if (result.type === 'custom') {
          await handleCustomCommand(result);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error executing command:', error);
        addMessage({
          type: 'assistant',
          content: `Error executing command: ${message}`,
          timestamp: Date.now(),
        });
      }
    },
    [
      claudeModel,
      codexModel,
      currentSessionId,
      cursorModel,
      opencodeModel,
      azureModel,
      handleBuiltInCommand,
      handleCustomCommand,
      input,
      provider,
      selectedProject,
      addMessage,
      tokenBudget,
    ],
  );

  const {
    slashCommands,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    handleCommandInputChange,
    handleCommandMenuKeyDown,
  } = useSlashCommands({
    selectedProject,
    provider,
    input,
    setInput,
    textareaRef,
    onExecuteCommand: executeCommand,
  });

  const {
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    setCursorPosition,
    handleFileMentionsKeyDown,
  } = useFileMentions({
    selectedProject,
    input,
    setInput,
    textareaRef,
  });

  const syncInputOverlayScroll = useCallback((target: HTMLTextAreaElement) => {
    if (!inputHighlightRef.current || !target) {
      return;
    }
    inputHighlightRef.current.scrollTop = target.scrollTop;
    inputHighlightRef.current.scrollLeft = target.scrollLeft;
  }, []);

  const handleImageFiles = useCallback((files: File[]) => {
    // A new attempt replaces messages about files that never got attached.
    setImageErrors(new Map());
    const validFiles = files.filter((file) => {
      try {
        if (!file || typeof file !== 'object') {
          console.warn('Invalid file object:', file);
          return false;
        }

        if (!file.type || !file.type.startsWith('image/')) {
          return false;
        }

        // Oversized / non-uploadable formats are re-encoded below, not rejected.
        return true;
      } catch (error) {
        console.error('Error validating file:', error, file);
        return false;
      }
    });

    if (validFiles.length === 0) return;

    // Snapshot bytes NOW, while the File is still readable. Clipboard/picker
    // Files on Android Chrome (and scrcpy) are backed by content:// URIs that
    // become unreadable a tick later — held until send, they read as an empty
    // (all-zero) blob, so the upload silently lands a blank image. Re-wrap each
    // File around its bytes immediately to detach it from the volatile source,
    // and verify the bytes are a real encoded image (the failure mode is a
    // raw-RGBA / all-zero buffer mislabeled image/png — no valid signature).
    void Promise.all(
      validFiles.map(async (file) => {
        const fail = (msg: string) => {
          setImageErrors((previous) => {
            const next = new Map(previous);
            next.set(file.name || 'image', msg);
            return next;
          });
          return null;
        };
        try {
          const buf = await file.arrayBuffer();
          if (buf.byteLength === 0) {
            return fail('Image was empty — re-attach it');
          }
          if (buf.byteLength > MAX_IMAGE_BYTES || !UPLOADABLE_TYPES.has(file.type)) {
            const shrunk = await shrinkImage(buf, file);
            return shrunk ?? fail(`Could not use "${file.name || 'image'}" — format not readable by this browser or too large`);
          }
          if (!hasValidImageSignature(buf, file.type)) {
            return fail('Image looks corrupt (not a real image file) — re-attach it');
          }
          return new File([buf], file.name, { type: file.type });
        } catch (error) {
          console.error('Failed to read image bytes:', error, file);
          return fail('Could not read image — re-attach it');
        }
      }),
    ).then((snapshots) => {
      const stable = snapshots.filter((f): f is File => f !== null);
      if (stable.length === 0) return;
      // Name every image past the limit instead of silently dropping it (it
      // never gets a thumbnail, so the composer lists it as an orphan error).
      const freeSlots = Math.max(0, MAX_ATTACHED_IMAGES - attachedImagesRef.current.length);
      const accepted = stable.slice(0, freeSlots);
      const refused = stable.slice(freeSlots);
      if (refused.length > 0) {
        setImageErrors((previous) => {
          const next = new Map(previous);
          refused.forEach((file) => {
            next.set(file.name || 'image', `Not attached — over the ${MAX_ATTACHED_IMAGES}-image limit`);
          });
          return next;
        });
      }
      if (accepted.length > 0) {
        setAttachedImages((previous) => [...previous, ...accepted].slice(0, MAX_ATTACHED_IMAGES));
      }
    });
  }, []);

  // Any other file is saved in the project's temp-files/ folder right away and
  // shown as a card; on send its path is appended to the message text, so it
  // survives queueing and steering, and the agent reads the file from there.
  const handleOtherFiles = useCallback(async (files: File[]) => {
    const projectId = selectedProject?.projectId;
    if (!projectId || files.length === 0) return;
    setImageErrors(new Map());
    setIsAttachingFiles(true);
    try {
      const response = await api.uploadAttachments(projectId, files);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(body.paths) || body.paths.length === 0) {
        throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`);
      }
      const added = (body.paths as string[]).map((filePath, index) => ({
        name: filePath.split('/').pop() || files[index]?.name || 'file',
        path: filePath,
        size: files[index]?.size ?? 0,
      }));
      setAttachedFiles((previous) => [...previous, ...added]);
      textareaRef.current?.focus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setImageErrors((previous) => {
        const next = new Map(previous);
        files.forEach((file) => next.set(file.name || 'file', `Not attached — ${message}`));
        return next;
      });
    } finally {
      setIsAttachingFiles(false);
    }
  }, [selectedProject?.projectId]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData.items);

      // One call for the whole paste: each call resets the error list and
      // counts free slots once, so attaching images one by one would hide
      // errors from earlier images and let a paste overfill the composer.
      const pastedImages = items
        .filter((item) => item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (pastedImages.length > 0) {
        handleImageFiles(pastedImages);
      }

      // A long text paste becomes a block; only its marker goes into the textarea.
      const pastedText = pastedImages.length === 0 ? event.clipboardData.getData('text/plain') : '';
      const pasteSettings = readPasteSettings();
      if (pastedText && pasteSettings.collapseLongPastes && shouldCollapsePaste(pastedText, pasteSettings)) {
        event.preventDefault();
        const textarea = event.currentTarget;
        const block: PastedTextBlock = { id: nextPastedTextId(pastedBlocksRef.current), text: pastedText };
        const marker = pastedTextMarker(block);
        const current = inputValueRef.current;
        const start = textarea.selectionStart ?? current.length;
        const end = textarea.selectionEnd ?? start;
        const next = current.slice(0, start) + marker + current.slice(end);
        pastedBlocksRef.current = [...pastedBlocksRef.current, block];
        setPastedBlocks(pastedBlocksRef.current);
        setInput(next);
        inputValueRef.current = next;
        const caret = start + marker.length;
        requestAnimationFrame(() => {
          textarea.setSelectionRange(caret, caret);
        });
        return;
      }

      // Copied files that are not images (a .txt, a PDF) travel as paths.
      const otherFiles = Array.from(event.clipboardData.files).filter((file) => !file.type.startsWith('image/'));
      if (otherFiles.length > 0) {
        event.preventDefault();
        void handleOtherFiles(otherFiles);
      }

      if (items.length === 0 && event.clipboardData.files.length > 0) {
        const files = Array.from(event.clipboardData.files);
        const imageFiles = files.filter((file) => file.type.startsWith('image/'));
        if (imageFiles.length > 0) {
          handleImageFiles(imageFiles);
        }
      }
    },
    [handleImageFiles, handleOtherFiles],
  );

  // Text sent from the terminal panel ("To chat") arrives as a block.
  useEffect(() => {
    const handleAddBlock = (event: Event) => {
      const text = (event as CustomEvent<ChatAddBlockDetail>).detail?.text;
      if (typeof text !== 'string' || text === '') {
        return;
      }
      // Refs first, synchronously: a second block sent before the re-render
      // must not reuse this block's id.
      const next = appendBlock(inputValueRef.current, pastedBlocksRef.current, text);
      pastedBlocksRef.current = next.blocks;
      inputValueRef.current = next.input;
      setPastedBlocks(next.blocks);
      setInput(next.input);
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(next.input.length, next.input.length);
      });
    };
    window.addEventListener(CHAT_ADD_BLOCK_EVENT, handleAddBlock);
    return () => window.removeEventListener(CHAT_ADD_BLOCK_EVENT, handleAddBlock);
  }, []);

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    // Any raster image; big or non-uploadable ones (HEIC, 12MB JPEG) are
    // re-encoded in handleImageFiles. No maxSize here: dropzone rejections are
    // silent, which is exactly how phone photos used to vanish.
    // SVG stays excluded: inline base64 SVG can execute JS in certain render contexts.
    accept: {
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/png': ['.png'],
      'image/gif': ['.gif'],
      'image/webp': ['.webp'],
      'image/heic': ['.heic'],
      'image/heif': ['.heif'],
      'image/avif': ['.avif'],
      'image/bmp': ['.bmp'],
    },
    // No maxFiles: dropzone refuses the whole drop past the limit, so
    // handleImageFiles attaches what fits and names the rest.
    onDrop: handleImageFiles,
    onDropRejected: (rejections) => {
      // Not an image: attach it as a file (its path goes into the message).
      const otherFiles = rejections
        .filter(({ errors }) => errors.some((error) => error.code === 'file-invalid-type'))
        .map(({ file }) => file);
      if (otherFiles.length > 0) {
        void handleOtherFiles(otherFiles);
      }
      const remaining = rejections.filter(({ file }) => !otherFiles.includes(file));
      if (remaining.length === 0) return;
      setImageErrors((previous) => {
        const next = new Map(previous);
        remaining.forEach(({ file, errors }) => {
          next.set(file.name || 'image', errors[0]?.message || 'File not accepted');
        });
        return next;
      });
    },
    noClick: true,
    noKeyboard: true,
  });

  // Snapshot of everything `chat.send` needs beyond the text itself. Built at
  // send time for immediate sends and at queue time for queued ones, so a
  // queued message keeps the provider settings it was composed under even if
  // it is later dispatched outside this composer (app-level auto-send).
  const buildSendOptions = useCallback((currentInput: string): QueuedSendOptions => {
    const getToolsSettings = () => {
      try {
        const settingsKey =
          provider === 'cursor'
            ? 'cursor-tools-settings'
            : provider === 'codex'
              ? 'codex-settings'
              : provider === 'opencode'
                  ? 'opencode-settings'
                : 'claude-settings';
        const savedSettings = safeLocalStorage.getItem(settingsKey);
        if (savedSettings) {
          return JSON.parse(savedSettings);
        }
      } catch (error) {
        console.error('Error loading tools settings:', error);
      }

      return {
        allowedTools: [],
        disallowedTools: [],
        skipPermissions: false,
      };
    };

    const toolsSettings = getToolsSettings();
    const model =
      provider === 'cursor'
        ? cursorModel
        : provider === 'codex'
          ? codexModel
          : provider === 'opencode'
            ? opencodeModel
            : claudeModel;

    return {
      model,
      effort: effortLevel !== DEFAULT_EFFORT ? effortLevel : 'default',
      permissionMode,
      toolsSettings,
      skipPermissions: toolsSettings?.skipPermissions || false,
      sessionSummary: getNotificationSessionSummary(selectedSession, currentInput),
    };
  }, [
    claudeModel,
    codexModel,
    cursorModel,
    effortLevel,
    opencodeModel,
    permissionMode,
    provider,
    selectedSession,
  ]);

  // A Claude run keeps its CLI input open, so a message sent while it works
  // can go into the running turn ("steering") — read at the next tool call,
  // nothing stopped. Other providers have no such channel and queue instead.
  const steeringSessionId = provider === 'claude' ? (currentSessionId || selectedSession?.id || null) : null;
  const canSteer = isLoading && Boolean(steeringSessionId);

  // Holds text to send as the next turn, merged into an already queued draft.
  const queueTextForNextTurn = useCallback((content: string) => {
    queuedDraftSessionRef.current = sessionKey;
    setQueuedDraft((previous) => (
      previous
        ? { ...previous, content: `${previous.content}\n\n${content}` }
        : { content, images: [], options: buildSendOptions(content) }
    ));
  }, [buildSendOptions, sessionKey]);

  const { pendingSteers, steer } = useSteeredMessages({
    latestMessage,
    sessionId: steeringSessionId,
    sendMessage,
    // The turn ended before the message reached it: it becomes the next turn.
    onRejected: queueTextForNextTurn,
    onDropped: (content, reason) => {
      if (reason === 'not_read') {
        // The run finished on its own and the CLI never picked it up.
        queueTextForNextTurn(content);
        return;
      }
      // Stopped (or failed) with the message unread: hand the text back so
      // nothing typed is lost; the person decides whether to send it again.
      setInput((previous) => {
        const next = previous.trim() ? `${content}\n\n${previous}` : content;
        inputValueRef.current = next;
        return next;
      });
    },
  });

  const handleSubmit = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      submitOptions?: SubmitOptions,
    ) => {
      event.preventDefault();
      // Long pastes travel as markers in the textarea; the message carries their text.
      const currentInput = withAttachedFiles(
        expandPastedText(inputValueRef.current, pastedBlocksRef.current),
        attachedFilesRef.current,
      );
      if (!currentInput.trim() || !selectedProject) {
        return;
      }

      // /btw <text> — inject steering message into the currently-running turn.
      const btwMatch = submitOptions?.skipCommandInterception
        ? null
        : currentInput.trim().match(/^\/btw\s+([\s\S]+)/);
      if (btwMatch) {
        const btwContent = btwMatch[1].trim();
        const sessionId = currentSessionId;
        if (btwNoticeTimerRef.current) clearTimeout(btwNoticeTimerRef.current);
        // `/btw` is the explicit spelling of what a plain send does while a
        // Claude turn runs: the text goes into the running turn.
        if (btwContent && canSteer && sessionId) {
          steer(btwContent);
          lastSubmittedInputRef.current = '';
        } else {
          setBtwNotice('no_turn');
          btwNoticeTimerRef.current = setTimeout(() => setBtwNotice(null), 3000);
        }
        setInput('');
        inputValueRef.current = '';
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
        return;
      }

      // A Claude turn is running: deliver the message into it. Claude reads it
      // at its next tool call; the pending card shows it until then. Images are
      // uploaded first and travel as saved files whose paths the server appends
      // to the text. Slash commands cannot ride along (a command has to run as a
      // command), so those wait in the queue below.
      if (canSteer && !submitOptions?.queueOnly) {
        const trimmed = currentInput.trim();
        const firstToken = trimmed.split(/\s/, 1)[0];
        const isSlashCommand = trimmed.startsWith('/')
          && (firstToken === '/help' || slashCommands.some((cmd: SlashCommand) => cmd.name === firstToken));
        let steerImages: unknown[] = [];
        let imageUploadFailed = false;
        if (!isSlashCommand && attachedImages.length > 0) {
          try {
            const formData = new FormData();
            attachedImages.forEach((file) => formData.append('images', file));
            const response = await authenticatedFetch('/api/assets/images', {
              method: 'POST',
              headers: {},
              body: formData,
            });
            if (!response.ok) {
              throw new Error('upload failed');
            }
            steerImages = (await response.json()).images || [];
          } catch (error) {
            // Fall through to the queue below, which retries the upload later.
            console.error('Image upload for a steered message failed:', error);
            imageUploadFailed = true;
          }
        }
        if (!isSlashCommand && !imageUploadFailed && steer(trimmed, steerImages)) {
          setAttachedImages([]);
          setAttachedFiles([]);
          setUploadingImages(new Map());
          setImageErrors(new Map());
          // The stop button's "nothing answered yet, restore the prompt" guess
          // would otherwise pull a stale prompt back after a steer.
          lastSubmittedInputRef.current = '';
          setInput('');
          inputValueRef.current = '';
          resetCommandMenuState();
          setIsTextareaExpanded(false);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
          }
          safeLocalStorage.removeItem(`draft_input_${selectedProject.projectId}`);
          setIsUserScrolledUp(false);
          setTimeout(() => scrollToBottom(), 100);
          return;
        }
      }

      // A turn is already in flight: stash this message instead of sending it.
      // It's auto-flushed (re-running this same function) once the turn ends,
      // so it still goes through slash-command interception, image upload, etc.
      if (isLoading) {
        queuedDraftSessionRef.current = sessionKey;
        setQueuedDraft({
          content: currentInput,
          images: attachedImages,
          options: buildSendOptions(currentInput),
        });
        setInput('');
        inputValueRef.current = '';
        setAttachedImages([]);
        setAttachedFiles([]);
        setUploadingImages(new Map());
        setImageErrors(new Map());
        resetCommandMenuState();
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        // selectedProject is guaranteed by the guard at the top of handleSubmit.
        safeLocalStorage.removeItem(`draft_input_${selectedProject.projectId}`);
        return;
      }

      // Intercept slash commands only when "/" is the first input character.
      // Also accept exact "help" as a convenience alias for users who expect CLI-style help.
      const commandInput = currentInput.trimEnd();
      const isHelpAlias = commandInput.trim().toLowerCase() === 'help';
      if (!submitOptions?.skipCommandInterception && (commandInput.startsWith('/') || isHelpAlias)) {
        // The name ends at the first whitespace of any kind, so "/cmd" followed
        // by a line break still runs /cmd (the Claude Code CLI splits the same way).
        const firstWhitespace = commandInput.search(/\s/);
        const commandName = isHelpAlias
          ? '/help'
          : firstWhitespace > 0 ? commandInput.slice(0, firstWhitespace) : commandInput;
        const matchedCommand =
          slashCommands.find((cmd: SlashCommand) => cmd.name === commandName) ||
          (commandName === '/help'
            ? ({
                name: '/help',
                description: 'Show help documentation for Claude Code',
                namespace: 'builtin',
                metadata: { type: 'builtin' },
              } as SlashCommand)
            : undefined);
        if (matchedCommand && matchedCommand.type !== 'skill') {
          executeCommand(matchedCommand, isHelpAlias ? '/help' : commandInput);
          setInput('');
          inputValueRef.current = '';
          setAttachedImages([]);
          setAttachedFiles([]);
          setUploadingImages(new Map());
          setImageErrors(new Map());
          resetCommandMenuState();
          setIsTextareaExpanded(false);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
          }
          return;
        }
      }

      const messageContent = currentInput;

      if (isSubmittingRef.current) return;
      isSubmittingRef.current = true;

      // Clear input immediately to prevent double-submit during async upload
      const imagesToUpload = [...attachedImages];
      setInput('');
      inputValueRef.current = '';
      setAttachedImages([]);
      setAttachedFiles([]);
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      let uploadedImages: unknown[] = [];
      if (imagesToUpload.length > 0) {
        const formData = new FormData();
        imagesToUpload.forEach((file) => {
          formData.append('images', file);
        });

        try {
          const response = await authenticatedFetch('/api/assets/images', {
            method: 'POST',
            headers: {},
            body: formData,
          });

          if (!response.ok) {
            const detail = await response.json().catch(() => null);
            throw new Error(detail?.error || 'Failed to upload images');
          }

          const result = await response.json();
          uploadedImages = result.images;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Image upload failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to upload images: ${message}`,
            timestamp: new Date(),
          });
          isSubmittingRef.current = false;
          return;
        }
      }

      const effectiveSessionId =
        currentSessionId || selectedSession?.id || sessionStorage.getItem('cursorSessionId');

      const userMessage: ChatMessage = {
        type: 'user',
        content: currentInput,
        images: uploadedImages as any,
        timestamp: new Date(),
      };

      lastSubmittedInputRef.current = currentInput;
      addMessage(userMessage);
      setIsLoading(true); // Processing banner starts
      isSubmittingRef.current = false; // safe to release: isLoading now guards re-entry
      setCanAbortSession(true);
      setClaudeStatus({
        text: 'Processing',
        tokens: 0,
        can_interrupt: true,
      });

      setIsUserScrolledUp(false);
      setTimeout(() => scrollToBottom(), 100);

      if (!effectiveSessionId && !selectedSession?.id) {
        // This tracks only that a request is in flight before the provider has
        // emitted its real session id; routing still waits for session_created.
        pendingViewSessionRef.current = { startedAt: Date.now() };
      }
      if (effectiveSessionId) {
        onSessionActive?.(effectiveSessionId);
        onSessionProcessing?.(effectiveSessionId);
      }

      const getToolsSettings = () => {
        try {
          const settingsKey =
            provider === 'cursor'
              ? 'cursor-tools-settings'
              : provider === 'codex'
                ? 'codex-settings'
                : provider === 'opencode'
                  ? 'opencode-settings'
                  : provider === 'azure'
                    ? 'azure-settings'
                : 'claude-settings';
          const savedSettings = safeLocalStorage.getItem(settingsKey);
          if (savedSettings) {
            return JSON.parse(savedSettings);
          }
        } catch (error) {
          console.error('Error loading tools settings:', error);
        }

        return {
          allowedTools: [],
          disallowedTools: [],
          skipPermissions: false,
        };
      };

      const toolsSettings = getToolsSettings();
      const resolvedProjectPath = selectedProject.fullPath || selectedProject.path || '';
      const sessionSummary = getNotificationSessionSummary(selectedSession, currentInput);

      if (provider === 'cursor') {
        sendMessage({
          type: 'cursor-command',
          command: messageContent,
          sessionId: effectiveSessionId,
          options: {
            cwd: resolvedProjectPath,
            projectPath: resolvedProjectPath,
            sessionId: effectiveSessionId,
            resume: Boolean(effectiveSessionId),
            model: cursorModel,
            skipPermissions: toolsSettings?.skipPermissions || false,
            sessionSummary,
            toolsSettings,
          },
        });
      } else if (provider === 'codex') {
        sendMessage({
          type: 'codex-command',
          command: messageContent,
          sessionId: effectiveSessionId,
          options: {
            cwd: resolvedProjectPath,
            projectPath: resolvedProjectPath,
            sessionId: effectiveSessionId,
            resume: Boolean(effectiveSessionId),
            model: codexModel,
            sessionSummary,
            permissionMode: permissionMode === 'plan' ? 'default' : permissionMode,
          },
        });
      } else if (provider === 'opencode') {
        sendMessage({
          type: 'opencode-command',
          command: messageContent,
          sessionId: effectiveSessionId,
          options: {
            cwd: resolvedProjectPath,
            projectPath: resolvedProjectPath,
            sessionId: effectiveSessionId,
            resume: Boolean(effectiveSessionId),
            model: opencodeModel,
            sessionSummary,
            permissionMode,
            toolsSettings,
          },
        });
      } else if (provider === 'azure') {
        sendMessage({
          type: 'azure-command',
          command: messageContent,
          sessionId: effectiveSessionId,
          options: {
            cwd: resolvedProjectPath,
            projectPath: resolvedProjectPath,
            sessionId: effectiveSessionId,
            model: azureModel,
          },
        });
      } else {
        sendMessage({
          type: 'claude-command',
          command: messageContent,
          options: {
            projectPath: resolvedProjectPath,
            cwd: resolvedProjectPath,
            sessionId: effectiveSessionId,
            resume: Boolean(effectiveSessionId),
            toolsSettings,
            permissionMode,
            model: claudeModel,
            effort: effortLevel !== DEFAULT_EFFORT ? effortLevel : 'default',
            sessionSummary,
            images: uploadedImages,
          },
        });
      }

      resetCommandMenuState();
      setUploadingImages(new Map());
      setImageErrors(new Map());
      setIsTextareaExpanded(false);
      // Effort is per-session and persisted; do NOT reset it after each send.
      // No draft cleanup here: the input was cleared before the upload above,
      // which already dropped the saved draft. Removing it again now would wipe
      // text the user typed (in this or another chat) while the upload ran.
    },
    [
      selectedSession,
      attachedImages,
      claudeModel,
      codexModel,
      currentSessionId,
      cursorModel,
      buildSendOptions,
      executeCommand,
      opencodeModel,
      azureModel,
      isLoading,
      onSessionActive,
      onSessionProcessing,
      pendingViewSessionRef,
      permissionMode,
      provider,
      resetCommandMenuState,
      scrollToBottom,
      selectedProject,
      sendMessage,
      sessionKey,
      setCanAbortSession,
      addMessage,
      setClaudeStatus,
      setIsLoading,
      setIsUserScrolledUp,
      slashCommands,
      effortLevel,
      canSteer,
      steer,
    ],
  );

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  useEffect(() => {
    inputValueRef.current = input;
  }, [input]);

  // Once the in-flight turn ends, replay the queued draft through the normal
  // submit path (slash commands, image upload, etc. all still apply).
  const wasLoadingRef = useRef(isLoading);
  const flushSessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    const wasLoading = wasLoadingRef.current;
    wasLoadingRef.current = isLoading;

    // A session switch changes which session `isLoading` describes, so this
    // transition says nothing about the queued draft's own session. Never
    // flush across it — the swap effect below replaces `queuedDraft` with the
    // new session's saved draft right after this.
    if (flushSessionKeyRef.current !== sessionKey) {
      flushSessionKeyRef.current = sessionKey;
      return;
    }

    if (isLoading || !queuedDraft) {
      return;
    }

    // Turn just ended in this session: flush immediately. Otherwise this is a
    // saved draft restored into an apparently idle session — hold it briefly
    // so the `chat_subscribed` ack can flip `isLoading` if a run is actually
    // still live (the cleanup below cancels the send in that case).
    const delay = wasLoading ? 0 : 750;
    const timer = setTimeout(() => {
      // The saved key is the claim ticket shared with the app-level auto-send
      // (which handles sessions that finish while not viewed). If it's gone,
      // the message was already dispatched — don't send it twice.
      if (sessionKey && !readQueuedMessage(sessionKey)) {
        setQueuedDraft(null);
        return;
      }
      setQueuedDraft(null);
      setInput(queuedDraft.content);
      inputValueRef.current = queuedDraft.content;
      setAttachedImages(queuedDraft.images);
      setTimeout(() => {
        handleSubmitRef.current?.(createFakeSubmitEvent());
      }, 0);
    }, delay);
    return () => clearTimeout(timer);
  }, [isLoading, queuedDraft, sessionKey, setInput]);

  const editQueuedDraft = useCallback(() => {
    if (!queuedDraft) {
      return;
    }
    setQueuedDraft(null);
    setInput(queuedDraft.content);
    inputValueRef.current = queuedDraft.content;
    setAttachedImages(queuedDraft.images);
    textareaRef.current?.focus();
  }, [queuedDraft]);

  const deleteQueuedDraft = useCallback(() => {
    setQueuedDraft(null);
  }, []);

  // Persist the queued draft under its session's key. Must be defined BEFORE
  // the swap effect below: on a session switch there is one commit where
  // `sessionKey` already points at the new session while `queuedDraft` (and
  // the owner ref) still describe the old one — the ref mismatch makes this
  // effect skip that commit instead of writing/clearing across sessions.
  useEffect(() => {
    if (!sessionKey || queuedDraftSessionRef.current !== sessionKey) {
      return;
    }
    if (queuedDraft?.content) {
      writeQueuedMessage(sessionKey, { content: queuedDraft.content, options: queuedDraft.options });
    } else {
      clearQueuedMessage(sessionKey);
    }
  }, [queuedDraft, sessionKey]);

  // Switching sessions swaps in that session's queued draft (image
  // attachments can't survive a reload, so only text and options restore).
  useEffect(() => {
    queuedDraftSessionRef.current = sessionKey;
    if (!sessionKey) {
      setQueuedDraft(null);
      return;
    }
    setQueuedDraft(restoreQueuedDraft(sessionKey));
  }, [sessionKey]);

  useEffect(() => {
    if (!selectedProjectId) {
      return;
    }
    const savedInput = safeLocalStorage.getItem(`draft_input_${selectedProjectId}`) || '';
    const savedPastes = parseStoredBlocks(safeLocalStorage.getItem(`draft_pastes_${selectedProjectId}`));
    pastedBlocksRef.current = savedPastes;
    setPastedBlocks(savedPastes);
    setInput((previous) => {
      const next = previous === savedInput ? previous : savedInput;
      inputValueRef.current = next;
      return next;
    });
    // Clear any queued prompt when project changes — prevents leaked sends to wrong project.
    clearQueuedPrompt();
  }, [selectedProjectId]);

  useEffect(() => {
    if (!selectedProjectId) {
      return;
    }
    if (input !== '') {
      safeLocalStorage.setItem(`draft_input_${selectedProjectId}`, input);
    } else {
      safeLocalStorage.removeItem(`draft_input_${selectedProjectId}`);
    }
  }, [input, selectedProjectId]);

  // Keep only blocks whose marker is still in the draft; an empty input (sent
  // or cleared) drops them all.
  useEffect(() => {
    if (!selectedProjectId) {
      return;
    }
    const key = `draft_pastes_${selectedProjectId}`;
    if (input === '') {
      if (pastedBlocksRef.current.length > 0) {
        pastedBlocksRef.current = [];
        setPastedBlocks([]);
      }
      safeLocalStorage.removeItem(key);
      return;
    }
    const live = blocksInInput(input, pastedBlocks);
    if (live.length > 0) {
      safeLocalStorage.setItem(key, JSON.stringify(live));
    } else {
      safeLocalStorage.removeItem(key);
    }
  }, [input, pastedBlocks, selectedProjectId]);

  const visiblePastedBlocks = useMemo(() => blocksInInput(input, pastedBlocks), [input, pastedBlocks]);

  const removePastedBlock = useCallback((id: number) => {
    const block = pastedBlocksRef.current.find((candidate) => candidate.id === id);
    if (!block) return;
    const next = removePastedTextMarker(inputValueRef.current, block);
    pastedBlocksRef.current = pastedBlocksRef.current.filter((candidate) => candidate.id !== id);
    setPastedBlocks(pastedBlocksRef.current);
    setInput(next);
    inputValueRef.current = next;
  }, []);

  useEffect(() => {
    if (!textareaRef.current) {
      return;
    }
    // Re-run when input changes so restored drafts get the same autosize behavior as typed text.
    textareaRef.current.style.height = 'auto';
    textareaRef.current.style.height = `${Math.max(22, textareaRef.current.scrollHeight)}px`;
    const lineHeight = parseInt(window.getComputedStyle(textareaRef.current).lineHeight);
    const expanded = textareaRef.current.scrollHeight > lineHeight * 2;
    setIsTextareaExpanded(expanded);
  }, [input]);

  useEffect(() => {
    if (!textareaRef.current || input.trim()) {
      return;
    }
    textareaRef.current.style.height = 'auto';
    setIsTextareaExpanded(false);
  }, [input]);

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const newValue = event.target.value;
      const cursorPos = event.target.selectionStart;

      setInput(newValue);
      inputValueRef.current = newValue;
      setCursorPosition(cursorPos);

      if (!newValue.trim()) {
        event.target.style.height = 'auto';
        setIsTextareaExpanded(false);
        resetCommandMenuState();
        return;
      }

      handleCommandInputChange(newValue, cursorPos);
    },
    [handleCommandInputChange, resetCommandMenuState, setCursorPosition],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (handleCommandMenuKeyDown(event)) {
        return;
      }

      if (handleFileMentionsKeyDown(event)) {
        return;
      }

      if (event.key === 'Tab' && !showFileDropdown && !showCommandMenu) {
        event.preventDefault();
        cyclePermissionMode();
        return;
      }

      if (event.key === 'Enter') {
        const endedJustNow =
          performance.now() - lastCompositionEndAtRef.current < SAFARI_IME_RACE_WINDOW_MS;
        if (event.nativeEvent.isComposing || isComposingRef.current || endedJustNow) {
          return;
        }

        if (event.altKey && isLoading && !event.shiftKey) {
          // Alt+Enter while a turn runs: hold it for after the turn instead of
          // sending it into the running one.
          event.preventDefault();
          handleSubmit(event, { queueOnly: true });
        } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
          event.preventDefault();
          handleSubmit(event);
        } else if (
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !sendByCtrlEnter &&
          // On an on-screen keyboard Enter is the only way to start a new line:
          // there is no Shift+Enter to reach for, so sending on it makes a
          // multi-line prompt impossible to type. Touch devices submit with the
          // send button instead.
          !hasSoftKeyboard()
        ) {
          event.preventDefault();
          handleSubmit(event);
        }
      }
    },
    [
      cyclePermissionMode,
      handleCommandMenuKeyDown,
      handleFileMentionsKeyDown,
      handleSubmit,
      isLoading,
      sendByCtrlEnter,
      showCommandMenu,
      showFileDropdown,
    ],
  );

  // The send menu's "queue instead" choice while a turn runs.
  const handleQueueSubmit = useCallback(
    (event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent) => {
      void handleSubmit(event, { queueOnly: true });
    },
    [handleSubmit],
  );

  const handleTextareaClick = useCallback(
    (event: MouseEvent<HTMLTextAreaElement>) => {
      setCursorPosition(event.currentTarget.selectionStart);
    },
    [setCursorPosition],
  );

  const handleTextareaInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget;
      target.style.height = 'auto';
      target.style.height = `${Math.max(22, target.scrollHeight)}px`;
      setCursorPosition(target.selectionStart);
      syncInputOverlayScroll(target);

      const lineHeight = parseInt(window.getComputedStyle(target).lineHeight);
      setIsTextareaExpanded(target.scrollHeight > lineHeight * 2);
    },
    [setCursorPosition, syncInputOverlayScroll],
  );

  const handleClearInput = useCallback(() => {
    setInput('');
    inputValueRef.current = '';
    resetCommandMenuState();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
    setIsTextareaExpanded(false);
  }, [resetCommandMenuState]);

  const handleAbortSession = useCallback(() => {
    if (!canAbortSession) {
      return;
    }

    // If the agent hasn't responded yet (last message is still the user's),
    // remove the user bubble and restore input so the user can edit and resend.
    // Use the ref (not the closure value) to avoid stale-state races when ESC
    // fires before the re-render that added the user message has flushed.
    const msgs = chatMessagesRef.current;
    const lastMsg = msgs[msgs.length - 1];
    const noAgentResponseYet = lastMsg?.type === 'user' && lastSubmittedInputRef.current;
    if (noAgentResponseYet) {
      removeLastUserMessage();
      setInput(lastSubmittedInputRef.current);
      inputValueRef.current = lastSubmittedInputRef.current;
      lastSubmittedInputRef.current = '';
      setIsLoading(false);
      setCanAbortSession(false);
      setClaudeStatus(null);
      setTimeout(() => textareaRef.current?.focus(), 50);
      return;
    }
    const cursorSessionId =
      typeof window !== 'undefined' ? sessionStorage.getItem('cursorSessionId') : null;

    const candidateSessionIds = [
      currentSessionId,
      provider === 'cursor' ? cursorSessionId : null,
      selectedSession?.id || null,
    ];

    const targetSessionId =
      candidateSessionIds.find((sessionId) => Boolean(sessionId)) || null;

    if (!targetSessionId) {
      console.warn('Abort requested but no concrete session ID is available yet.');
      return;
    }

    sendMessage({
      type: 'abort-session',
      sessionId: targetSessionId,
      provider,
    });
  }, [canAbortSession, removeLastUserMessage, setIsLoading, setCanAbortSession, setClaudeStatus, currentSessionId, provider, selectedSession?.id, sendMessage]);

  const handleGrantToolPermission = useCallback(
    (suggestion: { entry: string; toolName: string }) => {
      if (!suggestion || provider !== 'claude') {
        return { success: false };
      }
      return grantClaudeToolPermission(suggestion.entry);
    },
    [provider],
  );

  const handlePermissionDecision = useCallback(
    (
      requestIds: string | string[],
      decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
    ) => {
      const ids = Array.isArray(requestIds) ? requestIds : [requestIds];
      const validIds = ids.filter(Boolean);
      if (validIds.length === 0) {
        return;
      }

      validIds.forEach((requestId) => {
        sendMessage({
          type: 'claude-permission-response',
          requestId,
          allow: Boolean(decision?.allow),
          updatedInput: decision?.updatedInput,
          message: decision?.message,
          rememberEntry: decision?.rememberEntry,
        });
      });

      setPendingPermissionRequests((previous) => {
        const next = previous.filter((request) => !validIds.includes(request.requestId));
        if (next.length === 0) {
          setClaudeStatus(null);
        }
        return next;
      });
    },
    [sendMessage, setClaudeStatus, setPendingPermissionRequests],
  );

  const [isInputFocused, setIsInputFocused] = useState(false);

  const handleInputFocusChange = useCallback(
    (focused: boolean) => {
      setIsInputFocused(focused);
      onInputFocusChange?.(focused);
    },
    [onInputFocusChange],
  );

  return {
    input,
    setInput,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    effortLevel,
    setEffortLevel,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles: filteredFiles as MentionableFile[],
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedImages,
    setAttachedImages,
    pastedBlocks: visiblePastedBlocks,
    removePastedBlock,
    uploadingImages,
    imageErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    openImagePicker: open,
    addImageFiles: handleImageFiles,
    addOtherFiles: handleOtherFiles,
    isAttachingFiles,
    attachedFiles,
    removeAttachedFile: (index: number) => setAttachedFiles((previous) => previous.filter((_, i) => i !== index)),
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    queuedPrompt,
    clearQueuedPrompt,
    btwNotice,
    canSteer,
    pendingSteers,
    handleQueueSubmit,
    handleSubmit,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    handleInputFocusChange,
    isInputFocused,
    commandModalPayload,
    closeCommandModal,
  };
}
