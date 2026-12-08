import { createContext, useContext } from 'react';

/**
 * Id of the conversation whose terminal tabs the panel shows; null before the
 * first message. Chat code blocks read it to decide whether "▶" can work.
 */
export const TerminalSessionContext = createContext<string | null>(null);

export const useTerminalSessionId = (): string | null => useContext(TerminalSessionContext);
