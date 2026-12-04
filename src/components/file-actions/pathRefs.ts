// Recognises file paths written as inline code in chat messages, e.g.
// `.19:/home/claude/dane/raport.pdf`, `/home/claude/x.log:12`, `~/notes.md`,
// `.170:/home/piotrszmidt/druk3d/model.stl`.
//
// Only text that is a path as a whole counts: commands such as
// `sed -i 's|a|b|' file` or `rtk gain` must stay plain text.

export type PathRef = {
  /** Text exactly as written in the message (what "copy path" copies). */
  text: string;
  /** Host prefix as written (`.19`, `piotrszmidt@.170`), or null when absent. */
  host: string | null;
  /** True when the path lives on the machine this server runs on. */
  isLocal: boolean;
  /** Path without host prefix and line suffix (may still start with `~`). */
  path: string;
  /** Written with a trailing slash, so it names a folder. */
  looksLikeDirectory: boolean;
};

// Hosts that mean "this machine". The server runs on .19; extra aliases can be
// added here if the app is ever deployed elsewhere.
const LOCAL_HOSTS = new Set(['.19', '192.168.1.19', 'localhost', '127.0.0.1']);

const HOST_PATTERN = String.raw`(?:[A-Za-z0-9_.-]+@)?(?:\.\d{1,3}|\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z][A-Za-z0-9-]*)`;
// Path characters: anything except whitespace, quotes and shell punctuation.
const PATH_PATTERN = String.raw`(?:~|/)(?:/?[^\s'"\`;|&<>$*?(){}\[\]\\/])*/?`;
const PATH_REF_REGEX = new RegExp(`^(?:(${HOST_PATTERN}):)?(${PATH_PATTERN})$`);

const stripLineSuffix = (value: string): string => value.replace(/:\d+(?::\d+)?$/, '');

export function parsePathRef(input: string): PathRef | null {
  const text = input.trim();
  if (!text || text.length > 1024 || /[\r\n]/.test(text)) {
    return null;
  }
  const match = PATH_REF_REGEX.exec(stripLineSuffix(text));
  if (!match) {
    return null;
  }
  const host = match[1] ?? null;
  const path = match[2];

  // Bare `/`, `~` or `//foo` (URL-ish) are not useful file references.
  if (path === '/' || path === '~' || path.startsWith('//')) {
    return null;
  }
  // `~` must be followed by `/` (`~user/...` is not supported).
  if (path.startsWith('~') && !path.startsWith('~/')) {
    return null;
  }
  // A single segment like `/tmp` or `/x` is too likely to be noise (e.g. a
  // slash command `/model`); require at least two segments or an extension.
  const segments = path.replace(/^~\//, '').split('/').filter(Boolean);
  if (segments.length < 2 && !/\.[A-Za-z0-9]+$/.test(path)) {
    return null;
  }

  const hostName = host ? host.replace(/^[^@]*@/, '') : null;
  return {
    text,
    host,
    isLocal: hostName === null || LOCAL_HOSTS.has(hostName),
    path: path.length > 1 ? path.replace(/\/+$/, '') : path,
    looksLikeDirectory: path.endsWith('/'),
  };
}

export const parentDirectory = (filePath: string): string => {
  const trimmed = filePath.replace(/\/+$/, '');
  const index = trimmed.lastIndexOf('/');
  return index <= 0 ? '/' : trimmed.slice(0, index);
};

export const baseName = (filePath: string): string => {
  const trimmed = filePath.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
};

export const isInsideDirectory = (filePath: string, directory?: string | null): boolean => {
  if (!directory) {
    return false;
  }
  const root = directory.replace(/\/+$/, '');
  return filePath === root || filePath.startsWith(`${root}/`);
};
