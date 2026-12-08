import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useTasksSettings } from '../../../contexts/TasksSettingsContext';
import PermissionContext from '../../../contexts/PermissionContext';
import { QuickSettingsPanel } from '../../quick-settings-panel';
import { NotebookPanel } from '../../notebook-panel';
import type { ChatInterfaceProps, ChatMessage, Provider  } from '../types/types';
import type { LLMProvider } from '../../../types/app';
import { useChatProviderState } from '../hooks/useChatProviderState';
import { useChatSessionState } from '../hooks/useChatSessionState';
import { useChatRealtimeHandlers } from '../hooks/useChatRealtimeHandlers';
import { useChatComposerState } from '../hooks/useChatComposerState';
import { useSudoPasswordPrompt } from '../hooks/useSudoPasswordPrompt';
import { useWhisperDictation } from '../hooks/useWhisperDictation';
import { loadWhisperSettings, matchesShortcut, formatShortcut } from '../../settings/view/tabs/VoiceSettingsTab';
import { useSessionStore } from '../../../stores/useSessionStore';
import { api } from '../../../utils/api';

import ChatMessagesPane from './subcomponents/ChatMessagesPane';
import ChatComposer from './subcomponents/ChatComposer';
import PinnedUserMessage from './subcomponents/PinnedUserMessage';
import PromptNavPanel from './subcomponents/PromptNavPanel';
import CommandResultModal from './subcomponents/CommandResultModal';
import SudoPasswordModal from './subcomponents/SudoPasswordModal';
import { isEscapeOwnedElsewhere } from '../utils/escapeOwnership';
import {
  parseDerivedReportMessage,
  parseDerivedSessionPrompt,
  parseParentSessionMessage,
} from '../../../../shared/derivedSessionReport';


type PendingViewSession = {
  startedAt: number;
};

function ChatInterface({
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  latestMessage,
  onFileOpen,
  onInputFocusChange,
  onSessionActive,
  onSessionInactive,
  onSessionProcessing,
  onSessionNotProcessing,
  processingSessions,
  onNavigateToSession,
  onShowSettings,
  autoExpandTools,
  collapseToolsByDefault,
  showRawParameters,
  showThinking,
  showCompactSummaries,
  sendByCtrlEnter,
  showImageThumbnails = true,
  collapseErrorResults = false,
  externalMessageUpdate,
  newSessionTrigger,
  onNewSession,
  onShowAllTasks,
}: ChatInterfaceProps) {
  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const { t } = useTranslation('chat');

  const [showPromptNav, setShowPromptNav] = useState(false);

  const sessionStore = useSessionStore();
  const streamTimerRef = useRef<number | null>(null);
  const accumulatedStreamRef = useRef('');
  const pendingViewSessionRef = useRef<PendingViewSession | null>(null);

  const resetStreamingState = useCallback(() => {
    if (streamTimerRef.current) {
      clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    accumulatedStreamRef.current = '';
  }, []);

  const {
    provider,
    setProvider,
    cursorModel,
    setCursorModel,
    claudeModel,
    setClaudeModel,
    codexModel,
    setCodexModel,
    opencodeModel,
    setOpenCodeModel,
    azureModel,
    setAzureModel,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelCacheCatalog,
    providerModelsLoading,
    providerModelsRefreshing,
    hardRefreshProviderModels,
    selectProviderModel,
  } = useChatProviderState({
    selectedSession,
    selectedProject,
  });

  const {
    chatMessages,
    addMessage,
    clearMessages,
    rewindMessages,
    removeLastUserMessage,
    isLoading,
    setIsLoading,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    canAbortSession,
    setCanAbortSession,
    isUserScrolledUp,
    setIsUserScrolledUp,
    tokenBudget,
    setTokenBudget,
    visibleMessageCount,
    visibleMessages,
    loadEarlierMessages,
    loadAllMessages,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    showLoadAllOverlay,
    claudeStatus,
    setClaudeStatus,
    createDiff,
    scrollContainerRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
  } = useChatSessionState({
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    resetStreamingState,
    pendingViewSessionRef,
    sessionStore,
  });

  const {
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
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedImages,
    setAttachedImages,
    pastedBlocks,
    removePastedBlock,
    uploadingImages,
    imageErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    openImagePicker,
    addOtherFiles,
    isAttachingFiles,
    attachedFiles,
    removeAttachedFile,
    addImageFiles,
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
    isInputFocused: _isInputFocused,
    commandModalPayload,
    closeCommandModal,
  } = useChatComposerState({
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
    latestMessage,
  });

  // When the browser tab becomes visible again, re-query session status so:
  // (1) isLoading/spinner is cleared if the session finished while the tab was hidden,
  // (2) this window registers as a broadcast subscriber if the session is still running.
  useEffect(() => {
    const handleVisibility = () => {
      if (!document.hidden && currentSessionId && ws) {
        sendMessage({ type: 'check-session-status', sessionId: currentSessionId, provider });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [currentSessionId, ws, sendMessage, provider]);

  // On WebSocket reconnect, re-fetch the current session's messages from the server
  // so missed streaming events are shown. Also reset isLoading.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    const providerVal = (localStorage.getItem('selected-provider') as LLMProvider) || 'claude';
    await sessionStore.refreshLatestFromServer(selectedSession.id, {
      provider: (selectedSession.__provider || providerVal) as LLMProvider,
      // Use DB projectId; legacy folder-derived projectName is no longer accepted here.
      projectId: selectedProject.projectId,
      projectPath: selectedProject.fullPath || selectedProject.path || '',
    });
    setIsLoading(false);
    setCanAbortSession(false);
  }, [selectedProject, selectedSession, sessionStore, setIsLoading, setCanAbortSession]);

  useChatRealtimeHandlers({
    latestMessage,
    provider,
    selectedSession,
    currentSessionId,
    setCurrentSessionId,
    setIsLoading,
    setCanAbortSession,
    setClaudeStatus,
    setTokenBudget,
    setPendingPermissionRequests,
    pendingViewSessionRef,
    streamTimerRef,
    accumulatedStreamRef,
    onSessionInactive,
    onSessionActive,
    onSessionProcessing,
    onSessionNotProcessing,
    onNavigateToSession,
    onWebSocketReconnect: handleWebSocketReconnect,
    sessionStore,
  });

  const { pendingSudoRequest, clearSudoRequest } = useSudoPasswordPrompt(latestMessage);

  const handleSudoPasswordSubmit = useCallback(
    (password: string) => {
      if (!pendingSudoRequest) {
        return;
      }
      sendMessage({ type: 'sudo-password-response', requestId: pendingSudoRequest.requestId, password });
      clearSudoRequest();
    },
    [clearSudoRequest, pendingSudoRequest, sendMessage],
  );

  const handleSudoPasswordCancel = useCallback(() => {
    if (!pendingSudoRequest) {
      return;
    }
    sendMessage({ type: 'sudo-password-response', requestId: pendingSudoRequest.requestId, cancel: true });
    clearSudoRequest();
  }, [clearSudoRequest, pendingSudoRequest, sendMessage]);

  const [escPendingAbort, setEscPendingAbort] = useState(false);
  const escPendingAbortRef = useRef(false);
  const escPendingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isLoading || !canAbortSession) {
      if (escPendingTimeoutRef.current) {
        clearTimeout(escPendingTimeoutRef.current);
        escPendingTimeoutRef.current = null;
      }
      escPendingAbortRef.current = false;
      setEscPendingAbort(false);
      return;
    }

    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) {
        return;
      }
      // Escape that cancels a rename, closes a menu/dialog or belongs to the
      // terminal must neither arm nor fire the abort.
      if (isEscapeOwnedElsewhere(event, textareaRef.current)) {
        return;
      }

      event.preventDefault();

      if (escPendingAbortRef.current) {
        if (escPendingTimeoutRef.current) {
          clearTimeout(escPendingTimeoutRef.current);
          escPendingTimeoutRef.current = null;
        }
        escPendingAbortRef.current = false;
        setEscPendingAbort(false);
        handleAbortSession();
      } else {
        escPendingAbortRef.current = true;
        setEscPendingAbort(true);
        escPendingTimeoutRef.current = setTimeout(() => {
          escPendingAbortRef.current = false;
          setEscPendingAbort(false);
          escPendingTimeoutRef.current = null;
        }, 2000);
      }
    };

    document.addEventListener('keydown', handleGlobalEscape, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleGlobalEscape, { capture: true });
    };
  }, [canAbortSession, handleAbortSession, isLoading, textareaRef]);

  useEffect(() => {
    return () => {
      resetStreamingState();
    };
  }, [resetStreamingState]);

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision,
  }), [pendingPermissionRequests, handlePermissionDecision]);

  const userMessages = useMemo(
    () => chatMessages.filter((m) => m.type === 'user'),
    [chatMessages],
  );

  const lastUserMessage = useMemo(() => {
    const last = userMessages[userMessages.length - 1];
    if (!last) {
      return null;
    }
    // Messages between parent and derived sessions pin their text, not our technical header.
    const content = String(last.content || '');
    return parseDerivedSessionPrompt(content)?.task
      ?? parseDerivedReportMessage(content)?.body
      ?? parseParentSessionMessage(content)?.body
      ?? content;
  }, [userMessages]);

  // Persist user prompts across page refreshes (F5) via sessionStorage keyed by
  // session id. On session change the cache resets; within a session prompts
  // accumulate even if the message list is paginated.
  const [cachedPrompts, setCachedPrompts] = useState<{ id: string; text: string; timestamp: string | number }[]>([]);

  useEffect(() => {
    const sid = currentSessionId || selectedSession?.id;
    if (!sid) { setCachedPrompts([]); return; }
    try {
      const raw = sessionStorage.getItem(`prompts-${sid}`);
      setCachedPrompts(raw ? JSON.parse(raw) : []);
    } catch { setCachedPrompts([]); }
  }, [currentSessionId, selectedSession?.id]);

  useEffect(() => {
    const sid = currentSessionId || selectedSession?.id;
    if (!sid || userMessages.length === 0) return;
    const fresh = userMessages.map((m, idx) => ({
      id: String(m.timestamp || idx),
      text: String(m.content || ''),
      timestamp: (m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp) ?? Date.now(),
    }));
    setCachedPrompts(prev => {
      const ids = new Set(prev.map(p => p.id));
      const merged = [...prev, ...fresh.filter(p => !ids.has(p.id))];
      try { sessionStorage.setItem(`prompts-${sid}`, JSON.stringify(merged)); } catch { /* quota */ }
      return merged;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userMessages]);

  const userPrompts = useMemo(() => {
    const fromMessages = userMessages.map((m, idx) => ({
      id: String(m.timestamp || idx),
      text: String(m.content || ''),
      timestamp: (m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp) ?? Date.now(),
    }));
    const ids = new Set(fromMessages.map(p => p.id));
    const olderCached = cachedPrompts.filter(p => !ids.has(p.id));
    return [...olderCached, ...fromMessages].sort((a, b) => {
      const ta = typeof a.timestamp === 'string' ? new Date(a.timestamp).getTime() : Number(a.timestamp);
      const tb = typeof b.timestamp === 'string' ? new Date(b.timestamp).getTime() : Number(b.timestamp);
      return ta - tb;
    });
  }, [userMessages, cachedPrompts]);

  const handleJumpToPrompt = useCallback((id: string) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-message-timestamp="${CSS.escape(id)}"]`);
    if (target) {
      // Detach first so live output does not pull the view back down mid-jump.
      setIsUserScrolledUp(true);
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.classList.add('ring-2', 'ring-primary/40', 'rounded-xl');
      setTimeout(() => {
        target.classList.remove('ring-2', 'ring-primary/40', 'rounded-xl');
      }, 1500);
    }
  }, [scrollContainerRef, setIsUserScrolledUp]);

  const { state: dictationState, errorMessage: dictationError, toggleRecording } = useWhisperDictation({
    onTranscription: (text) => {
      setInput((prev) => prev ? `${prev} ${text}` : text);
    },
  });

  const dictationShortcutLabel = formatShortcut(loadWhisperSettings().shortcut);

  useEffect(() => {
    const handleDictationShortcut = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      const { shortcut } = loadWhisperSettings();
      if (matchesShortcut(event, shortcut)) {
        event.preventDefault();
        toggleRecording();
      }
    };
    document.addEventListener('keydown', handleDictationShortcut, { capture: true });
    return () => document.removeEventListener('keydown', handleDictationShortcut, { capture: true });
  }, [toggleRecording]);

  const [isForking, setIsForking] = useState(false);

  // Paste-the-exchange fallback for providers without real forks.
  const openNewSessionWithExchange = useCallback((agentMessage: ChatMessage) => {
    if (!selectedProject) return;
    const agentContent = String(agentMessage.content || '').trim();

    // Find the nearest user message before this agent response
    const agentIdx = chatMessages.indexOf(agentMessage);
    let userContent = '';
    for (let i = agentIdx - 1; i >= 0; i--) {
      if (chatMessages[i].type === 'user') {
        userContent = String(chatMessages[i].content || '').trim();
        break;
      }
    }

    const forkContent = userContent
      ? `<context>\nUser: ${userContent}\n\nAssistant: ${agentContent}\n</context>\n\n`
      : `<context>\nAssistant: ${agentContent}\n</context>\n\n`;

    onNewSession?.(selectedProject);
    setInput(forkContent);
    setTimeout(() => textareaRef.current?.focus(), 100);
  }, [selectedProject, onNewSession, setInput, textareaRef, chatMessages]);

  // Claude sessions fork for real: the server copies the transcript up to this
  // reply into a derived session (shown under its parent in the sidebar) and
  // we open it with an empty composer.
  const handleForkFromMessage = useCallback(async (agentMessage: ChatMessage) => {
    if (!selectedProject || isForking) return;
    const parentSessionId = currentSessionId || selectedSession?.id || null;
    const sessionProvider = (selectedSession?.__provider || provider) as LLMProvider;
    if (!parentSessionId || sessionProvider !== 'claude') {
      openNewSessionWithExchange(agentMessage);
      return;
    }

    setIsForking(true);
    try {
      const messageId = typeof agentMessage.messageId === 'string' ? agentMessage.messageId : undefined;
      const response = await api.forkSession(parentSessionId, { upToMessageId: messageId });
      const payload = await response.json().catch(() => null);
      const newSessionId: string | undefined = payload?.data?.sessionId;
      if (!response.ok || !newSessionId) {
        const reason = payload?.error?.message || payload?.error || response.statusText;
        window.alert(t('fork.failed', { reason: String(reason || '') }));
        return;
      }
      setInput('');
      onNavigateToSession?.(newSessionId);
    } catch (error) {
      window.alert(t('fork.failed', { reason: error instanceof Error ? error.message : String(error) }));
    } finally {
      setIsForking(false);
    }
  }, [selectedProject, isForking, currentSessionId, selectedSession?.id, selectedSession?.__provider, provider, openNewSessionWithExchange, setInput, onNavigateToSession, t]);

  // Opens a derived session from its report row in this chat.
  const handleOpenSession = useCallback((sessionId: string) => {
    onNavigateToSession?.(sessionId);
  }, [onNavigateToSession]);

  const handleRemoveImage = useCallback((index: number) => {
    setAttachedImages((previous) => previous.filter((_, currentIndex) => currentIndex !== index));
  }, [setAttachedImages]);

  const handleModelChange = useCallback((model: string) => {
    const sid = currentSessionId || selectedSession?.id || null;
    // Persist both the global last-used default (so new sessions inherit it) and
    // a per-session key so each session keeps its own model choice.
    const persist = (key: string) => {
      localStorage.setItem(`${key}-model`, model);
      if (sid) localStorage.setItem(`${key}-model-${sid}`, model);
    };
    if (provider === 'cursor') { setCursorModel(model); persist('cursor'); }
    else if (provider === 'codex') { setCodexModel(model); persist('codex'); }
    else if (provider === 'opencode') { setOpenCodeModel(model); persist('opencode'); }
    else if (provider === 'azure') { setAzureModel(model); persist('azure'); }
    else { setClaudeModel(model); persist('claude'); }
  }, [provider, currentSessionId, selectedSession?.id, setCursorModel, setCodexModel, setOpenCodeModel, setAzureModel, setClaudeModel]);

  const handleTogglePromptNav = useCallback(() => setShowPromptNav((v) => !v), []);

  const handlePromptNavClose = useCallback(() => setShowPromptNav(false), []);

  const handleSetProvider = useCallback((nextProvider: Provider) => setProvider(nextProvider), [setProvider]);

  const EMPTY_COMMANDS = useMemo(() => [], []);
  const composerFrequentCommands = commandQuery ? EMPTY_COMMANDS : frequentCommands;

  const composerCurrentModel = provider === 'cursor' ? cursorModel
    : provider === 'codex' ? codexModel
    : provider === 'opencode' ? opencodeModel
    : provider === 'azure' ? azureModel
    : claudeModel;

  const composerPlaceholder = useMemo(() => canSteer
    ? t('input.steer.placeholder', { defaultValue: 'Tell Claude something now — it reads it at its next step' })
    : t('input.placeholder', {
    provider:
      provider === 'cursor' ? t('messageTypes.cursor')
      : provider === 'codex' ? t('messageTypes.codex')
      : provider === 'opencode' ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
      : t('messageTypes.claude'),
  }), [t, provider, canSteer]);

  if (!selectedProject) {
    const selectedProviderLabel =
      provider === 'cursor'
        ? t('messageTypes.cursor')
        : provider === 'codex'
          ? t('messageTypes.codex')
          : provider === 'opencode'
            ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
            : t('messageTypes.claude');

    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <div className="flex h-full flex-col">
        {chatMessages.length > 0 && (
          <div className="px-2 pt-2 sm:px-4">
            <PinnedUserMessage lastUserMessage={lastUserMessage} />
          </div>
        )}
        <ChatMessagesPane
          scrollContainerRef={scrollContainerRef}
          onWheel={handleWheel}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          isLoadingSessionMessages={isLoadingSessionMessages}
          chatMessages={chatMessages}
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={handleSetProvider}
          textareaRef={textareaRef}
          claudeModel={claudeModel}
          setClaudeModel={setClaudeModel}
          cursorModel={cursorModel}
          setCursorModel={setCursorModel}
          codexModel={codexModel}
          setCodexModel={setCodexModel}
          opencodeModel={opencodeModel}
          setOpenCodeModel={setOpenCodeModel}
          azureModel={azureModel}
          setAzureModel={setAzureModel}
          providerModelCatalog={providerModelCatalog}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
          isLoadingMoreMessages={isLoadingMoreMessages}
          hasMoreMessages={hasMoreMessages}
          totalMessages={totalMessages}
          sessionMessagesCount={chatMessages.length}
          visibleMessageCount={visibleMessageCount}
          visibleMessages={visibleMessages}
          loadEarlierMessages={loadEarlierMessages}
          loadAllMessages={loadAllMessages}
          allMessagesLoaded={allMessagesLoaded}
          isLoadingAllMessages={isLoadingAllMessages}
          loadAllJustFinished={loadAllJustFinished}
          showLoadAllOverlay={showLoadAllOverlay}
          createDiff={createDiff}
          onFileOpen={onFileOpen}
          onShowSettings={onShowSettings}
          onGrantToolPermission={handleGrantToolPermission}
          autoExpandTools={autoExpandTools}
          collapseToolsByDefault={collapseToolsByDefault}
          showRawParameters={showRawParameters}
          showThinking={showThinking}
          showCompactSummaries={showCompactSummaries}
          showImageThumbnails={showImageThumbnails}
          collapseErrorResults={collapseErrorResults}
          selectedProject={selectedProject}
          onForkFromMessage={handleForkFromMessage}
          onOpenSession={handleOpenSession}
          hasActivityIndicator={isLoading || Boolean(claudeStatus) || pendingPermissionRequests.length > 0}
        />

        <ChatComposer
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          claudeStatus={claudeStatus}
          messages={chatMessages}
          isLoading={isLoading}
          onAbortSession={handleAbortSession}
          escPendingAbort={escPendingAbort}
          provider={provider}
          permissionMode={permissionMode}
          onModeSwitch={cyclePermissionMode}
          effortLevel={effortLevel}
          setEffortLevel={setEffortLevel}
          tokenBudget={tokenBudget}
          slashCommandsCount={slashCommandsCount}
          onToggleCommandMenu={handleToggleCommandMenu}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          isUserScrolledUp={isUserScrolledUp}
          hasMessages={chatMessages.length > 0}
          onScrollToBottom={scrollToBottomAndReset}
          onSubmit={handleSubmit}
          isDragActive={isDragActive}
          attachedImages={attachedImages}
          onRemoveImage={handleRemoveImage}
          pastedBlocks={pastedBlocks}
          onRemovePastedBlock={removePastedBlock}
          uploadingImages={uploadingImages}
          imageErrors={imageErrors}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={composerFrequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openImagePicker={openImagePicker}
          onImageFiles={addImageFiles}
          onOtherFiles={addOtherFiles}
          isAttachingFiles={isAttachingFiles}
          attachedFiles={attachedFiles}
          onRemoveFile={removeAttachedFile}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          onInputFocusChange={handleInputFocusChange}
          placeholder={composerPlaceholder}
          isTextareaExpanded={isTextareaExpanded}
          sendByCtrlEnter={sendByCtrlEnter}
          onOpenSettings={onShowSettings}
          currentModel={composerCurrentModel}
          onModelChange={handleModelChange}
          modelCatalogOptions={providerModelCatalog[provider as keyof typeof providerModelCatalog]?.OPTIONS}
          queuedDraft={queuedDraft}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          queuedPrompt={queuedPrompt}
          onClearQueuedPrompt={clearQueuedPrompt}
          btwNotice={btwNotice}
          canSteer={canSteer}
          pendingSteers={pendingSteers}
          onQueueSubmit={handleQueueSubmit}
          onTogglePromptNav={handleTogglePromptNav}
          dictationState={dictationState}
          dictationError={dictationError}
          onToggleDictation={toggleRecording}
          dictationShortcutLabel={dictationShortcutLabel}
        />
      </div>

      <PromptNavPanel
        isOpen={showPromptNav}
        onClose={handlePromptNavClose}
        prompts={userPrompts}
        onJumpTo={handleJumpToPrompt}
      />

      <QuickSettingsPanel />
      <NotebookPanel projectId={selectedProject?.projectId ?? null} />

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelCacheCatalog={providerModelCacheCatalog}
        providerModelsRefreshing={providerModelsRefreshing}
        onHardRefreshProviderModels={hardRefreshProviderModels}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
      />

      {pendingSudoRequest && (
        <SudoPasswordModal
          request={pendingSudoRequest}
          onSubmit={handleSudoPasswordSubmit}
          onCancel={handleSudoPasswordCancel}
        />
      )}
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
