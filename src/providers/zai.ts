import type { Provider, ProviderConfig, ResetPackageSummary, ResetPackages, SubscriptionInfo, UsageResult } from '../shared/types';
import type { ZaiDailyUsageItem, ZaiUsageActivitySummary, ZaiUsageStats } from '../shared/types';
import type { ModelPricing } from '../shared/types';
import { HttpClientWithRetry } from '../main/http';
import { getZaiPricing } from '../main/pricing-store';

/**
 * 智谱 quota/limit API 响应类型
 */
interface ZaiLimitItem {
  type: string;
  unit: number;            // 重置周期单位（1=天, 3=小时, 5=月, 6=周）
  number: number;          // 重置周期数值
  usage?: number;          // 总额度（TIME_LIMIT / CREDIT_LIMIT 有此字段）
  currentValue?: number;   // 已用量（TIME_LIMIT / CREDIT_LIMIT 有此字段）
  remaining?: number;      // 剩余量（TIME_LIMIT / CREDIT_LIMIT 有此字段）
  percentage: number;      // 已用百分比 0-100
  nextResetTime: number;   // 下次重置时间 (毫秒时间戳)
  usageDetails?: Array<{ modelCode: string; usage: number }>;
}

interface ZaiQuotaResponse {
  code: number;
  data?: {
    limits: ZaiLimitItem[];
    level?: string;
  };
  msg?: string;
  success?: boolean;
}

/**
 * 智谱 tool-usage API 响应类型
 */
interface ZaiToolUsageResponse {
  code: number;
  data?: {
    x_time: string[];
    networkSearchCount: (number | null)[];
    webReadMcpCount: (number | null)[];
    zreadMcpCount: (number | null)[];
    totalUsage: {
      totalNetworkSearchCount: number;
      totalWebReadMcpCount: number;
      totalZreadMcpCount: number;
    };
  };
  msg?: string;
  success?: boolean;
}

/**
 * 智谱 model-usage API 响应类型
 */
interface ZaiModelUsageResponse {
  code: number;
  data?: {
    x_time: string[];
    modelCallCount: (number | null)[];
    tokensUsage: (number | null)[];
    totalUsage: {
      totalModelCallCount: number;
      totalTokensUsage: number;
    };
    modelDataList?: Array<{
      modelName: string;
      sortOrder: number;
      tokensUsage: (number | null)[];
      totalTokens: number;
    }>;
  };
  msg?: string;
  success?: boolean;
}

/**
 * 智谱 credit-usage/activity API 响应类型（近一年每日用量历史）
 */
interface ZaiActivityResponse {
  code: number;
  data?: {
    summary?: {
      totalTokens?: number;
      peakDailyTokens?: number;
      peakDailyTokensDate?: string;
      totalUsageDurationMs?: number;
      currentStreakDays?: number;
      longestStreakDays?: number;
    };
    series?: Array<{
      date: string;
      totalCredits?: string | number;  // 4 位小数字符串
      totalTokens?: number;
      mcpCalls?: number;
    }>;
  };
  msg?: string;
  success?: boolean;
}

/**
 * 智谱 model-performance-day API 响应类型
 */
interface ZaiPerformanceResponse {
  code: number;
  data?: {
    x_time: string[];
    liteDecodeSpeed: (number | null)[];
    proMaxDecodeSpeed: (number | null)[];
    liteSuccessRate: (number | null)[];
    proMaxSuccessRate: (number | null)[];
  };
  msg?: string;
  success?: boolean;
}

/**
 * 智谱 subscription/list API 响应类型
 */
interface ZaiSubscriptionItem {
  productName: string;
  status: string;
  valid: string;
  currentRenewTime: string;
  nextRenewTime: string;
  autoRenew: number;
  actualPrice: number;
  renewPrice: number;
  billingCycle: string;
}

interface ZaiSubscriptionResponse {
  code: number;
  data?: ZaiSubscriptionItem[];
  msg?: string;
  success?: boolean;
}

/**
 * quota/limit 响应存在两种顶层形态：
 * - v1/v2 套餐：{code, data: {limits, level}} 包裹结构
 * - v3 积分套餐：直接返回 limits 顶层数组（无 code/data 包裹、无 level）
 */
type ZaiQuotaBody = ZaiQuotaResponse | ZaiLimitItem[];

/**
 * 智谱 customer-package-reset API 响应类型（重置包/充值卡）
 */
interface ZaiResetPackageItem {
  recordId: number;
  expireTime: string;    // 'YYYY-MM-DD HH:mm:ss'
  available: boolean;
}

interface ZaiResetPackageResponse {
  code: number;
  data?: {
    fiveHourResets?: ZaiResetPackageItem[];
    weekResets?: ZaiResetPackageItem[];
  };
  msg?: string;
  success?: boolean;
}

/**
 * 格式化日期为 API 要求的格式
 */
function formatDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 格式化日期部分为 YYYY-MM-DD（不含时间）
 */
function formatDateOnly(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 安全地将时间戳转为 ISO 字符串，无效值返回空串
 */
function toISODate(ts: number | undefined | null): string {
  if (ts == null || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * 根据 limit 类型生成标签 key（由渲染进程翻译）
 */
function getLimitLabel(item: ZaiLimitItem): { label: string; labelParams?: Record<string, string | number> } {
  if (item.type === 'TOKENS_LIMIT') {
    if (item.unit === 3) {
      return { label: 'quota.tokensLimit', labelParams: { n: item.number } };
    }
    return { label: 'quota.tokensLimitDaily' };
  }
  if (item.type === 'CREDIT_LIMIT') {
    if (item.unit === 3) {
      return { label: 'quota.creditsLimit', labelParams: { n: item.number } };
    }
    return { label: 'quota.creditsLimitWeekly' };
  }
  if (item.type === 'TIME_LIMIT') {
    return { label: 'quota.mcpUsage' };
  }
  return { label: item.type };
}

/**
 * 判断是否为周窗口。v1/v2 周额度编码为 unit=1（天）× number=7；
 * v3 积分周窗口编码为 unit=6（周）× number=1，两种编码并存需同时兼容
 */
function isWeeklyWindow(item: ZaiLimitItem): boolean {
  return (item.unit === 1 && item.number === 7) || (item.unit === 6 && item.number === 1);
}

/**
 * 定价数据来自 pricing-store（远程 GitHub raw 优先、内置 zai-pricing.json 兜底），
 * 调价/新模型推送 main 后无需发版即可生效
 */

/**
 * 根据 modelDataList 估算 API 调用费用
 */
function calcEstimatedCost(resp: ZaiModelUsageResponse | null): number {
  if (!resp?.data?.modelDataList) return 0;
  const { models, tokenRatio } = getZaiPricing();
  /** 模型名统一转小写后匹配，兼容 API 返回 "GLM-5.2-HighSpeed" / "glm-5.2-highspeed" 等写法 */
  const pricingLower = new Map(Object.entries(models).map(([name, pricing]) => [name.toLowerCase(), pricing]));
  let total = 0;
  for (const model of resp.data.modelDataList) {
    const pricing = pricingLower.get(model.modelName.toLowerCase());
    if (!pricing) continue;
    const mTokens = model.totalTokens / 1_000_000;
    total += mTokens * (
      tokenRatio.cache * pricing.cache +
      tokenRatio.input * pricing.input +
      tokenRatio.output * pricing.output
    );
  }
  return Math.round(total * 100) / 100;
}

/**
 * 计算每模型的等效单价（元/百万token），按 96/3/1 比例加权
 */
function calcModelRates(): Record<string, number> {
  const { models, tokenRatio } = getZaiPricing();
  const rates: Record<string, number> = {};
  for (const [name, p] of Object.entries(models)) {
    rates[name] = Math.round((
      tokenRatio.cache * p.cache +
      tokenRatio.input * p.input +
      tokenRatio.output * p.output
    ) * 100) / 100;
  }
  return rates;
}

/**
 * 重置包接口：国内挂在 www 主站（bigmodel.cn），与 /api/monitor/* 的 open.bigmodel.cn 不同 host；
 * 海外站（api.z.ai）monitor 与重置包同域
 */
const RESET_PACKAGE_BASE_URL = 'https://bigmodel.cn';

/**
 * 智谱 Coding Plan Provider
 */
export class ZaiProvider implements Provider {
  name = '智谱';

  private httpClient = new HttpClientWithRetry(3, 1000);
  // 关键请求（quota/limit）：重试更多次、退避更长，避免一次间歇性网络错误就让整个面板无数据
  private criticalClient = new HttpClientWithRetry(5, 1200);

  private getBaseUrl(config: ProviderConfig): string {
    return config._baseUrl as string;
  }

  async fetchUsage(config: ProviderConfig): Promise<UsageResult> {
    const apiKey = config.apiKey?.trim();
    if (!apiKey) {
      throw new Error('[Zai] API Key is required');
    }

    const baseUrl = this.getBaseUrl(config);
    const resetBaseUrl = config.region === 'global' ? baseUrl : RESET_PACKAGE_BASE_URL;
    const headers = { 'Authorization': `Bearer ${apiKey}` };
    // customer-package-reset 鉴权方案与 /api/monitor/* 不同：API Key 裸值传递，不加 Bearer
    const resetHeaders = {
      'Accept': 'application/json, text/plain, */*',
      'Authorization': apiKey,
      'Referer': `${resetBaseUrl}/coding-plan/personal/usage`
    };

    // 1. 获取配额数据（关键请求，单独用更高重试次数的 client）
    const quotaBody = await this.criticalClient.getJson<ZaiQuotaBody>(
      `${baseUrl}/api/monitor/usage/quota/limit`,
      headers
    );

    // 两种顶层形态归一化：包裹结构校验业务 code，顶层数组校验非空
    if (Array.isArray(quotaBody)) {
      if (!quotaBody.length) {
        throw new Error('[Zai] Quota API error: Empty limits');
      }
    } else if (quotaBody.code !== 200 || !quotaBody.data?.limits?.length) {
      throw new Error(`[Zai] Quota API error: ${quotaBody.msg || 'Unknown error'}`);
    }
    const limits = Array.isArray(quotaBody) ? quotaBody : quotaBody.data!.limits!;
    const quotaLevel = Array.isArray(quotaBody) ? undefined : quotaBody.data?.level;

    // 2. 并发请求三个时间范围的模型使用记录
    // ≤7天返回小时级数据，>7天返回天级数据
    const now = new Date();
    const start1d = new Date(now.getTime() - 1 * 86400000);
    const start7d = new Date(now.getTime() - 7 * 86400000);
    const start15d = new Date(now.getTime() - 15 * 86400000);
    const start30d = new Date(now.getTime() - 30 * 86400000);

    // 用「限流并发 + allSettled」请求辅助数据：
    //  - 限流（最多 2 路同时）避免对同一 host 瞬间打出 10 条连接触发服务端/代理限流，
    //    导致 ERR_CONNECTION_CLOSED（实测 2 路并发比 10 路全并发更稳更快）。
    //  - allSettled 让单条失败不连累其余请求（每条内部已有重试）。
    const auxRequests: Array<() => Promise<unknown>> = [
      () => this.httpClient.getJson<ZaiModelUsageResponse>(
        `${baseUrl}/api/monitor/usage/model-usage?startTime=${encodeURIComponent(formatDateTime(start1d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiModelUsageResponse>(
        `${baseUrl}/api/monitor/usage/model-usage?startTime=${encodeURIComponent(formatDateTime(start7d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiModelUsageResponse>(
        `${baseUrl}/api/monitor/usage/model-usage?startTime=${encodeURIComponent(formatDateTime(start30d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiToolUsageResponse>(
        `${baseUrl}/api/monitor/usage/tool-usage?startTime=${encodeURIComponent(formatDateTime(start1d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiToolUsageResponse>(
        `${baseUrl}/api/monitor/usage/tool-usage?startTime=${encodeURIComponent(formatDateTime(start7d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiToolUsageResponse>(
        `${baseUrl}/api/monitor/usage/tool-usage?startTime=${encodeURIComponent(formatDateTime(start30d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiPerformanceResponse>(
        `${baseUrl}/api/monitor/usage/model-performance-day?startTime=${encodeURIComponent(formatDateTime(start7d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiPerformanceResponse>(
        `${baseUrl}/api/monitor/usage/model-performance-day?startTime=${encodeURIComponent(formatDateTime(start15d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiPerformanceResponse>(
        `${baseUrl}/api/monitor/usage/model-performance-day?startTime=${encodeURIComponent(formatDateTime(start30d))}&endTime=${encodeURIComponent(formatDateTime(now))}`,
        headers
      ),
      () => this.httpClient.getJson<ZaiSubscriptionResponse>(
        `${baseUrl}/api/biz/subscription/list?pageSize=9999&pageNum=1`,
        headers
      ),
      () => this.httpClient.getJson<ZaiResetPackageResponse>(
        `${resetBaseUrl}/api/biz/customer-package-reset/list?targetType=PERSONAL`,
        resetHeaders
      )
    ];

    const settled = await this.runLimitedAllSettled(auxRequests, 2);

    /**
     * 从 allSettled 结果中提取值，失败时记录并返回 null
     */
    const pick = <T>(i: number): T | null => {
      const s = settled[i] as PromiseSettledResult<T>;
      if (s.status === 'fulfilled') return s.value;
      const reason = s.reason instanceof Error ? s.reason.message : String(s.reason);
      console.warn(`[Zai] request #${i} failed:`, reason);
      return null;
    };

    const resp1d = pick<ZaiModelUsageResponse>(0);
    const resp7d = pick<ZaiModelUsageResponse>(1);
    const resp30d = pick<ZaiModelUsageResponse>(2);
    const toolResp1d = pick<ZaiToolUsageResponse>(3);
    const toolResp7d = pick<ZaiToolUsageResponse>(4);
    const toolResp30d = pick<ZaiToolUsageResponse>(5);
    const perfResp7d = pick<ZaiPerformanceResponse>(6);
    const perfResp15d = pick<ZaiPerformanceResponse>(7);
    const perfResp30d = pick<ZaiPerformanceResponse>(8);
    const subResp = pick<ZaiSubscriptionResponse>(9);
    const resetResp = pick<ZaiResetPackageResponse>(10);

    // 3. 构建额度列表
    const quotas = limits.map(item => {
      const { label, labelParams } = getLimitLabel(item);
      if (item.type === 'TOKENS_LIMIT') {
        const used = resp1d?.data?.totalUsage?.totalModelCallCount ?? 0;
        const total = item.percentage > 0 ? Math.round(used / (item.percentage / 100)) : 0;
        return {
          label,
          labelParams,
          used,
          total,
          usageRate: item.percentage,
          resetAt: toISODate(item.nextResetTime),
          limitType: 'tokens' as const
        };
      }
      // v3 积分额度：usage/currentValue 即积分总量/已用积分，直接取值
      if (item.type === 'CREDIT_LIMIT') {
        return {
          label,
          labelParams,
          used: item.currentValue ?? 0,
          total: item.usage ?? 0,
          usageRate: item.percentage,
          resetAt: toISODate(item.nextResetTime),
          limitType: 'credits' as const
        };
      }
      return {
        label,
        labelParams,
        used: item.currentValue ?? 0,
        total: item.usage ?? 0,
        usageRate: item.percentage,
        resetAt: toISODate(item.nextResetTime),
        limitType: item.type === 'TIME_LIMIT' ? 'mcp' as const : undefined
      };
    });

    // 4. 构建各时间范围的历史记录和总量
    // 主指标（托盘/顶层 used/total）：v1/v2 取 TOKENS_LIMIT（次数额度），v3 取 CREDIT_LIMIT（积分额度），均取首个（5 小时窗口）
    const primaryLimit = limits.find(item => item.type === 'TOKENS_LIMIT' || item.type === 'CREDIT_LIMIT');
    const primaryQuota = primaryLimit ? quotas[limits.indexOf(primaryLimit)] : undefined;

    // 5. 解析订阅信息
    // 套餐代际：v3 积分制 → V3；v1/v2 按有无周窗口区分（v1 仅 5 小时额度，v2 增加周额度）
    const planVersion = limits.some(item => item.type === 'CREDIT_LIMIT') ? 'V3'
      : limits.some(item => item.type === 'TOKENS_LIMIT' && isWeeklyWindow(item)) ? 'V2'
      : 'V1';
    // 展示名 = 代际 + 等级，如 "V3 PRO"；v3 顶层数组无 level 时仅显示代际 "V3"
    const planLabel = quotaLevel ? `${planVersion} ${quotaLevel.toUpperCase()}` : planVersion;
    const subscription = this.parseSubscription(subResp, planLabel);

    return {
      used: primaryQuota?.used ?? 0,
      total: primaryQuota?.total ?? 0,
      expiresAt: primaryLimit ? toISODate(primaryLimit.nextResetTime) : '',
      level: planLabel,
      details: {
        quotas,
        subscription,
        resetPackages: this.parseResetPackages(resetResp),
        history1d: this.buildUsageHistory(resp1d),
        history7d: this.buildUsageHistory(resp7d),
        history30d: this.buildUsageHistory(resp30d),
        totalTokens1d: resp1d?.data?.totalUsage?.totalTokensUsage ?? 0,
        totalTokens7d: resp7d?.data?.totalUsage?.totalTokensUsage ?? 0,
        totalTokens30d: resp30d?.data?.totalUsage?.totalTokensUsage ?? 0,
        estimatedCost1d: calcEstimatedCost(resp1d),
        estimatedCost7d: calcEstimatedCost(resp7d),
        estimatedCost30d: calcEstimatedCost(resp30d),
        modelRates: calcModelRates(),
        mcpHistory1d: this.buildToolHistory(toolResp1d),
        mcpHistory7d: this.buildToolHistory(toolResp7d),
        mcpHistory30d: this.buildToolHistory(toolResp30d),
        modelHistory1d: this.buildModelHistory(resp1d),
        modelHistory7d: this.buildModelHistory(resp7d),
        modelHistory30d: this.buildModelHistory(resp30d),
        performanceHistory7d: this.buildPerformanceHistory(perfResp7d),
        performanceHistory15d: this.buildPerformanceHistory(perfResp15d),
        performanceHistory30d: this.buildPerformanceHistory(perfResp30d)
      }
    };
  }

  /**
   * 从 customer-package-reset 响应构建重置包摘要
   * 仅统计 available === true 的卡；两类列表相互独立，任意组合（含空数组）都兼容。
   * 该接口为辅助数据，失败/业务错误时返回 undefined，不影响主用量。
   */
  private parseResetPackages(resp: ZaiResetPackageResponse | null): ResetPackages | undefined {
    if (!resp || resp.code !== 200 || !resp.data) return undefined;
    const summarize = (items?: ZaiResetPackageItem[]): ResetPackageSummary => {
      const available = (items ?? []).filter(i => i.available);
      // expireTime 为北京时间的 'YYYY-MM-DD HH:mm:ss'，显式标记 +08:00 避免跨时区解析偏移
      const entries = available
        .map(i => ({ recordId: i.recordId, ts: new Date(`${i.expireTime.replace(' ', 'T')}+08:00`).getTime() }))
        .filter(e => !isNaN(e.ts))
        .sort((a, b) => a.ts - b.ts);
      return {
        count: available.length,
        earliestExpireAt: entries[0] ? new Date(entries[0].ts).toISOString() : undefined,
        // 记录明细供主进程识别两次刷新之间新到的重置包
        items: entries
          .filter(e => Number.isFinite(e.recordId))
          .map(e => ({ recordId: e.recordId, expireAt: new Date(e.ts).toISOString() }))
      };
    };
    return {
      fiveHour: summarize(resp.data.fiveHourResets),
      week: summarize(resp.data.weekResets)
    };
  }

  /**
   * 获取每日用量历史（用量统计页按需加载，默认近一年）
   * 接口路径为 /api/monitor/credit-usage/activity（无 usage/ 段，多一段会 404）
   */
  async fetchUsageActivity(config: ProviderConfig, days = 365): Promise<ZaiUsageStats> {
    const apiKey = config.apiKey?.trim();
    if (!apiKey) {
      throw new Error('[Zai] API Key is required');
    }

    const baseUrl = this.getBaseUrl(config);
    const now = new Date();
    const start = new Date(now.getTime() - days * 86400000);

    // 空格编码为 %20、冒号保留原样（与客户端实测可用形态一致，不用 URLSearchParams/encodeURIComponent 整体编码）
    const startTime = `${formatDateOnly(start)}%2000:00:00`;
    const endTime = `${formatDateOnly(now)}%2023:59:59`;
    // type=1 个人套餐；团队套餐需额外组织头，暂不支持
    const url = `${baseUrl}/api/monitor/credit-usage/activity?startTime=${startTime}&endTime=${endTime}&type=1`;

    const resp = await this.httpClient.getJson<ZaiActivityResponse>(url, {
      'Authorization': `Bearer ${apiKey}`
    });

    // HTTP 200 ≠ 成功：业务错误时 HTTP 仍为 200，必须检查 body 的 code
    if (resp.code !== 0 && resp.code !== 200) {
      throw new Error(`[Zai] Activity API error: ${resp.msg || 'Unknown error'}`);
    }

    const series: ZaiDailyUsageItem[] = (resp.data?.series ?? []).map(item => ({
      date: item.date,
      totalTokens: item.totalTokens ?? 0,
      totalCredits: Number(item.totalCredits ?? 0),
      mcpCalls: item.mcpCalls ?? 0,
    }));

    const s = resp.data?.summary;
    const summary: ZaiUsageActivitySummary | null = s ? {
      totalTokens: s.totalTokens ?? 0,
      peakDailyTokens: s.peakDailyTokens ?? 0,
      peakDailyTokensDate: s.peakDailyTokensDate ?? '',
      totalUsageDurationMs: s.totalUsageDurationMs ?? 0,
      currentStreakDays: s.currentStreakDays ?? 0,
      longestStreakDays: s.longestStreakDays ?? 0,
    } : null;

    return { summary, series };
  }

  /**
   * 限流并发执行任务，最多同时 limit 个进行中。
   * 用 allSettled 语义：单任务失败不影响其他，结果顺序与输入一致。
   * 用于避免对同一 host 瞬间打出过多连接。
   */
  private async runLimitedAllSettled<T>(
    tasks: Array<() => Promise<T>>,
    limit: number
  ): Promise<PromiseSettledResult<T>[]> {
    const results: PromiseSettledResult<T>[] = new Array(tasks.length);
    let next = 0;
    const worker = async () => {
      while (true) {
        const i = next++;
        if (i >= tasks.length) return;
        try {
          results[i] = { status: 'fulfilled', value: await tasks[i]() };
        } catch (e) {
          results[i] = { status: 'rejected', reason: e };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
    return results;
  }

  /**
   * 从 model-usage 响应构建历史记录
   * 小时级响应: 'YYYY-MM-DD HH:mm' → 'YYYY-MM-DDTHH'
   * 天级响应:   'YYYY-MM-DD'       → 'YYYY-MM-DD'（保持不变）
   */
  private buildUsageHistory(resp: ZaiModelUsageResponse | null): Array<{ date: string; used: number }> {
    if (!resp?.data?.x_time || !resp?.data?.tokensUsage) return [];

    return resp.data.x_time
      .map((time, i) => {
        const tokens = resp.data!.tokensUsage[i];
        const hasTime = time.includes(' ');
        const date = hasTime ? time.replace(' ', 'T').slice(0, 13) : time.slice(0, 10);
        return { date, used: tokens ?? 0 };
      })
      .filter(r => r.used > 0);
  }

  /**
   * 从 tool-usage 响应构建 MCP 工具历史记录
   */
  private buildToolHistory(resp: ZaiToolUsageResponse | null): Array<{ date: string; search: number; webRead: number; zread: number }> {
    if (!resp?.data?.x_time) return [];

    return resp.data.x_time
      .map((time, i) => {
        const hasTime = time.includes(' ');
        const date = hasTime ? time.replace(' ', 'T').slice(0, 13) : time.slice(0, 10);
        return {
          date,
          search: resp.data!.networkSearchCount[i] ?? 0,
          webRead: resp.data!.webReadMcpCount[i] ?? 0,
          zread: resp.data!.zreadMcpCount[i] ?? 0,
        };
      })
      .filter(r => r.search > 0 || r.webRead > 0 || r.zread > 0);
  }

  /**
   * 从 model-usage 响应构建分模型历史记录
   */
  private buildModelHistory(resp: ZaiModelUsageResponse | null): Array<{ date: string; model: string; used: number }> {
    if (!resp?.data?.x_time || !resp?.data?.modelDataList) return [];

    const records: Array<{ date: string; model: string; used: number }> = [];
    for (const modelData of resp.data.modelDataList) {
      for (let i = 0; i < resp.data.x_time.length; i++) {
        const tokens = modelData.tokensUsage[i];
        if (!tokens || tokens <= 0) continue;
        const time = resp.data.x_time[i];
        const hasTime = time.includes(' ');
        const date = hasTime ? time.replace(' ', 'T').slice(0, 13) : time.slice(0, 10);
        records.push({ date, model: modelData.modelName, used: tokens });
      }
    }
    return records;
  }

  /**
   * 从 model-performance-day 响应构建性能历史记录
   */
  private buildPerformanceHistory(resp: ZaiPerformanceResponse | null): Array<{
    date: string;
    liteDecodeSpeed: number;
    proMaxDecodeSpeed: number;
    liteSuccessRate: number;
    proMaxSuccessRate: number;
  }> {
    if (!resp?.data?.x_time) return [];
    return resp.data.x_time
      .map((time, i) => ({
        date: time.slice(0, 10),
        liteDecodeSpeed: resp.data!.liteDecodeSpeed[i] ?? 0,
        proMaxDecodeSpeed: resp.data!.proMaxDecodeSpeed[i] ?? 0,
        liteSuccessRate: resp.data!.liteSuccessRate[i] ?? 0,
        proMaxSuccessRate: resp.data!.proMaxSuccessRate[i] ?? 0,
      }))
      .filter(r => r.liteDecodeSpeed > 0 || r.proMaxDecodeSpeed > 0);
  }

  /**
   * 从订阅 API 响应解析订阅信息
   *
   * status='VALID' 是确定的取值，优先用它定位当前订阅。
   * 找不到 VALID 时，因 status 其他取值含义未知，用 nextRenewTime 兜底
   * 判断是否已过期，到期即标记为 EXPIRED，让 UI 显示"已过期"徽章。
   * planLabel 为代际 + 等级的展示名（如 "V3 PRO"），由调用方基于配额接口代际识别组装。
   */
  private parseSubscription(resp: ZaiSubscriptionResponse | null, planLabel: string): SubscriptionInfo | undefined {
    if (!resp?.data?.length) return undefined;

    // 优先 status='VALID'；找不到时取 nextRenewTime 最晚且有效的一条
    const validSub = resp.data.find(s => s.status === 'VALID');
    const fallbackSub = [...resp.data]
      .filter(s => {
        const t = new Date(s.nextRenewTime).getTime();
        return !isNaN(t);
      })
      .sort((a, b) =>
        new Date(b.nextRenewTime).getTime() - new Date(a.nextRenewTime).getTime()
      )[0];
    const sub = validSub ?? fallbackSub;
    if (!sub) return undefined;

    // 仅在非 VALID 状态下用时间兜底判断
    const renewTime = new Date(sub.nextRenewTime);
    const isExpired = !validSub
      && !isNaN(renewTime.getTime()) && renewTime.getTime() < Date.now();

    return {
      plan: planLabel,
      status: isExpired ? 'EXPIRED' : 'VALID',
      currentRenewTime: sub.currentRenewTime,
      nextRenewTime: sub.nextRenewTime,
      autoRenew: sub.autoRenew === 1,
      actualPrice: sub.actualPrice,
      renewPrice: sub.renewPrice,
      billingCycle: sub.billingCycle,
    };
  }
}
