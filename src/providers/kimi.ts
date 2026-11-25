import type { Provider, ProviderConfig, QuotaItem, UsageResult } from '../shared/types';
import { HttpClient } from '../main/http';
import { safeErrorMessage } from '../main/utils/security';
import { parseKimiUsageBody, validateKimiApiKey } from './kimi-protocol';

/**
 * Kimi Code 编码套餐用量查询
 * 接口：GET {baseUrl}/coding/v1/usages，响应 { usage: 7 天主窗口, limits: 滚动限速窗口[] | null }
 * 鉴权：Bearer <KIMI_CODE_API_KEY>；Key 先经本地校验（JWT / Cookie 等网页登录态凭证直接拒绝，不发请求）
 * 网络层走 HttpClient（Chromium 网络栈，自动遵循系统代理含 PAC）；
 * 定时刷新兜底瞬时失败，此处不重试。
 */

const USAGE_PATH = '/coding/v1/usages';

// 60s 进程级缓存（按 API Key，仅缓存成功结果）：避免多账号 / 短刷新间隔下重复请求触发 429
const CACHE_TTL_MS = 60_000;
interface CacheEntry { at: number; quotas: QuotaItem[] }
const responseCache = new Map<string, CacheEntry>();

function getCached(apiKey: string): QuotaItem[] | null {
  const entry = responseCache.get(apiKey);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    responseCache.delete(apiKey);
    return null;
  }
  return entry.quotas;
}

function setCached(apiKey: string, quotas: QuotaItem[]): void {
  responseCache.set(apiKey, { at: Date.now(), quotas });
}

/** Retry-After 附注：头存在且长度不超过 128 字符时拼入限流错误，供用户判断等待时长 */
function retryAfterNote(headers: Record<string, string>): string {
  const value = headers['retry-after'];
  if (!value || value.length > 128) return '';
  return ` (Retry-After: ${value})`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class KimiProvider implements Provider {
  name = 'Kimi Code';

  async fetchUsage(config: ProviderConfig): Promise<UsageResult> {
    if (!config.apiKey?.trim()) {
      throw new Error('[Kimi] API Key is required');
    }
    let apiKey: string;
    try {
      apiKey = validateKimiApiKey(config.apiKey);
    } catch (error) {
      throw new Error(`[Kimi] Invalid API Key: ${errorText(error)}`);
    }

    let quotas = getCached(apiKey);
    if (!quotas) {
      const httpResp = await HttpClient.get(`${config._baseUrl as string}${USAGE_PATH}`, {
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json',
      });
      if (httpResp.status === 401 || httpResp.status === 403) {
        throw new Error(`[Kimi] HTTP ${httpResp.status}: authentication failed, please check the API Key`);
      }
      if (httpResp.status === 429) {
        throw new Error(`[Kimi] HTTP 429: rate limited${retryAfterNote(httpResp.headers)}`);
      }
      if (httpResp.status >= 500) {
        throw new Error(`[Kimi] HTTP ${httpResp.status}: server error`);
      }
      if (httpResp.status < 200 || httpResp.status >= 300) {
        throw new Error(`[Kimi] HTTP ${httpResp.status}: ${safeErrorMessage(httpResp.body)}`);
      }
      try {
        quotas = parseKimiUsageBody(httpResp.body);
      } catch (error) {
        throw new Error(`[Kimi] Invalid API response: ${errorText(error)}`);
      }
      setCached(apiKey, quotas);
    }

    // 托盘取最紧张窗口：已用率最高者（超额按 100% 计）
    const used = Math.min(100, quotas.reduce((max, q) => Math.max(max, q.usageRate), 0));
    return {
      used,
      total: 100,
      expiresAt: quotas[0].resetAt,
      details: { quotas: quotas.map(q => ({ ...q })) },
    };
  }
}
