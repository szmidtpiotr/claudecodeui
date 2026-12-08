import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';

import { authenticatedFetch } from '../../../../utils/api';

/*
 * One composer widget for the conversation's context and the subscription's
 * plan limits. The pill shows how full the context window is; the popup
 * breaks the context down and lists the claude.ai limits with reset times.
 */

type PlanLimit = {
  label: string;
  pct: number;
  resetsAt?: string | null;
};

type UsageData = {
  available?: boolean;
  plan?: string | null;
  limits?: PlanLimit[];
  error?: string | null;
  fetchedAt?: string;
};

type ContextUsagePillProps = {
  budget: Record<string, unknown> | null;
  fallbackTotal: number;
  provider: string;
  onOpenSettings?: (tab?: string) => void;
};

const REFRESH_MS = 5 * 60 * 1000;
const POPUP_WIDTH = 300;

function readNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function formatTokens(value: number): string {
  if (value <= 0) return '0';
  if (value >= 999_500) return `${(value / 1_000_000).toFixed(value >= 9_950_000 || value % 1_000_000 === 0 ? 0 : 1)}M`;
  if (value >= 9_950) return `${Math.round(value / 1_000)}K`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

function formatResetIn(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return 'now';
  const minutes = Math.round(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function level(pct: number): 'ok' | 'warn' | 'high' {
  if (pct >= 80) return 'high';
  if (pct >= 60) return 'warn';
  return 'ok';
}

const TEXT_COLOR = {
  ok: 'text-foreground',
  warn: 'text-amber-600 dark:text-amber-400',
  high: 'text-red-600 dark:text-red-400',
} as const;

const FILL_COLOR = {
  ok: 'bg-primary',
  warn: 'bg-amber-500 dark:bg-amber-400',
  high: 'bg-red-500 dark:bg-red-400',
} as const;

function Bar({ pct, className = '' }: { pct: number; className?: string }) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-muted ${className}`}>
      <div
        className={`h-full rounded-full transition-all ${FILL_COLOR[level(pct)]}`}
        // A sliver stays visible for a non-empty context so the bar never looks broken.
        style={{ width: `${pct > 0 ? Math.max(1.5, Math.min(100, pct)) : 0}%` }}
      />
    </div>
  );
}

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs" title={hint}>
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums text-foreground">{value}</span>
    </div>
  );
}

export default function ContextUsagePill({ budget, fallbackTotal, provider, onOpenSettings }: ContextUsagePillProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [popupStyle, setPopupStyle] = useState<CSSProperties | null>(null);
  const [usage, setUsage] = useState<UsageData | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);

  const isClaude = provider === 'claude';
  const used = readNumber(budget?.used);
  const total = readNumber(budget?.total) || fallbackTotal;
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  const ctxLevel = level(pct);
  const cacheRead = readNumber(budget?.cacheReadTokens);
  const cacheCreation = readNumber(budget?.cacheCreationTokens);
  const input = readNumber(budget?.inputTokens);
  const output = readNumber(budget?.outputTokens);
  const hasBreakdown = cacheRead + cacheCreation > 0;
  const windowAssumed = isClaude && budget != null && budget.windowReported === false;

  const fetchUsage = useCallback(async (force = false) => {
    if (!isClaude) return;
    setLoadingUsage(true);
    try {
      const res = await authenticatedFetch(force ? '/api/usage/claude?refresh=1' : '/api/usage/claude');
      const body = await res.json() as { success: boolean; data: UsageData | null };
      if (body.success) setUsage(body.data);
    } catch {
      setUsage({ available: true, limits: [], error: 'Could not reach the server.' });
    } finally {
      setLoadingUsage(false);
    }
  }, [isClaude]);

  useEffect(() => {
    if (!isClaude) return;
    void fetchUsage();
    const id = setInterval(() => void fetchUsage(), REFRESH_MS);
    return () => clearInterval(id);
  }, [isClaude, fetchUsage]);

  // Opening the popup refreshes the limits (the server caches for 2 minutes).
  useEffect(() => {
    if (isOpen) void fetchUsage();
  }, [isOpen, fetchUsage]);

  const updatePopupPosition = useCallback(() => {
    const trigger = triggerRef.current;
    const popup = popupRef.current;
    if (!trigger || !popup) return;
    const rect = trigger.getBoundingClientRect();
    const pad = 12;
    const width = Math.min(POPUP_WIDTH, window.innerWidth - pad * 2);
    const height = popup.offsetHeight || 320;
    const openAbove = rect.top - pad >= height;
    const left = Math.max(pad, Math.min(rect.right - width, window.innerWidth - width - pad));
    const top = openAbove ? rect.top - height - 8 : Math.min(rect.bottom + 8, window.innerHeight - height - pad);
    setPopupStyle({ position: 'fixed', top: Math.max(pad, top), left, width, zIndex: 80 });
  }, []);

  useEffect(() => {
    if (!isOpen) { setPopupStyle(null); return; }
    const id = requestAnimationFrame(updatePopupPosition);
    window.addEventListener('resize', updatePopupPosition);
    window.addEventListener('scroll', updatePopupPosition, true);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', updatePopupPosition);
      window.removeEventListener('scroll', updatePopupPosition, true);
    };
  }, [isOpen, updatePopupPosition, usage]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointer = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (containerRef.current?.contains(t) || popupRef.current?.contains(t)) return;
      setIsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsOpen(false); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [isOpen]);

  const limits = usage?.limits ?? [];
  const worstLimit = limits.reduce<PlanLimit | null>((worst, l) => (!worst || l.pct > worst.pct ? l : worst), null);
  const limitWarning = worstLimit && level(worstLimit.pct) !== 'ok' ? worstLimit : null;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
        title={`Context: ${used.toLocaleString()} of ${total.toLocaleString()} tokens`}
        className="flex h-9 items-center gap-2 rounded-lg border border-border/70 bg-background/70 px-2.5 text-xs shadow-sm transition-colors hover:border-primary/30"
      >
        <span className="hidden w-10 sm:block"><Bar pct={pct} /></span>
        <span className={`font-medium tabular-nums ${TEXT_COLOR[ctxLevel]}`}>
          {formatTokens(used)}
          <span className="hidden text-muted-foreground sm:inline"> / {formatTokens(total)}</span>
        </span>
        <span className={`tabular-nums sm:hidden ${TEXT_COLOR[ctxLevel]}`}>{Math.round(pct)}%</span>
        {limitWarning && (
          <span
            className={`h-1.5 w-1.5 rounded-full ${FILL_COLOR[level(limitWarning.pct)]}`}
            title={`${limitWarning.label} limit at ${limitWarning.pct}%`}
          />
        )}
      </button>

      {isOpen && createPortal(
        <div
          ref={popupRef}
          role="dialog"
          aria-label="Context and usage"
          style={popupStyle || { position: 'fixed', top: 0, left: 0, width: POPUP_WIDTH, visibility: 'hidden' }}
          className="flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
            <h3 className="text-sm font-semibold">Context &amp; usage</h3>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <section className="space-y-2.5 px-3.5 py-3">
            <div className="flex items-baseline justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Conversation context</p>
              <span className={`text-xs font-semibold tabular-nums ${TEXT_COLOR[ctxLevel]}`}>{pct.toFixed(1)}%</span>
            </div>
            <Bar pct={pct} className="h-2" />
            <p className="text-xs tabular-nums text-muted-foreground">
              <span className="font-medium text-foreground">{used.toLocaleString()}</span> of {total.toLocaleString()} tokens
              {' · '}{formatTokens(Math.max(0, total - used))} free
            </p>
            {budget == null && (
              <p className="text-[11px] text-muted-foreground">No reading yet — it appears after the first reply.</p>
            )}
            {hasBreakdown && (
              <div className="space-y-1 rounded-lg bg-muted/40 px-2.5 py-2">
                <Row label="Read from cache" value={cacheRead.toLocaleString()} hint="Earlier conversation the model re-read from the prompt cache" />
                <Row label="Written to cache" value={cacheCreation.toLocaleString()} hint="New context stored in the prompt cache on the last call" />
                <Row label="New input" value={input.toLocaleString()} />
                <Row label="Last reply" value={output.toLocaleString()} />
              </div>
            )}
            {windowAssumed && (
              <p className="text-[11px] text-muted-foreground">Window size assumed; the exact one arrives when this turn ends.</p>
            )}
          </section>

          {isClaude && (
            <section className="space-y-2.5 border-t border-border/60 px-3.5 py-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Plan limits{usage?.plan ? ` · ${usage.plan}` : ''}
                </p>
                <button
                  type="button"
                  onClick={() => void fetchUsage(true)}
                  disabled={loadingUsage}
                  className="rounded p-0.5 text-muted-foreground/60 hover:text-foreground disabled:opacity-40"
                  title="Refresh limits"
                  aria-label="Refresh limits"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingUsage ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {usage == null ? (
                <p className="text-xs text-muted-foreground">Loading…</p>
              ) : (
                <>
                  {limits.map((limit) => {
                    const resetIn = formatResetIn(limit.resetsAt);
                    return (
                      <div key={limit.label} className="space-y-1">
                        <div className="flex items-baseline justify-between text-xs">
                          <span className="text-muted-foreground">{limit.label}</span>
                          <span className={`font-medium tabular-nums ${TEXT_COLOR[level(limit.pct)]}`}>{limit.pct}%</span>
                        </div>
                        <Bar pct={limit.pct} />
                        {resetIn && <p className="text-right text-[10px] text-muted-foreground">resets in {resetIn}</p>}
                      </div>
                    );
                  })}
                  {limits.length === 0 && !usage.error && (
                    <p className="text-xs text-muted-foreground">No active limits reported.</p>
                  )}
                  {usage.error && <p className="text-xs text-muted-foreground">{usage.error}</p>}
                </>
              )}
            </section>
          )}

          <div className="space-y-1 border-t border-border/60 bg-muted/30 px-3.5 py-2">
            {onOpenSettings && (
              <button
                type="button"
                onClick={() => { setIsOpen(false); onOpenSettings('stats'); }}
                className="flex w-full items-center justify-between text-xs font-medium text-primary hover:underline"
              >
                Token history &amp; daily stats
                <span aria-hidden>→</span>
              </button>
            )}
            <p className="text-[10px] text-muted-foreground">
              Per-category breakdown: <code className="rounded bg-muted px-1">/context</code> in the chat
            </p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
