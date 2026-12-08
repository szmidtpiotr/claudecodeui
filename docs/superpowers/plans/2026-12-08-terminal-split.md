# Terminal obok czatu z zakładkami — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Panel terminala obok czatu z zakładkami (bash w tmux, przypisane do rozmowy), przenoszeniem zaznaczenia do czatu jako blok, narzędziem agenta `read_terminal` i przyciskiem „▶ do terminala” przy jednoliniowych poleceniach w czacie.

**Architecture:** Serwer dostaje moduł zakładek terminala (nazwy tmux `ccui-term-<sessionId>-<n>`, lista, odczyt `capture-pane`, wpisanie bez Entera, zamknięcie), nowy tryb inicjalizacji websocketu shell oraz trasy REST `/api/terminal-tabs`. Narzędzie `read_terminal` dochodzi do serwera narzędzi derived-sessions (czat i CLI). Frontend: nowy katalog `src/components/terminal-panel/` z panelem obok czatu (wzór: `EditorSidebar`), który w każdej zakładce osadza istniejący `Shell`; komunikacja z kompozytorem czatu i blokami kodu przez zdarzenia `window`.

**Tech Stack:** React + TypeScript + xterm.js (frontend), Node + TypeScript + Express + node-pty + tmux (serwer), testy `node:test` uruchamiane przez `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-08-terminal-split-design.md`

## Global Constraints

- Praca w worktree `.claude/worktrees/` na gałęzi `feat/terminal-split` (od `integrate/upstream-1.37.9`). Nigdy nie budować w `/home/claude/projects/claudecodeui` (produkcja serwuje z jego `dist/`), nie restartować produkcji.
- Instalacja zależności w worktree: `NODE_ENV=development npm install --include=dev`.
- Testy: frontend `npx tsx --test <plik>`, serwer `npx tsx --tsconfig server/tsconfig.json --test <plik>`. Na koniec `npm run typecheck` i `npm run lint` bez nowych błędów.
- Gniazdo tmux: istniejące `-L ccui` (`TMUX_SOCKET` w `shell-tmux.service.ts`); nazwy zakładek muszą zaczynać się od `ccui-`, żeby objęło je sprzątanie bezczynnych (12 h).
- Id rozmowy przyjmowane tylko, gdy pasuje do `/^[a-zA-Z0-9_.\-:]+$/`; numer zakładki to liczba całkowita 1–99.
- „▶ do terminala” nigdy nie wysyła Entera i nie przyjmuje tekstu z nową linią (odmowa na serwerze i ukrycie przycisku w czacie).
- `read_terminal` tylko czyta; agent nie pisze do zakładek.
- Powłoka zakładki: login bash w katalogu projektu z czystym środowiskiem: `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH`, `LANG`, `TERM=tmux-256color`, `COLORTERM=truecolor` — nie pełne `process.env` serwera.
- Etykiety zakładek w interfejsie: „1”, „2”, „3”…
- Teksty interfejsu przez i18n (`src/i18n/locales/en/*.json`; pozostałe języki dziedziczą angielski).
- Obecna karta Shell (Claude CLI) bez zmian w zachowaniu.

## Review Focus

- Nowa rozmowa bez id (przed pierwszą wiadomością): przycisk panelu i „▶” niedostępne, bez błędów w konsoli — test w Task 7 (`isRunnableCommand` + warunek `sessionId`), ręcznie w Task 8.
- Dwie karty przeglądarki / telefon i komputer na tej samej zakładce: obie podpinają się do tej samej sesji tmux (`new-session -A`), lista zakładek jest wspólna — test nazwy w Task 1, ręcznie w Task 8.
- Zamknięcie panelu lub przełączenie rozmowy nie zabija zakładek; zabija tylko „×” — test w Task 5 (hook nie woła DELETE przy odmontowaniu).
- Tekst z kodami kolorów: nakładka i `read_terminal` dostają czysty tekst (capture bez `-e`) — test w Task 1.
- Złośliwe/obce wartości w trasach (`sessionId` z `/`, `tab=0`, `tab=abc`, `lines=999999`): 400 albo przycięcie do limitu — testy w Task 1 (`parseTabParams`).

---

### Task 1: Moduł zakładek terminala (serwer, czyste funkcje + tmux)

**Files:**
- Create: `server/modules/websocket/services/shell-terminal-tabs.service.ts`
- Test: `server/modules/websocket/tests/shell-terminal-tabs.service.test.ts`

**Interfaces:**
- Produces:
  - `TERMINAL_TAB_PREFIX = 'ccui-term-'`
  - `terminalTabName(sessionId: string, tab: number): string` → `ccui-term-<sessionId>-<tab>`; rzuca przy złym id/numerze.
  - `parseTabParams(sessionId: unknown, tab?: unknown, lines?: unknown): { sessionId: string; tab: number | null; lines: number } | null` — `lines` domyślnie 200, przycięte do 1–2000; `null` przy złych danych.
  - `parseTerminalTabListing(listing: string, sessionId: string): Array<{ tab: number; cwd: string }>` — wejście z `list-sessions -F '#{session_name}\t#{pane_current_path}'`, posortowane po `tab`.
  - `terminalTabShellCommand(env: NodeJS.ProcessEnv): string` — `env -i HOME=… USER=… LOGNAME=… SHELL=… PATH=… LANG=… TERM=tmux-256color COLORTERM=truecolor bash -l`, wartości cytowane pojedynczym apostrofem.
  - `listTerminalTabs(sessionId: string): Array<{ tab: number; cwd: string }>`
  - `captureTerminalTab(sessionId: string, tab: number, lines: number): string | null` — `tmux -L ccui capture-pane -p -J -S -<lines> -t =<name>:` (bez `-e`), końcowe puste linie obcięte.
  - `insertIntoTerminalTab(sessionId: string, tab: number, text: string): boolean` — `send-keys -l`, bez Enter; `false` gdy tekst zawiera `\n`/`\r` albo sesji nie ma.
  - `killTerminalTab(sessionId: string, tab: number): boolean`
  - `nextFreeTab(tabs: number[]): number` — najmniejsza wolna liczba od 1.

- [ ] **Step 1: Write failing tests** (czyste funkcje; tmux niewołany):
  - `terminalTabName('abc-1', 2) === 'ccui-term-abc-1-2'`; rzuca dla `'a/b'`, `tab=0`, `tab=100`, `tab=1.5`.
  - `parseTabParams('s1','3','5000')` → `{sessionId:'s1',tab:3,lines:2000}`; `parseTabParams('s1',undefined,undefined)` → `{…,tab:null,lines:200}`; `parseTabParams('../x','1')` → `null`; `parseTabParams('s1','abc')` → `null`.
  - `parseTerminalTabListing("ccui-term-s1-2\t/a\nccui-term-s1-1\t/b\nccui-term-s10-1\t/c\nccui-abcdef\t/d\n", 's1')` → `[{tab:1,cwd:'/b'},{tab:2,cwd:'/a'}]` (nie łapie `s10`, nie łapie sesji Claude CLI).
  - `terminalTabShellCommand({HOME:'/h',USER:'u',PATH:"/b'x",LANG:'pl_PL.UTF-8', SECRET:'s'})` zawiera `PATH='/b'\''x'`, kończy się `bash -l`, nie zawiera `SECRET`.
  - `nextFreeTab([1,2,4]) === 3`, `nextFreeTab([]) === 1`.
- [ ] **Step 2:** `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/shell-terminal-tabs.service.test.ts` → FAIL (moduł nie istnieje).
- [ ] **Step 3:** Zaimplementuj moduł. Wywołania tmux przez `execFileSync('tmux', ['-L', TMUX_SOCKET, …], { timeout: 2000 })` jak w `shell-tmux.service.ts`; wyeksportuj tam `TMUX_SOCKET`, jeśli nie jest eksportowany.
- [ ] **Step 4:** Ten sam test → PASS; dodatkowo `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/shell-tmux.service.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(terminal): tmux helpers for per-conversation terminal tabs (#<issue>)`.

### Task 2: Tryb „zakładka terminala” w websocket shell

**Files:**
- Modify: `server/modules/websocket/services/shell-websocket.service.ts` (gałąź `init`, ok. linie 461–640)
- Test: `server/modules/websocket/tests/shell-terminal-tabs.service.test.ts` (dopisz)

**Interfaces:**
- Consumes: `terminalTabName`, `terminalTabShellCommand`, `parseTabParams` (Task 1); `buildTmuxClientArgs` (istniejący).
- Produces: wiadomość `init` z polem `terminalTab: { sessionId: string; tab: number }` (plus zwykłe `projectPath`, `cols`, `rows`). Serwer uruchamia `tmux … new-session -A -s ccui-term-<id>-<n> -c <projectPath> <terminalTabShellCommand>`; bez `watchConversation`, bez narzędzi derived, bez sprawdzania „outdated”. Zły `terminalTab` → `{type:'error', message:'Invalid terminal tab'}`. Gdy tmux niedostępny → `{type:'error', message:'Terminal tabs need tmux'}`.
- Produces: `buildTmuxClientArgs` dostaje opcjonalne `cleanEnv?: boolean`; przy `true` nie dokłada `process.env` (tylko `options.env`).

- [ ] **Step 1: Failing test:** `buildTmuxClientArgs({name:'ccui-term-s-1',cwd:'/p',command:'bash -l',env:{A:'1'},cleanEnv:true})` nie zawiera żadnego `-e PATH=…`, zawiera `-e A=1`.
- [ ] **Step 2:** Uruchom → FAIL.
- [ ] **Step 3:** Dodaj `cleanEnv` w `shell-tmux.service.ts` i gałąź `terminalTab` w `init` (przed obecną logiką `isPlainShell`, z wczesnym wyjściem po `pty.spawn` i podpięciu tych samych obsług `input`/`resize`/`onData`, co istniejąca ścieżka tmux — wydziel wspólną część do funkcji zamiast kopiować). `ptySessionKey` unikalny per połączenie (jak dziś dla tmux).
- [ ] **Step 4:** Test → PASS; ręcznie na instancji testowej (Task 8) potwierdzi się start basha.
- [ ] **Step 5:** Commit `feat(terminal): websocket init mode for conversation terminal tabs (#<issue>)`.

### Task 3: Trasy REST `/api/terminal-tabs`

**Files:**
- Create: `server/routes/terminal-tabs.js` (albo `.ts` zgodnie z sąsiednimi trasami w `server/routes/`)
- Modify: `server/index.js` (rejestracja obok innych `app.use('/api/…', authenticateToken, parseAuthenticatedBody, …)`)

**Interfaces:**
- Consumes: Task 1.
- Produces (wszystkie za `authenticateToken`):
  - `GET /api/terminal-tabs/:sessionId` → `{ tabs: Array<{tab:number,cwd:string}>, nextTab: number }`
  - `GET /api/terminal-tabs/:sessionId/:tab/text?lines=500` → `{ text: string }` (404 gdy brak sesji)
  - `POST /api/terminal-tabs/:sessionId/:tab/insert` body `{ text: string }` → `{ ok: true }`; 400 przy nowej linii lub tekście > 4000 znaków; 404 gdy brak sesji.
  - `DELETE /api/terminal-tabs/:sessionId/:tab` → `{ ok: boolean }`
  - Złe parametry → 400 (przez `parseTabParams`).

- [ ] **Step 1:** Zaimplementuj trasy (logika walidacji już przetestowana w Task 1).
- [ ] **Step 2:** `npm run typecheck` → bez nowych błędów.
- [ ] **Step 3:** Commit `feat(terminal): REST routes to list, read, type into and close terminal tabs (#<issue>)`.

### Task 4: Narzędzie agenta `read_terminal`

**Files:**
- Modify: `server/modules/providers/list/claude/claude-derived-sessions-mcp.ts` (lista narzędzi ok. 356–433, `DERIVED_SESSIONS_ALLOWED_TOOLS`, `DerivedSessionsContext`, `createDerivedSessionHandlers`)
- Test: `server/modules/providers/tests/claude-derived-sessions-mcp.test.ts`

**Interfaces:**
- Consumes: `listTerminalTabs`, `captureTerminalTab` (Task 1).
- Produces: narzędzie `read_terminal`, argumenty `{ tab?: number (1–99), lines?: number (1–2000, domyślnie 200) }`, adnotacja `readOnlyHint: true`, dodane do `DERIVED_SESSIONS_ALLOWED_TOOLS`. Opis (EN): czyta ekran i ostatnie linie zakładek terminala, które użytkownik otworzył obok tej rozmowy; użyj, gdy użytkownik prosi „sprawdź terminal” / „check the terminal”; tylko odczyt.
- Produces: `DerivedSessionsContext.terminalReader?: { list(sessionId: string): Array<{tab:number,cwd:string}>; capture(sessionId: string, tab: number, lines: number): string | null }` — domyślnie funkcje z Task 1 (wstrzykiwalne w testach).
- Wynik: dla każdej zakładki nagłówek `=== Terminal <n> (cwd: <cwd>) ===` i tekst; brak zakładek → `The user has no terminal tabs open in this conversation.`; brak id rozmowy → `The current session has no id yet.` (isError); nieistniejąca `tab` → błąd z listą dostępnych numerów.

- [ ] **Step 1: Failing tests:** z `terminalReader` zwracającym dwie zakładki: bez argumentów wynik zawiera oba nagłówki w kolejności 1, 2 i ich teksty; z `{tab:2}` tylko druga; z pustą listą — komunikat o braku zakładek; `read_terminal` jest w `derivedSessionsAllowedTools(false)`.
- [ ] **Step 2:** Uruchom `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-derived-sessions-mcp.test.ts` → FAIL.
- [ ] **Step 3:** Zaimplementuj handler `readTerminal(args)` i narzędzie.
- [ ] **Step 4:** Test → PASS; `server/modules/providers/tests/derived-sessions-http.test.ts` → PASS (ścieżka CLI dostaje narzędzie automatycznie przez `buildDerivedSessionsTools`).
- [ ] **Step 5:** Commit `feat(derived): read_terminal tool reads the conversation's terminal tabs (#<issue>)`.

### Task 5: Panel terminala z zakładkami (frontend)

**Files:**
- Create: `src/components/terminal-panel/api/terminalTabsApi.ts`, `src/components/terminal-panel/hooks/useTerminalPanel.ts`, `src/components/terminal-panel/view/TerminalPanel.tsx`, `src/components/terminal-panel/utils/terminalPanelState.ts`
- Test: `src/components/terminal-panel/utils/terminalPanelState.test.ts`
- Modify: `src/components/shell/view/Shell.tsx` (nowy prop), `src/components/shell/hooks/useShellConnection.ts` (wiadomość `init` z `terminalTab`), `src/components/main-content/view/MainContent.tsx` (panel obok kolumny czatu, przed `EditorSidebar`), `src/components/main-content/view/subcomponents/MainContentHeader.tsx` lub `MainContentTabSwitcher.tsx` (przycisk przełączający panel, widoczny przy karcie czatu), `src/i18n/locales/en/chat.json`

**Interfaces:**
- Consumes: trasy z Task 3, tryb `init` z Task 2 (`terminalTab: {sessionId, tab}`).
- Produces:
  - `Shell` prop `terminalTab?: { sessionId: string; tab: number } | null` — gdy ustawiony, `init` wysyła `terminalTab` zamiast pól sesji/providera; nagłówek i nakładki „resume session” jak dla zwykłej powłoki.
  - `terminalTabsApi`: `listTabs(sessionId)`, `readTabText(sessionId, tab, lines)`, `insertIntoTab(sessionId, tab, text)`, `closeTab(sessionId, tab)` (przez istniejący klient `authenticatedFetch`/`api` z `src/utils/api`).
  - `terminalPanelState.ts`: `readPanelPrefs(): { open: boolean; width: number }`, `writePanelPrefs(p)` (klucz `localStorage` `terminal-panel-prefs`, try/catch, szerokość 320–1400, domyślnie 560); `mergeTabs(serverTabs: number[], localTabs: number[]): number[]`.
  - `useTerminalPanel(sessionId: string | null)` → `{ isOpen, open(), close(), toggle(), width, startResize, tabs, activeTab, setActiveTab, addTab(): Promise<number>, closeTab(tab) }`. Lista zakładek z `GET` przy otwarciu i przy zmianie `sessionId`; `addTab` bierze `nextTab` lokalnie (`nextFreeTab`) i od razu montuje `Shell` (tmux tworzy sesję przy `init`). Odmontowanie/zamknięcie panelu nie woła `closeTab`.
  - Zdarzenie `window` `ccui:terminal-panel-open` (bez danych) — otwiera panel.
- Zachowanie: każda zakładka to osobny zamontowany `Shell` (ukryte nieaktywne, `isActive` tylko dla aktywnej), etykiety „1”, „2”…, „+” i „×”. Na telefonie (`isMobile`) panel zajmuje cały obszar treści zamiast czatu, z przyciskiem powrotu do czatu. Brak `sessionId` → przycisk w nagłówku nieaktywny z podpowiedzią „Send a message first”.

- [ ] **Step 1: Failing tests:** `readPanelPrefs()` przy pustym/zepsutym `localStorage` → `{open:false,width:560}`; szerokość 50 → 320; `mergeTabs([2,1],[3]) → [1,2,3]`, bez duplikatów.
- [ ] **Step 2:** `npx tsx --test src/components/terminal-panel/utils/terminalPanelState.test.ts` → FAIL.
- [ ] **Step 3:** Zaimplementuj pliki i podłącz w `MainContent`; przeciąganie krawędzi wzorem `useEditorSidebar` (`src/components/code-editor/hooks/useEditorSidebar.ts`). Gdy otwarty jest też edytor plików, oba panele stoją obok siebie, a czat zachowuje `min-w-[200px]`.
- [ ] **Step 4:** Test → PASS; `npm run typecheck` → bez nowych błędów.
- [ ] **Step 5:** Commit `feat(terminal): terminal panel beside the chat with tabs (#<issue>)`.

### Task 6: Nakładka „Zaznacz” i „Do czatu”

**Files:**
- Create: `src/components/terminal-panel/view/TerminalTextOverlay.tsx`, `src/utils/chatBridge.ts`
- Modify: `src/components/chat/utils/pastedText.ts`, `src/components/chat/hooks/useChatComposerState.ts`, `src/components/terminal-panel/view/TerminalPanel.tsx`, `src/components/shell/view/Shell.tsx` (dostęp do zaznaczenia xterm), `src/i18n/locales/en/chat.json`
- Test: `src/components/chat/utils/pastedText.test.ts`

**Interfaces:**
- Produces:
  - `chatBridge.ts`: `CHAT_ADD_BLOCK_EVENT = 'ccui:chat-add-block'`, `sendTextToChat(text: string): void` (CustomEvent `{ text }`), `TERMINAL_INSERT_EVENT = 'ccui:terminal-insert'`, `sendCommandToTerminal(command: string): void`.
  - `pastedText.ts`: `appendBlock(input: string, blocks: PastedTextBlock[], text: string): { input: string; blocks: PastedTextBlock[] }` — dokłada blok zawsze (bez progu długości), marker na końcu wejścia, poprzedzony spacją, gdy wejście niepuste i nie kończy się białym znakiem.
  - Kompozytor nasłuchuje `CHAT_ADD_BLOCK_EVENT` i używa `appendBlock`, potem ustawia focus na polu wiadomości.
  - `Shell` prop `onSelectionChange?: (text: string) => void` (z `terminal.onSelectionChange`).
- Zachowanie: na pasku panelu przyciski „Zaznacz” i „Do czatu”. „Do czatu” aktywny, gdy w xterm jest zaznaczenie (Shift+przeciągnięcie) — wysyła je. „Zaznacz” (i długie przytrzymanie ≥ 500 ms na terminalu na urządzeniu dotykowym) otwiera `TerminalTextOverlay`: `GET …/text?lines=500`, tekst w `<pre>` z `user-select: text`, przewinięty na dół, przyciski „Do czatu” (zaznaczenie z `window.getSelection()`, a gdy puste — cały tekst), „Kopiuj”, „Zamknij”. Po „Do czatu” nakładka się zamyka, a na telefonie panel przełącza się na czat.

- [ ] **Step 1: Failing tests:** `appendBlock('', [], 'err')` → `input === '[Pasted text #1 +1 lines]'`; `appendBlock('see', [{id:1,text:'a'}], 'x\ny')` → `input === 'see [Pasted text #2 +2 lines]'`, `blocks.length === 2`; `expandPastedText` na wyniku daje `'see x\ny'`.
- [ ] **Step 2:** `npx tsx --test src/components/chat/utils/pastedText.test.ts` → FAIL.
- [ ] **Step 3:** Zaimplementuj.
- [ ] **Step 4:** Test → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(terminal): select terminal text and send it to the chat as a block (#<issue>)`.

### Task 7: „▶ do terminala” przy blokach kodu

**Files:**
- Create: `src/components/chat/utils/runnableCommand.ts`
- Test: `src/components/chat/utils/runnableCommand.test.ts`
- Modify: `src/components/chat/view/subcomponents/Markdown.tsx` (blok kodu, przycisk „kopiuj” ok. linii 66–104), `src/components/terminal-panel/hooks/useTerminalPanel.ts`, `src/i18n/locales/en/chat.json`

**Interfaces:**
- Consumes: `sendCommandToTerminal` (Task 6), `insertIntoTab`, `addTab` (Task 5).
- Produces: `isRunnableCommand(language: string | undefined, raw: string): boolean` — `true` tylko gdy `language` ∈ {`''`/brak, `bash`, `sh`, `shell`, `console`, `zsh`} i `raw.trim()` jest niepusty i nie zawiera `\n`/`\r`. Dla `console` z przedrostkiem `$ ` przedrostek usuwa `commandFromBlock(language, raw): string`.
- Zachowanie: przycisk „▶” obok „kopiuj”, tylko gdy `isRunnableCommand` i rozmowa ma id. Klik → `sendCommandToTerminal(cmd)`; `useTerminalPanel` nasłuchuje: otwiera panel, gdy brak zakładek — tworzy „1”, potem `insertIntoTab` aktywnej (ponawia co 300 ms do 5 s, dopóki serwer nie zwróci innego statusu niż 404), na koniec fokus na terminalu. Błąd → krótki komunikat w panelu.

- [ ] **Step 1: Failing tests:** `isRunnableCommand('bash','ls -la') === true`; `isRunnableCommand(undefined,'git status') === true`; `isRunnableCommand('python','print(1)') === false`; `isRunnableCommand('bash','a\nb') === false`; `isRunnableCommand('bash','   ') === false`; `commandFromBlock('console','$ npm test') === 'npm test'`.
- [ ] **Step 2:** `npx tsx --test src/components/chat/utils/runnableCommand.test.ts` → FAIL.
- [ ] **Step 3:** Zaimplementuj.
- [ ] **Step 4:** Test → PASS; `npm run typecheck`; `npm run lint` bez nowych błędów.
- [ ] **Step 5:** Commit `feat(chat): run-in-terminal button for one-line shell commands (#<issue>)`.

### Task 8: Sprawdzenie na drugiej instancji

**Files:** brak zmian w kodzie (chyba że wyjdą błędy — wtedy poprawka w zadaniu, którego dotyczy).

- [ ] **Step 1:** Zbuduj w worktree (`npm run build`) i uruchom drugą instancję według `.19:/home/claude/vault/infra/host-19-claudevm.md`, sekcja „claudecodeui — zasady pracy przy kodzie” (port 3101, podstawiony `HOME`).
- [ ] **Step 2:** Przeglądarką (chrome-devtools) na `http://localhost:3101`: otwórz rozmowę → panel → zakładka 1 → `echo hello` → zakładka 2 → odśwież stronę → obie zakładki wracają z treścią.
- [ ] **Step 3:** „Zaznacz” → zaznacz `hello` → „Do czatu” → w polu wiadomości blok `[Pasted text #1 +1 lines]`.
- [ ] **Step 4:** W czacie odpowiedź agenta z blokiem ```` ```bash\nls\n``` ```` → „▶” wpisuje `ls` bez wykonania; blok dwulinijkowy nie ma „▶”.
- [ ] **Step 5:** Napisz w czacie „sprawdź terminal” → agent woła `read_terminal` i cytuje `hello`.
- [ ] **Step 6:** Emulacja telefonu (390×844): panel na cały ekran, przełącznik czat/terminal, nakładka „Zaznacz” przewinięta na dół.
- [ ] **Step 7:** `tmux -L <gniazdo instancji testowej> ls` pokazuje `ccui-term-<id>-1`, `-2`; „×” usuwa sesję. Posprzątaj instancję testową według przepisu.
- [ ] **Step 8:** Push gałęzi `feat/terminal-split`, komentarz w zgłoszeniu z SHA. Wdrożenie na produkcję (`claudecodeui-rebuild`, restart) — tylko Piotr.
