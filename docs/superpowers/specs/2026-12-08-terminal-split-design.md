# Terminal obok czatu (split) z zakładkami — projekt

Data: 2026-12-08. Status: do akceptacji Piotra (po rundzie pytań 2026-12-08).

## Po co

Agent podaje w czacie polecenie, Piotr wykonuje je w terminalu otwartym **obok** czatu
(bez przełączania kart), a wynik wraca do agenta na jeden z dwóch sposobów:

1. Piotr zaznacza fragment wyjścia (np. błąd) i jednym przyciskiem wkłada go do pola
   wiadomości jako zwinięty blok — tak jak dziś długi wklejony tekst.
2. Piotr pisze „sprawdź terminal”, a agent sam czyta ekran terminala narzędziem.

## Cele

- Panel terminala po prawej stronie czatu, z przeciąganą krawędzią (jak panel edytora).
- W panelu zakładki; „+” otwiera kolejne połączenie (zwykły bash w katalogu projektu).
- Zakładki przeżywają odświeżenie strony i zamknięcie przeglądarki (tmux).
- Przycisk „Do czatu” przy zaznaczeniu w terminalu → blok w polu wiadomości.
- Narzędzie agenta „czytaj terminal” zwracające ostatnie linie zakładek tej rozmowy.
- Przy blokach kodu w czacie (bash/sh/shell/console i bez języka): „▶ do terminala”
  (wpisuje polecenie do aktywnej zakładki **bez Entera**) i „kopiuj”.

## Poza zakresem

- Obecna karta „Shell” (Claude CLI tej rozmowy) zostaje bez zmian.
- Zakładki SSH do innych maszyn jako osobny typ — Piotr może wpisać `ssh …` w zwykłej zakładce.
- Podział poziomy (terminal pod czatem) — może później.

## Czego nie wolno (anty-cele)

- „▶ do terminala” nigdy nie wykonuje polecenia samo — Enter zawsze naciska człowiek.
- Agent nie pisze do terminala ani nie wysyła klawiszy; narzędzie tylko czyta.
- Nie psuć obecnego terminala Claude CLI, jego tmux i sprzątania bezczynnych sesji.

## Ograniczenia

- Fork `claudecodeui` na `.19`; nie budować w katalogu produkcyjnym (worktree), testy
  na drugiej instancji (port 3101), restart produkcji tylko Piotr.
- Telefon: na podział nie ma miejsca — tam panel zajmuje cały ekran, przełącznik czat/terminal.

## Rozważane warianty

- **A (wybrany przez Piotra):** nowy panel obok czatu, zakładki = zwykły bash w tmux
  przypisany do rozmowy, przycisk „Do czatu”, narzędzie agenta czytające tmux
  (`capture-pane`), przyciski „▶ do terminala” i „kopiuj” przy blokach kodu.
- **B:** przenieść obecną kartę Shell obok czatu — odrzucone, bo ona uruchamia Claude CLI,
  a nie zwykłą powłokę.
- **C:** zakładki bez tmux — odrzucone: znikają po odświeżeniu, a serwer musiałby sam
  buforować wyjście, żeby agent mógł je przeczytać.

## Jak (ustalenia)

**Panel (frontend).** Nowy komponent obok `EditorSidebar` w
`src/components/main-content/view/MainContent.tsx`, z tą samą mechaniką szerokości
i przeciągania. Otwiera go przycisk w nagłówku (`MainContentHeader`). Widoczny przy karcie
czatu. Stan otwarcia i szerokość pamiętane w `localStorage` (wygoda, nie stan krytyczny).
Jeśli otwarty jest też edytor plików — decyzja budującego (np. terminal i edytor nie naraz,
nowszy zastępuje starszy).

**Zakładki.** Każda zakładka to osobne połączenie websocket do usługi shell
(`server/modules/websocket/services/shell-websocket.service.ts`) w **nowym trybie**
„zakładka terminala rozmowy”: klient wysyła id rozmowy i numer zakładki, serwer uruchamia
login bash (`bash -l`) w katalogu projektu wewnątrz tmux. Uwaga (sprawdzone w kodzie):
dzisiejszy tryb zwykłej powłoki tmuxa nie używa (`useTmux = !isPlainShell && …`, linia 488)
i bez `initialCommand` uruchamia pusty `bash -c ''`, więc trzeba go rozszerzyć, a nie
tylko wywołać. Nazwa sesji tmux bez skrótu sha1 (inaczej niż `tmuxSessionName`), czytelna
i z przedrostkiem `ccui-`, np. `ccui-term-<sessionId>-<n>`, żeby (a) dało się wylistować
zakładki rozmowy po przedrostku, (b) obejmowało je istniejące sprzątanie bezczynnych
sesji (12 h). To nazwa wewnętrzna — na pasku zakładek widać tylko krótkie etykiety
„1”, „2”, „3”… (Piotr: długie nazwy byłyby nieczytelne przy wielu zakładkach). Lista zakładek rozmowy pochodzi z serwera, więc po odświeżeniu i na innym
urządzeniu widać te same zakładki. Zamknięcie zakładki (×) zabija jej sesję tmux.
Archiwizacja rozmowy zakładek nie zamyka — sprząta je dopiero bezczynność (decyzja agenta).
Środowisko powłoki: czysty login (HOME, USER, PATH, LANG, TERM), nie pełne `process.env`
serwera, bo treść terminala może trafić do modelu przez „czytaj terminal” (decyzja agenta).
Terminal wewnątrz zakładki używa istniejącego komponentu `Shell`
(`src/components/shell/view/Shell.tsx`), z jego obsługą klawiatury i telefonu.

**Zaznaczanie tekstu a tmux.** Wspólna konfiguracja tmux ma `mouse on` (kółko przewija
historię tmux, przeciąganie trafia do tmux). Zostawiamy to bez zmian także w zakładkach:
wyłączenie myszy psułoby przewijanie (xterm w ekranie alternatywnym zamienia kółko na
strzałki, czyli historię poleceń basha), a opcji ekranu alternatywnego nie da się ustawić
dla jednej sesji tmux. Główną drogą zaznaczania jest więc nakładka „Zaznacz” (niżej) —
na komputerze i na telefonie; na komputerze dodatkowo Shift+przeciągnięcie zaznacza
widoczny ekran w xterm i „Do czatu” bierze to zaznaczenie (decyzja agenta, zmieniona
po przeczytaniu kodu).

**Zaznaczanie na telefonie (gestami).** xterm rysuje tekst na płótnie, więc systemowe
zaznaczanie (przytrzymanie palca, uchwyty) na nim nie działa — sprawdzone: w
`src/components/shell/` nie ma dziś żadnej obsługi zaznaczania dotykiem. Rozwiązanie:
przycisk „Zaznacz” (na telefonie także długie przytrzymanie na terminalu) otwiera nakładkę
ze zwykłym tekstem terminala (ostatnie ~500 linii z historii tmux, `capture-pane -J`,
przewinięte na dół), w której działają
systemowe gesty zaznaczania telefonu. W nakładce przyciski „Do czatu” i „Kopiuj”. Na
komputerze nakładka też działa, obok zwykłego zaznaczania myszą.

**Przed pierwszą wiadomością** (rozmowa nie ma jeszcze id) panel jest niedostępny —
decyzja agenta, do zmiany.

**„Do czatu”.** Zaznaczenie w xterm → przycisk nad terminalem → dodaje blok do pola
wiadomości przez istniejący mechanizm `src/components/chat/utils/pastedText.ts`
(zawsze jako blok, nawet krótki). Potrzebny kanał z panelu terminala do kompozytora czatu
(zdarzenie lub funkcja przekazana przez `MainContent`).

**„Czytaj terminal” (agent).** Nowe narzędzie `read_terminal` w serwerze narzędzi
`server/modules/providers/list/claude/claude-derived-sessions-mcp.ts`. Bez argumentów
zwraca ostatnie ~200 linii każdej zakładki bieżącej rozmowy (z numerem/nazwą zakładki
i katalogiem); opcjonalnie `tab` i `lines` (limit np. 2000). Źródło: `tmux -L ccui
capture-pane -p -J -S -<lines>`. Gdy zakładek brak — czytelny komunikat. Opis narzędzia
mówi, żeby go użyć, gdy użytkownik pisze „sprawdź terminal”. Narzędzie dostaje i czat,
i Claude CLI w karcie Shell (ścieżka HTTP, `derived-sessions-http.service.ts`); zmieni to
odcisk konfiguracji, więc działające terminale CLI jednorazowo pokażą „nieaktualny”
(akceptowalne). Sesja pochodna nie czyta zakładek rozmowy nadrzędnej (decyzja agenta).

**Bloki kodu w czacie.** W `src/components/chat/view/subcomponents/Markdown.tsx` przycisk
„kopiuj” już istnieje (linie 66–104); dochodzi „▶ do terminala”. Ten drugi otwiera
panel, jeśli zamknięty, tworzy zakładkę, jeśli nie ma żadnej, i wpisuje tekst do aktywnej
zakładki bez znaku nowej linii (żeby
nic się nie wykonało). Przycisk „▶” tylko dla języków powłoki i bloków bez języka,
i **tylko dla poleceń z jednej linii** (decyzja Piotra) — wieloliniowe mają sam „kopiuj”.
Dzięki temu nic nie wykona się samo, niezależnie od programu działającego w zakładce.

## Zostawione budującemu

- Wygląd przycisków i pasek zakładek (zgodny z obecnym stylem interfejsu).
- Dokładny podział kodu na pliki, testy jednostkowe dla nazw tmux, narzędzia i wklejania.
