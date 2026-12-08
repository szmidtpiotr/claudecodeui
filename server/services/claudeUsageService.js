import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

/*
 * Plan limits of the claude.ai subscription the Claude CLI is logged in with.
 *
 * Reads the CLI's own OAuth login (~/.claude/.credentials.json) and asks the
 * same endpoint the CLI's /usage screen uses. This replaced a Chromium scraper
 * that needed a pasted claude.ai session cookie and a virtual display.
 *
 * The token is re-read on every fetch and never refreshed here: the refresh
 * token rotates, so refreshing it from the server would log the CLI out. An
 * expired token is reported; the CLI renews it the next time it runs.
 *
 * The endpoint is undocumented, so every field is read defensively.
 */

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CACHE_TTL_MS = 2 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

let cache = null; // { data, fetchedAt }

function credentialsPath() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(configDir, '.credentials.json');
}

async function readOAuthLogin() {
  try {
    const raw = await fs.readFile(credentialsPath(), 'utf8');
    const oauth = JSON.parse(raw)?.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) {
      return null;
    }
    return {
      accessToken: oauth.accessToken,
      expiresAt: Number(oauth.expiresAt) || null,
      plan: typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType : null,
      tier: typeof oauth.rateLimitTier === 'string' ? oauth.rateLimitTier : null,
    };
  } catch {
    return null;
  }
}

function readLimit(value, label) {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const pct = Number(value.utilization);
  if (!Number.isFinite(pct)) {
    return null;
  }
  return {
    label,
    pct: Math.max(0, Math.round(pct)),
    resetsAt: typeof value.resets_at === 'string' ? value.resets_at : null,
  };
}

function readPlanLabel(plan, tier) {
  if (!plan) {
    return null;
  }
  const multiplier = typeof tier === 'string' ? tier.match(/(\d+)x/)?.[1] : null;
  const name = plan.charAt(0).toUpperCase() + plan.slice(1);
  return multiplier ? `${name} ${multiplier}×` : name;
}

async function fetchUsage() {
  const login = await readOAuthLogin();
  if (!login) {
    return { available: false, error: 'Claude CLI is not logged in with a claude.ai account.' };
  }
  const plan = readPlanLabel(login.plan, login.tier);
  if (login.expiresAt && login.expiresAt < Date.now()) {
    return { available: true, plan, limits: [], error: 'Login token expired; the Claude CLI renews it on its next run.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${login.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = response.status === 401 || response.status === 403
        ? 'Login token rejected; the Claude CLI renews it on its next run.'
        : `Usage request failed (HTTP ${response.status}).`;
      return { available: true, plan, limits: [], error };
    }
    const body = await response.json();
    const limits = [
      readLimit(body?.five_hour, '5-hour'),
      readLimit(body?.seven_day, 'Weekly'),
      readLimit(body?.seven_day_opus, 'Weekly · Opus'),
      readLimit(body?.seven_day_sonnet, 'Weekly · Sonnet'),
    ].filter(Boolean);
    return { available: true, plan, limits, error: null };
  } catch (error) {
    const message = error?.name === 'AbortError' ? 'Usage request timed out.' : `Usage request failed: ${error?.message || error}`;
    return { available: true, plan, limits: [], error: message };
  } finally {
    clearTimeout(timer);
  }
}

export async function getClaudeUsage(forceRefresh = false) {
  if (!forceRefresh && cache && (Date.now() - cache.fetchedAt) < CACHE_TTL_MS) {
    return { ...cache.data, cached: true, fetchedAt: new Date(cache.fetchedAt).toISOString() };
  }
  const data = await fetchUsage();
  const fetchedAt = Date.now();
  // A failed read is kept briefly too, so an open popup does not hammer the API.
  cache = { data, fetchedAt };
  return { ...data, cached: false, fetchedAt: new Date(fetchedAt).toISOString() };
}
