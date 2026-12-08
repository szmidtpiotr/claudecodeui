import React, { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTranslation } from 'react-i18next';
import { normalizeInlineCodeFences } from '../../utils/chatFormatting';
import { buildFileUrl, transformImagePathsToMarkdown } from '../../utils/imageUrls';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import { usePaletteOps } from '../../../../contexts/PaletteOpsContext';
import PathLink from '../../../file-actions/PathLink';
import { parsePathRef } from '../../../file-actions/pathRefs';
import { useTerminalSessionId } from '../../../terminal-panel/TerminalSessionContext';
import { sendCommandToTerminal } from '../../../../utils/chatBridge';
import { canRunInTerminal as canRunBlockInTerminal, commandFromBlock } from '../../utils/runnableCommand';

type MarkdownProps = {
  children: React.ReactNode;
  className?: string;
  projectId?: string | number;
};

type CodeBlockProps = {
  node?: any;
  inline?: boolean;
  className?: string;
  children?: React.ReactNode;
};

const CodeBlock = ({ node, inline, className, children, ...props }: CodeBlockProps) => {
  const { t } = useTranslation('chat');
  const [copied, setCopied] = useState(false);
  const terminalSessionId = useTerminalSessionId();
  const raw = Array.isArray(children) ? children.join('') : String(children ?? '');
  const looksMultiline = /[\r\n]/.test(raw);
  const inlineDetected = inline || (node && node.type === 'inlineCode');
  const shouldInline = inlineDetected || !looksMultiline;

  if (shouldInline) {
    const inlineClassName = `whitespace-pre-wrap break-words rounded-md border border-gray-200 bg-gray-100 px-1.5 py-0.5 font-mono text-[0.9em] text-gray-900 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-100 ${className || ''
      }`;
    // Inline code that is a whole file path gets a menu (open, folder, copy, download).
    const pathRef = parsePathRef(raw);
    if (pathRef) {
      return (
        <PathLink pathRef={pathRef} className={inlineClassName}>
          {children}
        </PathLink>
      );
    }
    return (
      <code className={inlineClassName} {...props}>
        {children}
      </code>
    );
  }

  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : 'text';
  // "▶" types a one-line shell command into the terminal panel (no Enter);
  // a conversation without an id has no terminal tabs yet.
  const canRunInTerminal = canRunBlockInTerminal(terminalSessionId, match?.[1], raw);

  return (
    <div className="group relative my-2">
      {language && language !== 'text' && (
        <div className="absolute left-3 top-2 z-10 text-xs font-medium uppercase text-gray-400">{language}</div>
      )}

      <div className="absolute right-2 top-2 z-10 flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 active:opacity-100 group-hover:opacity-100">
        {canRunInTerminal && (
          <button
            type="button"
            onClick={() => sendCommandToTerminal(commandFromBlock(match?.[1], raw))}
            className="rounded-md border border-gray-600 bg-gray-700/80 px-2 py-1 text-xs text-white hover:bg-gray-700"
            title={t('codeBlock.runInTerminal', { defaultValue: 'Type into the terminal (without Enter)' })}
            aria-label={t('codeBlock.runInTerminal', { defaultValue: 'Type into the terminal (without Enter)' })}
          >
            <span className="flex items-center gap-1">
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
              {t('codeBlock.toTerminal', { defaultValue: 'Terminal' })}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() =>
            copyTextToClipboard(raw).then((success) => {
              if (success) {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }
            })
          }
          className="rounded-md border border-gray-600 bg-gray-700/80 px-2 py-1 text-xs text-white hover:bg-gray-700"
          title={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
          aria-label={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
        >
          {copied ? (
            <span className="flex items-center gap-1">
              <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                  clipRule="evenodd"
                />
              </svg>
              {t('codeBlock.copied')}
            </span>
          ) : (
            <span className="flex items-center gap-1">
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path>
              </svg>
              {t('codeBlock.copy')}
            </span>
          )}
        </button>
      </div>

      <SyntaxHighlighter
        language={language}
        style={oneDark}
        customStyle={{
          margin: 0,
          borderRadius: '0.5rem',
          fontSize: '0.875rem',
          padding: language && language !== 'text' ? '2rem 1rem 1rem 1rem' : '1rem',
        }}
        codeTagProps={{
          style: {
            fontFamily:
              'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          },
        }}
      >
        {raw}
      </SyntaxHighlighter>
    </div>
  );
};

const ImageWithLightbox = ({ src, alt }: { src?: string; alt?: string }) => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <img
        src={src}
        alt={alt || ''}
        className="my-2 max-h-48 max-w-full cursor-zoom-in rounded-lg border border-gray-200 object-contain dark:border-gray-700"
        onClick={() => setOpen(true)}
        loading="lazy"
      />
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setOpen(false)}
        >
          <div className="relative max-h-full max-w-full" onClick={e => e.stopPropagation()}>
            <button
              className="absolute -right-3 -top-3 flex h-7 w-7 items-center justify-center rounded-full bg-gray-800 text-white hover:bg-gray-700"
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              ✕
            </button>
            <img
              src={src}
              alt={alt || ''}
              className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
};

// Links to the wider web (or in-page anchors) keep normal browser navigation;
// everything else is treated as a workspace file reference.
const isExternalHref = (href?: string): boolean =>
  !!href && (/^(https?:|mailto:|tel:|data:)/i.test(href) || href.startsWith('#'));

// Strip a trailing `:line` / `:line:col` suffix (e.g. `src/foo.ts:130`).
const stripLineSuffix = (value: string): string => value.replace(/:\d+(?::\d+)?$/, '');

// Markdown hrefs are URLs (the parser percent-encodes non-ASCII characters),
// while the editor needs a filesystem path. Decode once at this boundary;
// repeated decoding would rename literal `%20` files.
const decodeFileHref = (value: string): string => {
  // Match one UTF-8 character at a time so a literal percent or an invalid
  // byte sequence cannot prevent valid escapes elsewhere from decoding.
  return value.replace(
    /%(?:[0-7][\da-f]|[cd][\da-f]%[89ab][\da-f]|e[\da-f](?:%[89ab][\da-f]){2}|f[0-4](?:%[89ab][\da-f]){3})/gi,
    (encodedCharacter) => {
      try {
        return decodeURIComponent(encodedCharacter);
      } catch {
        // Preserve invalid UTF-8 (including overlong or surrogate encodings).
        return encodedCharacter;
      }
    },
  );
};

// A usable file path contains a separator or a filename with an extension.
const looksLikeFilePath = (value?: string): value is string => {
  if (!value) {
    return false;
  }
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || cleaned === '#') {
    return false;
  }
  return /[\\/]/.test(cleaned) || /\.[a-z0-9]+$/i.test(cleaned);
};

// Extract plain text from link children so a reference rendered only as link
// text (e.g. `[src/foo.ts]()` with an empty href) can still be opened.
const childrenToText = (children: React.ReactNode): string => {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenToText).join('');
  }
  if (React.isValidElement(children)) {
    return childrenToText((children.props as { children?: React.ReactNode }).children);
  }
  return '';
};

// A markdown image source that is a filesystem path (not a URL, not an API
// route) is rewritten to the project file endpoint. The parser percent-encodes
// non-ASCII characters, so decode before handing the path to the server.
const resolveImageSrc = (src: string | undefined, projectId?: string | number): string | undefined => {
  if (!src || !projectId) return src;
  if (/^(https?:|data:|blob:)/i.test(src) || src.startsWith('/api/') || src.startsWith('//')) return src;
  if (!/^(\/|\.{1,2}\/|[\w-])/.test(src)) return src;
  return buildFileUrl(decodeFileHref(src), projectId);
};

const markdownComponents = {
  code: CodeBlock,
  blockquote: ({ children }: { children?: React.ReactNode }) => (
    <blockquote className="my-2 border-l-4 border-gray-300 pl-4 italic text-gray-600 dark:border-gray-600 dark:text-gray-400">
      {children}
    </blockquote>
  ),
  img: ImageWithLightbox,
  p: ({ children }: { children?: React.ReactNode }) => <div className="mb-2 last:mb-0">{children}</div>,
  table: ({ children }: { children?: React.ReactNode }) => (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse border border-gray-200 dark:border-gray-700">{children}</table>
    </div>
  ),
  thead: ({ children }: { children?: React.ReactNode }) => <thead className="bg-gray-50 dark:bg-gray-800">{children}</thead>,
  th: ({ children }: { children?: React.ReactNode }) => (
    <th className="border border-gray-200 px-3 py-2 text-left text-sm font-semibold dark:border-gray-700">{children}</th>
  ),
  td: ({ children }: { children?: React.ReactNode }) => (
    <td className="border border-gray-200 px-3 py-2 align-top text-sm dark:border-gray-700">{children}</td>
  ),
};

function MarkdownImpl({ children, className, projectId }: MarkdownProps) {
  const { openFileInEditor } = usePaletteOps();
  const raw = normalizeInlineCodeFences(String(children ?? ''));
  const content = useMemo(
    () => (projectId ? transformImagePathsToMarkdown(raw, projectId) : raw),
    [raw, projectId],
  );
  const remarkPlugins = useMemo(() => [remarkGfm, remarkMath], []);
  const rehypePlugins = useMemo(() => [rehypeKatex], []);

  const components = useMemo(
    () => ({
      ...markdownComponents,
      // Agents write `![alt](/home/.../render.png)`: a filesystem path, which the
      // browser would request from this site and get nothing. Serve such paths
      // through the project file endpoint, like bare image paths in the text.
      img: ({ src, alt }: { src?: string; alt?: string }) => (
        <ImageWithLightbox src={resolveImageSrc(src, projectId)} alt={alt} />
      ),
      a: ({ href, children: linkChildren }: { href?: string; children?: React.ReactNode }) => {
        // Prefer the href when it is a real path; otherwise fall back to the
        // link text, since models often emit `[src/foo.ts]()` with an empty href.
        const linkText = childrenToText(linkChildren);
        // Classify a decoded copy of the href, retaining the original.
        const fileRef = looksLikeFilePath(href && decodeFileHref(href))
          ? href
          : looksLikeFilePath(linkText) ? linkText : undefined;

        if (fileRef && !isExternalHref(href)) {
          return (
            <a
              href={href || fileRef}
              className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
              onClick={(event) => {
                event.preventDefault();
                // Strip line metadata before decoding so an encoded colon in a
                // filename is not mistaken for a line suffix. Link text is
                // already literal text and must not be URL-decoded.
                const path = stripLineSuffix(fileRef.trim());
                openFileInEditor(href === fileRef ? decodeFileHref(path) : path);
              }}
            >
              {linkChildren}
            </a>
          );
        }

        return (
          <a href={href} className="text-blue-600 hover:underline dark:text-blue-400" target="_blank" rel="noopener noreferrer">
            {linkChildren}
          </a>
        );
      },
    }),
    [openFileInEditor, projectId],
  );

  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components as any}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

// Memoized: ReactMarkdown re-parses (micromark tokenize -> AST -> JSX) on every
// render. Without this, a keystroke in the chat composer re-renders every message
// bubble and re-parses all their markdown (~200ms/keystroke on long sessions).
// Props are primitives/stable strings, so shallow compare skips the parse while typing.
export const Markdown = React.memo(MarkdownImpl);
