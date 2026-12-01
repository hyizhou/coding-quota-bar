import type { UsageResult } from '../shared/types';
import { getZaiPricing } from './pricing-store';

function calcMockModelRates(): Record<string, number> {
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

function calcMockEstimatedCost(totalTokens: number): number {
  const { models, tokenRatio } = getZaiPricing();
  const avgRate = Object.values(models)
    .reduce((sum, p) => sum + tokenRatio.cache * p.cache + tokenRatio.input * p.input + tokenRatio.output * p.output, 0)
    / Object.keys(models).length;
  return Math.round(totalTokens / 1_000_000 * avgRate * 100) / 100;
}

function mockDateKey(offsetDays: number): string {
  return new Date(Date.now() - offsetDays * DAY).toISOString().slice(0, 10);
}

/** Qoder 近 30 天 Credits 趋势 mock：覆盖峰值、费用与消息数，供前端切换时间范围 */
function generateMockQoderTrend() {
  const recent = [12.5, 0, 28.75, 6.25, 42.5, 18.75, 21.5];
  const credits = Array.from({ length: 30 }, (_, i) => {
    const daysAgo = 29 - i;
    if (daysAgo < recent.length) return recent[recent.length - 1 - daysAgo];
    if (daysAgo % 5 === 0) return 15 + (daysAgo % 7) * 2.5;
    if (daysAgo % 3 === 0) return 3 + (daysAgo % 4) * 1.25;
    return 0;
  });
  const points = credits.map((value, i) => ({
    date: mockDateKey(29 - i),
    credits: value,
    referenceCost: Math.round(value * 0.04 * 100) / 100,
    messageCount: Math.round(value * 1.6),
  }));
  const total = Math.round(points.reduce((sum, p) => sum + p.credits, 0) * 100) / 100;
  const peak = Math.max(...credits);
  return {
    points,
    total,
    peak,
    peakDate: points.find(p => p.credits === peak)?.date ?? '',
    avgCreditsPerSession: Math.round((total / 18) * 100) / 100,
    avgCreditsPerConversation: Math.round((total / 9) * 100) / 100,
  };
}

/** Qoder 近一年 Credits 热力图 mock：稀疏使用日 + 少量连续使用段 */
function generateMockQoderHeatmap() {
  const items: Array<{ date: string; value: number }> = [];
  for (let i = 370; i >= 0; i--) {
    let value = 0;
    if (i % 47 === 0) value = 18 + (i % 7) * 3.5;
    if (i < 21 && i % 3 === 0) value = 6 + (i % 5) * 2.25;
    if (i < 7) value = [12.5, 0, 28.75, 6.25, 42.5, 18.75, 21.5][6 - i];
    items.push({ date: mockDateKey(i), value });
  }
  const total = Math.round(items.reduce((sum, item) => sum + item.value, 0) * 100) / 100;
  return {
    year: new Date().getFullYear(),
    unit: 'credits',
    levels: [3.5, 12, 28, 45],
    items,
    total,
  };
}

const HOUR = 3600000;
const DAY = 86400000;

// ── 智谱专用数据生成 ────────────────────────────────

/**
 * 生成小时级用量历史（智谱 1d / 7d）
 */
function generateZaiHourlyHistory(hours: number): { date: string; used: number }[] {
  const records: { date: string; used: number }[] = [];
  const now = new Date();
  const start = new Date(now.getTime() - hours * HOUR);
  start.setMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= now.getTime(); t += HOUR) {
    records.push({ date: new Date(t).toISOString().slice(0, 13), used: Math.round(10000 + Math.random() * 40000) });
  }
  return records;
}

/**
 * 生成天级用量历史（智谱 30d）
 */
function generateZaiDailyHistory(days: number): { date: string; used: number }[] {
  const records: { date: string; used: number }[] = [];
  const now = new Date();
  for (let i = days; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY);
    records.push({ date: d.toISOString().slice(0, 10), used: Math.round(200000 + Math.random() * 800000) });
  }
  return records;
}

/**
 * 生成小时级 MCP 工具历史（智谱 1d / 7d）
 */
function generateZaiHourlyMcpHistory(hours: number): { date: string; search: number; webRead: number; zread: number }[] {
  const records: { date: string; search: number; webRead: number; zread: number }[] = [];
  const now = new Date();
  const start = new Date(now.getTime() - hours * HOUR);
  start.setMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= now.getTime(); t += HOUR) {
    records.push({
      date: new Date(t).toISOString().slice(0, 13),
      search: Math.round(Math.random() * 15),
      webRead: Math.round(Math.random() * 8),
      zread: Math.round(Math.random() * 3)
    });
  }
  return records;
}

/**
 * 生成天级 MCP 工具历史（智谱 30d）
 */
function generateZaiDailyMcpHistory(days: number): { date: string; search: number; webRead: number; zread: number }[] {
  const records: { date: string; search: number; webRead: number; zread: number }[] = [];
  const now = new Date();
  for (let i = days; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY);
    records.push({
      date: d.toISOString().slice(0, 10),
      search: Math.round(20 + Math.random() * 80),
      webRead: Math.round(5 + Math.random() * 30),
      zread: Math.round(Math.random() * 10)
    });
  }
  return records;
}

/**
 * 生成分模型用量历史（小时级，智谱 1d / 7d）
 */
function generateZaiHourlyModelHistory(hours: number): { date: string; model: string; used: number }[] {
  const models = ['GLM-5.1', 'GLM-5-Turbo', 'GLM-4.7'];
  const records: { date: string; model: string; used: number }[] = [];
  const now = new Date();
  const start = new Date(now.getTime() - hours * HOUR);
  start.setMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= now.getTime(); t += HOUR) {
    const dateStr = new Date(t).toISOString().slice(0, 13);
    for (const model of models) {
      if (Math.random() > 0.3) {
        records.push({ date: dateStr, model, used: Math.round(5000 + Math.random() * 20000) });
      }
    }
  }
  return records;
}

/**
 * 生成分模型用量历史（天级，智谱 30d）
 */
function generateZaiDailyModelHistory(days: number): { date: string; model: string; used: number }[] {
  const models = ['GLM-5.1', 'GLM-5-Turbo', 'GLM-4.7'];
  const records: { date: string; model: string; used: number }[] = [];
  const now = new Date();
  for (let i = days; i >= 0; i--) {
    const dateStr = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
    for (const model of models) {
      records.push({ date: dateStr, model, used: Math.round(50000 + Math.random() * 200000) });
    }
  }
  return records;
}

/**
 * 生成 StepFun 小时级积分消耗历史（7d 汇总曲线）
 */
function generateStepfunHourlyHistory(days: number): { date: string; used: number }[] {
  const records: { date: string; used: number }[] = [];
  const now = new Date();
  const start = new Date(now.getTime() - days * 24 * HOUR);
  start.setMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= now.getTime(); t += HOUR) {
    const d = new Date(t);
    const pad = (n: number) => String(n).padStart(2, '0');
    records.push({
      date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`,
      used: Math.round(20000 + Math.random() * 180000),
    });
  }
  return records;
}

/**
 * 生成 StepFun 小时级分模型积分消耗历史（按小时 × 模型）
 */
function generateStepfunModelHistory(days: number): { date: string; model: string; used: number; requests: number }[] {
  const models = ['step-5-preview', 'step-router-v1', 'step-3.7-flash'];
  const records: { date: string; model: string; used: number; requests: number }[] = [];
  const now = new Date();
  const start = new Date(now.getTime() - days * 24 * HOUR);
  start.setMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= now.getTime(); t += HOUR) {
    const d = new Date(t);
    const pad = (n: number) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`;
    for (const model of models) {
      const used = Math.round(Math.random() * 90000);
      if (used <= 0) continue;
      records.push({ date, model, used, requests: Math.max(1, Math.round(used / 12000)) });
    }
  }
  return records;
}

/**
 * 生成系统健康度历史（天级）
 */
function generatePerformanceHistory(days: number): { date: string; liteDecodeSpeed: number; proMaxDecodeSpeed: number; liteSuccessRate: number; proMaxSuccessRate: number }[] {
  const records: { date: string; liteDecodeSpeed: number; proMaxDecodeSpeed: number; liteSuccessRate: number; proMaxSuccessRate: number }[] = [];
  const now = new Date();
  for (let i = days; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY);
    records.push({
      date: d.toISOString().slice(0, 10),
      liteDecodeSpeed: Math.round(60 + Math.random() * 40),
      proMaxDecodeSpeed: Math.round(30 + Math.random() * 30),
      liteSuccessRate: +(0.85 + Math.random() * 0.14).toFixed(2),
      proMaxSuccessRate: +(0.8 + Math.random() * 0.18).toFixed(2)
    });
  }
  return records;
}

/**
 * 生成 30 天分模型用量记录（DeepSeek / MiMo 月度图表共用）
 * withCache 为 true 时附带缓存命中/未命中与输出 token 明细（DeepSeek 图表用）
 */
function generateMonthlyModelHistory(
  models: { name: string; base: number }[],
  withCache = false
): { date: string; model: string; used: number; requests: number; cacheHitTokens?: number; cacheMissTokens?: number; responseTokens?: number }[] {
  type Record = { date: string; model: string; used: number; requests: number; cacheHitTokens?: number; cacheMissTokens?: number; responseTokens?: number };
  const records: Record[] = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY);
    const dateStr = d.toISOString().slice(0, 10);
    for (const m of models) {
      const used = Math.round(m.base * (0.3 + Math.random() * 1.4));
      const record: Record = {
        date: dateStr,
        model: m.name,
        used,
        requests: Math.max(1, Math.round(used / 4000))
      };
      if (withCache) {
        record.cacheHitTokens = Math.round(used * 0.55);
        record.cacheMissTokens = Math.round(used * 0.1);
        record.responseTokens = Math.round(used * 0.35);
      }
      records.push(record);
    }
  }
  return records;
}

/**
 * 生成 30 天分模型费用记录（DeepSeek 月度费用图表）
 */
function generateMonthlyCostHistory(models: { name: string; base: number; ratePerToken: number }[]): { date: string; model: string; cost: number }[] {
  const records: { date: string; model: string; cost: number }[] = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY);
    const dateStr = d.toISOString().slice(0, 10);
    for (const m of models) {
      const used = Math.round(m.base * (0.3 + Math.random() * 1.4));
      records.push({ date: dateStr, model: m.name, cost: +(used * m.ratePerToken).toFixed(4) });
    }
  }
  return records;
}

// ── 入口 ────────────────────────────────────────────

/**
 * 模拟用量数据（DEV=1 QUOTA_MOCK=1 时使用）
 *
 * 每次调用都基于当前时间生成新数据，确保时间字段始终有效。
 * 各 Provider 的 mock 数据与其真实 Provider 返回结构保持一致。
 */
export function generateMockData(): Record<string, UsageResult | UsageResult[]> {
  const now = Date.now();

  const totalTokens1d = Math.round(500000 + Math.random() * 500000);
  const totalTokens7d = Math.round(3000000 + Math.random() * 3000000);
  const totalTokens30d = Math.round(10000000 + Math.random() * 10000000);

  return {
    zhipu: {
      used: 2585,
      total: 28000,
      expiresAt: new Date(now + 5 * HOUR).toISOString(),
      level: 'V3 PRO',
      details: {
        remainingPercent: 75,
        subscription: {
          plan: 'V3 PRO',
          status: 'VALID',
          currentRenewTime: '2026-03-03',
          nextRenewTime: '2027-03-03',
          autoRenew: true,
          actualPrice: 2400,
          renewPrice: 2400,
          billingCycle: 'annually'
        },
        resetPackages: {
          fiveHour: { count: 1, earliestExpireAt: new Date(now + 12 * DAY).toISOString() },
          week: { count: 2, earliestExpireAt: new Date(now + 20 * DAY).toISOString() }
        },
        quotas: [
          { label: 'quota.tokensLimit', labelParams: { n: 5 }, used: 34, total: 100, usageRate: 34, resetAt: new Date(now + 5 * HOUR).toISOString(), limitType: 'tokens' },
          { label: 'quota.tokensLimitDaily', used: 41, total: 100, usageRate: 41, resetAt: new Date(now + 3 * DAY).toISOString(), limitType: 'tokens' },
          { label: 'quota.mcpUsage', used: 12, total: 50, usageRate: 24, resetAt: new Date(new Date(now).getFullYear(), new Date(now).getMonth() + 1, 1).toISOString(), limitType: 'mcp' },
          { label: 'quota.creditsLimit', labelParams: { n: 5 }, used: 2585, total: 28000, usageRate: 9, resetAt: new Date(now + 5 * HOUR).toISOString(), limitType: 'credits' },
          { label: 'quota.creditsLimitWeekly', used: 58386, total: 140000, usageRate: 42, resetAt: new Date(now + 3 * DAY).toISOString(), limitType: 'credits' }
        ],
        history1d: generateZaiHourlyHistory(24),
        history7d: generateZaiHourlyHistory(168),
        history30d: generateZaiDailyHistory(30),
        totalTokens1d,
        totalTokens7d,
        totalTokens30d,
        estimatedCost1d: calcMockEstimatedCost(totalTokens1d),
        estimatedCost7d: calcMockEstimatedCost(totalTokens7d),
        estimatedCost30d: calcMockEstimatedCost(totalTokens30d),
        modelRates: calcMockModelRates(),
        mcpHistory1d: generateZaiHourlyMcpHistory(24),
        mcpHistory7d: generateZaiHourlyMcpHistory(168),
        mcpHistory30d: generateZaiDailyMcpHistory(30),
        modelHistory1d: generateZaiHourlyModelHistory(24),
        modelHistory7d: generateZaiHourlyModelHistory(168),
        modelHistory30d: generateZaiDailyModelHistory(30),
        performanceHistory7d: generatePerformanceHistory(7),
        performanceHistory15d: generatePerformanceHistory(15),
        performanceHistory30d: generatePerformanceHistory(30)
      }
    },

    minimax: {
      used: 0,
      total: 100,
      expiresAt: new Date(now + 4 * HOUR).toISOString(),
      details: {
        quotas: [
          {
            label: 'quota.minimaxDaily', used: 40, total: 100, usageRate: 40,
            resetAt: new Date(now + 4 * HOUR).toISOString(),
            startAt: new Date(now - 0 * HOUR).toISOString(),
            displayUnit: 'percent',
            limitType: 'MiniMax',
          },
          {
            label: 'quota.minimaxWeekly', used: 15, total: 100, usageRate: 15,
            resetAt: new Date(now + 5 * DAY).toISOString(),
            startAt: new Date(now - 2 * DAY).toISOString(),
            displayUnit: 'percent',
            limitType: 'MiniMax',
          },
          {
            label: 'quota.minimaxDaily', used: 0, total: 3, usageRate: 0,
            resetAt: new Date(now + 12 * HOUR).toISOString(),
            startAt: new Date(now - 12 * HOUR).toISOString(),
            displayUnit: 'count',
            limitType: 'Video',
          },
          {
            label: 'quota.minimaxWeekly', used: 0, total: 21, usageRate: 0,
            resetAt: new Date(now + 5 * DAY).toISOString(),
            startAt: new Date(now - 2 * DAY).toISOString(),
            displayUnit: 'count',
            limitType: 'Video',
          },
        ],
      },
    },

    deepseek: {
      used: 0,
      total: 50,
      expiresAt: '',
      details: {
        quotas: [
          { label: 'quota.deepseekTotalBalance', used: 0, total: 50, usageRate: 0, resetAt: '', hideBar: true, labelParams: { amount: '50.00' } },
          { label: 'quota.deepseekGranted', used: 0, total: 30, usageRate: 0, resetAt: '', hideBar: true, labelParams: { amount: '30.00' } },
          { label: 'quota.deepseekToppedUp', used: 0, total: 20, usageRate: 0, resetAt: '', hideBar: true, labelParams: { amount: '20.00' } },
        ],
        modelHistory30d: generateMonthlyModelHistory(
          [
            { name: 'deepseek-chat', base: 52000 },
            { name: 'deepseek-reasoner', base: 31000 }
          ],
          true
        ),
        modelCostHistory30d: generateMonthlyCostHistory([
          { name: 'deepseek-chat', base: 52000, ratePerToken: 0.0000011 },
          { name: 'deepseek-reasoner', base: 31000, ratePerToken: 0.0000044 }
        ]),
        toolCallHistory30d: [
          { date: new Date(now - 6 * DAY).toISOString().slice(0, 10), tool: 'tool-search', count: 5 },
          { date: new Date(now - 6 * DAY).toISOString().slice(0, 10), tool: 'tool-fetch', count: 2 },
          { date: new Date(now - 3 * DAY).toISOString().slice(0, 10), tool: 'tool-search', count: 8 },
          { date: new Date(now - 3 * DAY).toISOString().slice(0, 10), tool: 'server-tool-search', count: 3 },
          { date: new Date(now - 1 * DAY).toISOString().slice(0, 10), tool: 'tool-fetch', count: 4 },
        ],
      },
    },

    mimo: {
      used: 3200,
      total: 10000,
      expiresAt: new Date(now + 12 * DAY).toISOString(),
      details: {
        balance: { total: '12.60', gift: '10.00', cash: '2.60', frozen: '0.00', currency: 'CNY' },
        quotas: [
          { label: 'quota.mimoMonthlyUsage', used: 3200, total: 10000, usageRate: 32, resetAt: new Date(now + 12 * DAY).toISOString() },
          { label: 'quota.mimoCompensation', used: 450, total: 2000, usageRate: 22.5, resetAt: new Date(now + 12 * DAY).toISOString() },
        ],
        modelHistory30d: generateMonthlyModelHistory([
          { name: 'mimo-v2.5-pro', base: 1800 },
          { name: 'mimo-v2.5', base: 4200 }
        ], true),
      },
    },

    kimi: {
      // Kimi Code：7 天主窗口 25/100 + 5 小时限速窗口 15/20，托盘取最紧张窗口（75%）
      used: 75,
      total: 100,
      expiresAt: new Date(now + 4 * DAY).toISOString(),
      details: {
        quotas: [
          { label: 'quota.kimiWeekly', used: 25, total: 100, usageRate: 25, resetAt: new Date(now + 4 * DAY).toISOString(), limitType: 'kimi-weekly' },
          { label: 'quota.kimiRateHours', labelParams: { n: 5 }, used: 15, total: 20, usageRate: 75, resetAt: new Date(now + 2 * HOUR).toISOString(), limitType: 'kimi-rate' },
        ],
      },
    },

    commandcode: {
      // Command Code：5 小时 62/100、周 41/100、30 天月度周期已过半（剩余 69.50 + 加购 10.00），套餐 Pro，托盘取最高已用率（62%）
      used: 62,
      total: 100,
      expiresAt: new Date(now + 2 * HOUR).toISOString(),
      level: 'Pro',
      details: {
        quotas: [
          { label: 'quota.commandcodeFiveHour', used: 62, total: 100, usageRate: 62, resetAt: new Date(now + 2 * HOUR).toISOString(), limitType: 'commandcode-5h' },
          { label: 'quota.commandcodeWeekly', used: 41, total: 100, usageRate: 41, resetAt: new Date(now + 3 * DAY).toISOString(), limitType: 'commandcode-weekly' },
          { label: 'quota.commandcodeMonthly', labelParams: { usedCredits: '40.50', totalCredits: '110.00' }, used: 40.5, total: 110, usageRate: (40.5 / 110) * 100, resetAt: new Date(now + 15 * DAY).toISOString(), limitType: 'commandcode-monthly' },
        ],
        balance: { total: '79.50', gift: '69.50', cash: '10.00', frozen: '0.00', currency: 'USD' },
        subscription: {
          plan: 'Pro',
          status: 'active',
          currentRenewTime: mockDateKey(15),
          nextRenewTime: mockDateKey(-15),
          autoRenew: true,
          actualPrice: 0,
          renewPrice: 0,
          billingCycle: '',
        },
      },
    },

    codex: {
      used: 65,
      total: 100,
      expiresAt: new Date(now + 2 * HOUR).toISOString(),
      level: 'Plus',
      details: {
        limitReached: false,
        codexOrgName: undefined,
        quotas: [
          { label: 'quota.codexSessionWindow', labelParams: { n: 5 }, used: 65, total: 100, usageRate: 65, resetAt: new Date(now + 2 * HOUR).toISOString(), limitType: 'codex' },
          { label: 'quota.codexWeeklyWindow', used: 35, total: 100, usageRate: 35, resetAt: new Date(now + 18 * HOUR).toISOString(), limitType: 'codex' },
          { label: 'quota.codexSparkSession', labelParams: { n: 5 }, used: 45, total: 100, usageRate: 45, resetAt: new Date(now + 3 * HOUR).toISOString(), limitType: 'codex-spark' },
          { label: 'quota.codexSparkWeekly', used: 25, total: 100, usageRate: 25, resetAt: new Date(now + 2 * DAY).toISOString(), limitType: 'codex-spark' },
          { label: 'quota.codexExtraLimit', labelParams: { name: 'gpt-5.2-codex' }, used: 30, total: 100, usageRate: 30, resetAt: new Date(now + 5 * HOUR).toISOString(), limitType: 'codex-extra' },
          { label: 'quota.codexCodeReview', used: 20, total: 100, usageRate: 20, resetAt: new Date(now + 3 * HOUR).toISOString(), limitType: 'codex-review' },
          { label: 'quota.codexCredits', used: 12.50, total: 0, usageRate: 0, resetAt: '', hideBar: true, currency: 'USD', limitType: 'codex-credits' },
          { label: 'quota.codexSubscriptionUntil', used: 0, total: 0, usageRate: 0, resetAt: '2026-12-15T00:00:00Z', hideBar: true, limitType: 'codex-subscription' },
          { label: 'quota.codexResetCredits', used: 2, total: 0, usageRate: 0, resetAt: new Date(now + 5 * DAY).toISOString(), hideBar: true, displayUnit: 'count', limitType: 'codex-reset-credits' },
        ],
        codexStats: {
          todayTokens: 86200,
          yesterdayTokens: 143800,
          last30dTokens: 2400000,
          lifetimeTokens: 18600000,
          peakDailyTokens: 512000,
          currentStreakDays: 12,
          longestStreakDays: 48,
        },
      },
    },

    'opencode-go': {
      used: 42,
      total: 100,
      expiresAt: new Date(now + 3 * HOUR).toISOString(),
      level: undefined,
      details: {
        quotas: [
          { label: 'quota.opencodeGo5h', used: 42, total: 100, usageRate: 42, resetAt: new Date(now + 3 * HOUR).toISOString(), limitType: '5h' },
          { label: 'quota.opencodeGoWeekly', used: 28, total: 100, usageRate: 28, resetAt: new Date(now + 4 * DAY).toISOString(), limitType: 'weekly' },
          { label: 'quota.opencodeGoMonthly', used: 15, total: 100, usageRate: 15, resetAt: new Date(now + 20 * DAY).toISOString(), limitType: 'monthly' },
        ],
      },
    },

    qoder: {
      // 合并主额度 + 共享额度后的单一数字（协议文档 §7.3：120.5+10 / 500+100 = 21.75%）
      used: 130.5,
      total: 600,
      expiresAt: '',
      details: {
        qoderRemaining: 469.5,
        qoderUnit: 'credits',
        qoderCreditsTrend: generateMockQoderTrend(),
        qoderCreditsHeatmap: generateMockQoderHeatmap(),
        quotas: [
          { label: 'quota.qoderCredits', used: 130.5, total: 600, usageRate: 21.75, resetAt: new Date(now + 20 * DAY).toISOString(), limitType: 'qoder' },
        ],
      },
    },

    stepfun: {
      // 积分型套餐示例：「Credit 用量」总卡直接取 subscription_credit_left_rate + 官方样式加油包桶，
      // 含余额与按小时×模型用量历史
      used: 2.25,
      total: 100,
      expiresAt: new Date(now + 44 * DAY).toISOString(),
      level: 'Plus',
      details: {
        quotas: [
          // 总卡：subscription_credit_left_rate = 0.9775 → 剩余 97.75%（官方页同款字段，不合并桶）
          { label: 'quota.stepfunCredits', used: 2.25, total: 100, usageRate: 2.25, resetAt: new Date(now + 30 * DAY).toISOString(), displayUnit: 'percent', limitType: 'stepfun-credits' },
        ],
        // 加油包桶（官方只展示 TYPE_TOPUP）：200M 剩 25%，独立 30 天有效期
        stepfunTopupBuckets: [
          { total: 200000000, residual: 50000000, expireAt: new Date(now + 29 * DAY + 11 * HOUR).toISOString() },
        ],
        // 订阅桶绝对量（Credit 总卡左下角具体用量）：1,564,025,076 / 1,600,000,000 = 剩余 97.75%
        stepfunCreditAmounts: { total: 1600000000, residual: 1564025076 },
        subscription: {
          plan: 'Plus',
          status: 'VALID',
          currentRenewTime: new Date(now - 16 * DAY).toISOString().slice(0, 10),
          nextRenewTime: new Date(now + 44 * DAY).toISOString().slice(0, 10),
          autoRenew: false,
          actualPrice: 99,
          renewPrice: 99,
          billingCycle: 'monthly',
        },
        balance: {
          total: '15.00',
          gift: '15.00',
          cash: '0.00',
          frozen: '0.00',
          currency: 'CNY',
        },
        history7d: generateStepfunHourlyHistory(7),
        modelHistory7d: generateStepfunModelHistory(7),
      },
    },

    qwen: {
      // 百炼 Token Plan（Standard：5h 3000 / 月 80000 Credits），网关返回已用比例 + 重置时间
      used: 13.46,
      total: 100,
      expiresAt: new Date(now + 29 * DAY).toISOString(),
      level: 'Standard',
      details: {
        quotas: [
          { label: 'quota.qwenMonthly', labelParams: { usedCredits: 10765, totalCredits: 80000 }, used: 13.46, total: 100, usageRate: 13.46, resetAt: new Date(now + 29 * DAY).toISOString(), limitType: 'monthly', displayUnit: 'percent' },
        ],
        qwenSubscription: {
          specCode: 'standard',
          status: 'VALID',
          startAt: new Date(now - DAY).toISOString(),
          endAt: new Date(now + 29 * DAY).toISOString(),
          remainingDays: 29,
          autoRenew: false,
        },
      },
    },

    // OpenRouter：Key 卡平铺结构，mock 覆盖全部场景（账户卡余额取自第一个场景）
    openrouter: [
      // 场景 1：正常在用——限额 25% + 每日重置 + 未来有效期
      {
        used: 2.5,
        total: 10,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterBalance', labelParams: { amount: '51.50', credits: '200.00', usage: '148.50' }, used: 51.5, total: 51.5, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-balance', currency: 'USD' },
            { label: 'quota.openrouterKeyLimit', labelParams: { used: '2.50', total: '10.00', reset: 'daily' }, used: 2.5, total: 10, usageRate: 25, resetAt: '', limitType: 'openrouter-key-limit', currency: 'USD' },
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '1.20' }, used: 1.2, total: 1.2, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '2.10' }, used: 2.1, total: 2.1, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '8.40' }, used: 8.4, total: 8.4, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
            { label: 'quota.openrouterKeyExpiry', used: 0, total: 0, usageRate: 0, resetAt: new Date(now + 7 * DAY).toISOString(), hideBar: true, limitType: 'openrouter-expiry' },
          ],
        },
      },
      // 场景 2：长期限额——90% 高用量，无重置期、无有效期
      {
        used: 45,
        total: 50,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterKeyLimit', labelParams: { used: '45.00', total: '50.00', reset: '' }, used: 45, total: 50, usageRate: 90, resetAt: '', limitType: 'openrouter-key-limit', currency: 'USD' },
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '3.80' }, used: 3.8, total: 3.8, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '22.50' }, used: 22.5, total: 22.5, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '45.00' }, used: 45, total: 45, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
          ],
        },
      },
      // 场景 3：已过期——有效期是过去时间，仍返回历史数据
      {
        used: 3,
        total: 10,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterKeyLimit', labelParams: { used: '3.00', total: '10.00', reset: '' }, used: 3, total: 10, usageRate: 30, resetAt: '', limitType: 'openrouter-key-limit', currency: 'USD' },
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '0.90' }, used: 0.9, total: 0.9, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '3.00' }, used: 3, total: 3, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
            { label: 'quota.openrouterKeyExpiry', used: 0, total: 0, usageRate: 0, resetAt: new Date(now - 6 * DAY).toISOString(), hideBar: true, limitType: 'openrouter-expiry' },
          ],
        },
      },
      // 场景 4：限额耗尽——100%，每日重置后恢复
      {
        used: 10,
        total: 10,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterKeyLimit', labelParams: { used: '10.00', total: '10.00', reset: 'daily' }, used: 10, total: 10, usageRate: 100, resetAt: '', limitType: 'openrouter-key-limit', currency: 'USD' },
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '6.20' }, used: 6.2, total: 6.2, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '10.00' }, used: 10, total: 10, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '10.00' }, used: 10, total: 10, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
            { label: 'quota.openrouterKeyExpiry', used: 0, total: 0, usageRate: 0, resetAt: new Date(now + 20 * DAY).toISOString(), hideBar: true, limitType: 'openrouter-expiry' },
          ],
        },
      },
      // 场景 5：全新未使用——0%，消费全零
      {
        used: 0,
        total: 10,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterKeyLimit', labelParams: { used: '0.00', total: '10.00', reset: 'daily' }, used: 0, total: 10, usageRate: 0, resetAt: '', limitType: 'openrouter-key-limit', currency: 'USD' },
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
          ],
        },
      },
      // 场景 6：未设置限额——无 limit 项，仅消费
      {
        used: 0,
        total: 0,
        expiresAt: '',
        details: {
          quotas: [
            { label: 'quota.openrouterDailyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-daily', currency: 'USD' },
            { label: 'quota.openrouterWeeklyUsage', labelParams: { amount: '0.00' }, used: 0, total: 0, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-weekly', currency: 'USD' },
            { label: 'quota.openrouterMonthlyUsage', labelParams: { amount: '0.35' }, used: 0.35, total: 0.35, usageRate: 0, resetAt: '', hideBar: true, limitType: 'openrouter-monthly', currency: 'USD' },
          ],
        },
      },
      // 场景 7：无效 Key——HTTP 401
      {
        used: 0,
        total: 100,
        expiresAt: '',
        error: '[OpenRouter] HTTP 401 (/api/v1/key): invalid api key',
        details: {},
      },
    ],
  };
}
