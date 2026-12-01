/**
 * Command Code 用量查询 Provider：按认证模式分发到 API Key 或网页登录会话。
 * API Key 走 HttpClient 的 /alpha/billing 接口；网页登录用持久化 session 的隐藏窗口
 * 页内 fetch 调用 /internal/billing 接口，让浏览器环境自然携带 Cookie 与反爬请求头。
 * 协议解析集中在 commandcode-protocol.ts，此处只负责请求、错误映射与结果组装。
 */
import type { BrowserWindow } from 'electron';
import { HttpClient } from '../main/http';
import {
  parseCommandCodeCreditsBody,
  parseCommandCodeSubscriptionsBody,
  planDisplayName,
  planMonthlyCredits,
  validateCommandCodeApiKey,
  type CommandCodeCredits,
  type CommandCodeSubscription,
} from './commandcode-protocol';
import type { Provider, ProviderConfig, QuotaItem, UsageResult } from '../shared/types';
import { createLoadedWindow, execInPage, waitForReload } from './page-fetch';
import { safeErrorMessage } from '../main/utils/security';

const STUDIO_URL = 'https://commandcode.ai/studio';
const API_ORIGIN = 'https://api.commandcode.ai';
const CREDITS_PATH = '/billing/credits';
const SUBSCRIPTIONS_PATH = '/billing/subscriptions';

/** 额度接口与页面加载需要宽松超时；订阅是增强信息，失败不影响主数据 */
const CREDITS_TIMEOUT_MS = 15000;
const PAGE_TIMEOUT_MS = 15000;
const SUBSCRIPTION_TIMEOUT_MS = 5000;

/** 额度短缓存与订阅长缓存均按凭证隔离，只缓存成功结果，降低 429 风险 */
const CREDITS_CACHE_TTL_MS = 60_000;
const SUBSCRIPTION_CACHE_TTL_MS = 30 * 60_000;
interface CacheEntry<T> { at: number; value: T }
const creditsCache = new Map<string, CacheEntry<CommandCodeCredits>>();
const subscriptionCache = new Map<string, CacheEntry<CommandCodeSubscription | null>>();

const TOKEN_EXPIRED = 'TOKEN_EXPIRED';

function getCachedValue<T>(cache: Map<string, CacheEntry<T>>, key: string, ttlMs: number): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > ttlMs) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fmt(value: number): string {
  return value.toFixed(2);
}

/** 用本地时区展示订阅周期日期；服务端时间非法时保留空串，由 UI 隐藏该项 */
function localDate(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function retryAfterNote(headers: Record<string, string>): string {
  const value = headers['retry-after'];
  if (!value || value.length > 128) return '';
  return ` (Retry-After: ${value})`;
}

function errorResult(error: string): UsageResult {
  return { used: 0, total: 0, expiresAt: '', error, details: { quotas: [] } };
}

/** 组装统一额度结果：滚动窗口在前，月度有可信总量才输出；托盘取最紧张窗口 */
function buildResult(
  credits: CommandCodeCredits,
  subscription: CommandCodeSubscription | null
): UsageResult {
  const quotas: QuotaItem[] = [];
  if (credits.fiveHour) {
    quotas.push({
      label: 'quota.commandcodeFiveHour',
      used: credits.fiveHour.used,
      total: credits.fiveHour.cap,
      usageRate: credits.fiveHour.used / credits.fiveHour.cap * 100,
      resetAt: credits.fiveHour.resetAt,
      limitType: 'commandcode-5h',
    });
  }
  if (credits.weekly) {
    quotas.push({
      label: 'quota.commandcodeWeekly',
      used: credits.weekly.used,
      total: credits.weekly.cap,
      usageRate: credits.weekly.used / credits.weekly.cap * 100,
      resetAt: credits.weekly.resetAt,
      limitType: 'commandcode-weekly',
    });
  }

  const monthlyTotal = credits.monthlyCreditsGranted && credits.monthlyCreditsGranted > 0
    ? credits.monthlyCreditsGranted
    : subscription
      ? planMonthlyCredits(subscription.planId)
      : undefined;
  if (monthlyTotal !== undefined && monthlyTotal > 0) {
    const monthlyUsed = Math.min(monthlyTotal, Math.max(0, monthlyTotal - credits.monthlyCredits));
    quotas.push({
      label: 'quota.commandcodeMonthly',
      labelParams: { usedCredits: fmt(monthlyUsed), totalCredits: fmt(monthlyTotal) },
      used: monthlyUsed,
      total: monthlyTotal,
      usageRate: monthlyUsed / monthlyTotal * 100,
      resetAt: subscription?.currentPeriodEnd ?? '',
      limitType: 'commandcode-monthly',
    });
  }

  const details: UsageResult['details'] = {
    quotas,
    balance: {
      total: fmt(credits.monthlyCredits + credits.purchasedCredits + credits.freeCredits),
      gift: fmt(credits.monthlyCredits),
      cash: fmt(credits.purchasedCredits + credits.freeCredits),
      frozen: '0.00',
      currency: 'USD',
    },
  };

  let level: string | undefined;
  if (subscription) {
    level = planDisplayName(subscription.planId);
    details.subscription = {
      plan: level,
      status: subscription.status,
      currentRenewTime: localDate(subscription.currentPeriodStart),
      nextRenewTime: localDate(subscription.currentPeriodEnd),
      autoRenew: subscription.cancelAtPeriodEnd !== true,
      actualPrice: 0,
      renewPrice: 0,
      billingCycle: '',
    };
  }

  return {
    used: Math.min(100, quotas.reduce((max, quota) => Math.max(max, quota.usageRate), 0)),
    total: 100,
    expiresAt: quotas.find(quota => quota.resetAt)?.resetAt ?? '',
    ...(level ? { level } : {}),
    details,
  };
}

function apiKeyHeaders(apiKey: string): Record<string, string> {
  return {
    'Authorization': `Bearer ${apiKey}`,
    'Accept': 'application/json',
  };
}

/** 拉取订阅作为增强信息；undefined 表示失败（不缓存），null 表示服务端确认无订阅 */
async function fetchSubscription(
  url: string,
  headers: Record<string, string>
): Promise<CommandCodeSubscription | null | undefined> {
  try {
    const response = await HttpClient.request(url, {
      method: 'GET',
      timeout: SUBSCRIPTION_TIMEOUT_MS,
      headers,
    });
    if (response.status < 200 || response.status >= 300) return undefined;
    return parseCommandCodeSubscriptionsBody(response.body);
  } catch {
    return undefined;
  }
}

/** ---------- API Key 模式 ---------- */

async function fetchViaApiKey(config: ProviderConfig): Promise<UsageResult> {
  const rawKey = config.apiKey?.trim();
  if (!rawKey) throw new Error('[CommandCode] API Key is required');

  let apiKey: string;
  try {
    apiKey = validateCommandCodeApiKey(rawKey);
  } catch (error) {
    throw new Error(`[CommandCode] Invalid API Key: ${errorText(error)}`);
  }

  const baseUrl = config._baseUrl as string;
  let credits = getCachedValue(creditsCache, apiKey, CREDITS_CACHE_TTL_MS);
  if (!credits) {
    let response;
    try {
      response = await HttpClient.request(`${baseUrl}/alpha${CREDITS_PATH}`, {
        method: 'GET',
        timeout: CREDITS_TIMEOUT_MS,
        headers: apiKeyHeaders(apiKey),
      });
    } catch (error) {
      throw new Error(`[CommandCode] ${errorText(error)}`);
    }
    const { status } = response;
    if (status === 401 || status === 403) {
      throw new Error(`[CommandCode] HTTP ${status}: authentication failed, please check the API Key`);
    }
    if (status === 429) {
      throw new Error(`[CommandCode] HTTP 429: rate limited${retryAfterNote(response.headers)}`);
    }
    if (status >= 500) {
      throw new Error(`[CommandCode] HTTP ${status}: server error`);
    }
    if (status < 200 || status >= 300) {
      throw new Error(`[CommandCode] HTTP ${status}: ${safeErrorMessage(response.body)}`);
    }
    try {
      credits = parseCommandCodeCreditsBody(response.body);
    } catch (error) {
      throw new Error(`[CommandCode] Invalid API response: ${errorText(error)}`);
    }
    creditsCache.set(apiKey, { at: Date.now(), value: credits });
  }

  const subscriptionsUrl = `${baseUrl}/alpha${SUBSCRIPTIONS_PATH}`;
  const cachedSubscription = getCachedValue(subscriptionCache, apiKey, SUBSCRIPTION_CACHE_TTL_MS);
  let subscription = cachedSubscription;
  if (subscription === undefined) {
    subscription = await fetchSubscription(subscriptionsUrl, apiKeyHeaders(apiKey));
    if (subscription !== undefined) {
      subscriptionCache.set(apiKey, { at: Date.now(), value: subscription });
    }
  }

  return buildResult(credits, subscription ?? null);
}

/** ---------- 网页登录模式 ---------- */

interface PageResponse { status: number; body: string }

/** 只拦截统计脚本域名，避免 SSL 噪音；SSO 域名必须放行以免阻断登录 */
function isTrackingRequest(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return [
      'google-analytics.com',
      'googletagmanager.com',
      'analytics.google.com',
      'connect.facebook.net',
      'static.ads.twitter.com',
      'analytics.twitter.com',
      'ads.twitter.com',
    ].some(suffix => hostname === suffix || hostname.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

async function fetchInPage(win: BrowserWindow, url: string, timeoutMs: number): Promise<PageResponse> {
  const requestUrl = JSON.stringify(url);
  // 返回 JSON.stringify 后的字符串再 parse，避免结构化对象经 executeJavaScript 丢失或被改写
  const json = await execInPage<string>(win, `
    (function() {
      return fetch(${requestUrl}, {
        credentials: 'include',
        headers: { 'Accept': 'application/json, text/plain, */*' }
      }).then(function(response) {
        return response.text().then(function(body) {
          return JSON.stringify({ status: response.status, body });
        });
      });
    })()
  `, timeoutMs);
  return JSON.parse(json) as PageResponse;
}

type CreditsOutcome = { credits: CommandCodeCredits } | { error: string };

function parseCreditsResponse(status: number, body: string): CreditsOutcome {
  if (status === 401 || status === 403) return { error: TOKEN_EXPIRED };
  if (status < 200 || status >= 300) return { error: `HTTP ${status}` };
  try {
    return { credits: parseCommandCodeCreditsBody(body) };
  } catch (error) {
    return { error: `PARSE_FAILED: ${errorText(error)}` };
  }
}

/** 订阅接口是增强信息；undefined 表示失败（不缓存），null 表示服务端确认无订阅 */
async function fetchSubscriptionInPage(win: BrowserWindow): Promise<CommandCodeSubscription | null | undefined> {
  try {
    const response = await fetchInPage(win, `${API_ORIGIN}/internal${SUBSCRIPTIONS_PATH}`, SUBSCRIPTION_TIMEOUT_MS);
    if (response.status < 200 || response.status >= 300) return undefined;
    return parseCommandCodeSubscriptionsBody(response.body);
  } catch {
    return undefined;
  }
}

async function fetchViaSession(accountId: string): Promise<UsageResult> {
  let win: BrowserWindow | null = null;
  try {
    win = await createLoadedWindow({
      partition: `persist:commandcode-${accountId}`,
      url: STUDIO_URL,
      timeoutMs: PAGE_TIMEOUT_MS,
      shouldBlockRequest: isTrackingRequest,
    });

    const creditsKey = `web:${accountId}`;
    const cachedCredits = getCachedValue(creditsCache, creditsKey, CREDITS_CACHE_TTL_MS);
    let credits = cachedCredits;
    if (!credits) {
      const firstResponse = await fetchInPage(win, `${API_ORIGIN}/internal${CREDITS_PATH}`, CREDITS_TIMEOUT_MS);
      const first = parseCreditsResponse(firstResponse.status, firstResponse.body);
      if ('error' in first) {
        if (first.error !== TOKEN_EXPIRED) return errorResult(first.error);
        // 会话 Cookie 可能刚过期或需续期，整页刷新后只重试一次，仍失败才同步登录状态
        console.log(`[CommandCode] Session expired for ${accountId}, reloading...`);
        await waitForReload(win, PAGE_TIMEOUT_MS);
        const retryResponse = await fetchInPage(win, `${API_ORIGIN}/internal${CREDITS_PATH}`, CREDITS_TIMEOUT_MS);
        const retry = parseCreditsResponse(retryResponse.status, retryResponse.body);
        if ('error' in retry) return errorResult(retry.error);
        credits = retry.credits;
      } else {
        credits = first.credits;
      }
    }

    const cachedSubscription = getCachedValue(subscriptionCache, creditsKey, SUBSCRIPTION_CACHE_TTL_MS);
    let subscription = cachedSubscription;
    if (subscription === undefined) {
      subscription = await fetchSubscriptionInPage(win);
      if (subscription !== undefined) {
        subscriptionCache.set(creditsKey, { at: Date.now(), value: subscription });
      }
    }

    creditsCache.set(creditsKey, { at: Date.now(), value: credits });
    return buildResult(credits, subscription ?? null);
  } catch (error) {
    return errorResult(`NETWORK_ERROR: ${errorText(error)}`);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
}

export class CommandCodeProvider implements Provider {
  name = 'Command Code';

  async fetchUsage(config: ProviderConfig): Promise<UsageResult> {
    const authMode = config.authMode || 'apikey';
    if (authMode === 'weblogin') {
      return fetchViaSession(config.accountId ?? '');
    }
    return fetchViaApiKey(config);
  }
}
