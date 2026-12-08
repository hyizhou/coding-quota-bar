/**
 * 单个账户配置
 */
export interface AccountConfig {
  id: string;       // 稳定随机 ID，创建时生成
  enabled: boolean;
  apiKey: string;
  label: string;    // 用户自定义备注，如 "工作号"
  budget?: number;  // 用户自定义总额度（元），用于纯余额服务商
  authMode?: 'apikey' | 'weblogin';  // 认证模式，默认 apikey
  webToken?: string;                  // 加密的网页 session token（weblogin 模式）
  webUserAgent?: string;              // 登录时的浏览器 User-Agent，用于 API 请求伪装
  mimoLoggedIn?: boolean;             // MiMo 网页登录状态（Cookie 认证，无需 webToken）
  qoderCookieSource?: 'session' | 'manual'; // Qoder 凭据来源：弹窗登录会话 / 手动粘贴捕获（默认 session）
  qoderSite?: 'international' | 'china';    // Qoder 站点（账号不互通，默认 international）
  qoderLoggedIn?: boolean;                  // Qoder 网页登录状态（Cookie 认证，无需 webToken）
  stepfunCookieSource?: 'session' | 'manual'; // StepFun 凭据来源：弹窗登录会话 / 手动粘贴 Oasis-Token（默认 session）
  stepfunLoggedIn?: boolean;                  // StepFun 网页登录状态（Cookie 认证，session 模式无需 webToken）
  commandcodeLoggedIn?: boolean;              // Command Code 网页登录状态（Cookie 认证，无需 webToken）
  region?: 'cn' | 'global';                   // 站点区域（智谱/阶跃/千问区分国内与海外站，账号互不相通，默认 cn）
}

/**
 * Provider 类型配置（支持多账户）
 */
export interface ProviderTypeConfig {
  accounts: AccountConfig[];
  /** 智谱独有：新获得重置包时弹系统通知提醒（所有账户共用），缺省开启 */
  notifyNewResetPackage?: boolean;
}

/**
 * Provider 配置接口（向后兼容，同时供 Provider 实例使用）
 */
export interface ProviderConfig {
  enabled: boolean;
  apiKey: string;
  _baseUrl?: string;
  authMode?: 'apikey' | 'weblogin';
  webToken?: string;
  webUserAgent?: string;
  accountId?: string;
  qoderCookieSource?: 'session' | 'manual';
  qoderSite?: 'international' | 'china';
  stepfunCookieSource?: 'session' | 'manual';
  region?: 'cn' | 'global';
  [key: string]: unknown;
}

/**
 * 单个额度项（如 5小时窗口、MCP额度）
 */
export interface QuotaItem {
  label: string;         // i18n key，如 "quota.tokensLimit"
  labelParams?: Record<string, string | number>;  // 翻译参数
  used: number;          // 已用量
  total: number;         // 总量
  usageRate: number;     // 使用率 0-100
  resetAt: string;       // 重置时间 ISO 8601
  startAt?: string;      // 周期开始时间 ISO 8601
  limitType?: string;    // 限制类型标识，如 "tokens"、"mcp"
  hideBar?: boolean;     // 为 true 时不显示进度条，仅显示文本
  displayUnit?: 'percent' | 'count'; // 显示单位：百分比或次数
  currency?: string;     // ISO 币种代码，如 "CNY"、"USD"
}

/**
 * 历史统计记录
 */
export interface UsageRecord {
  date: string;          // 'YYYY-MM-DD' (日级别) 或 'YYYY-MM-DDTHH' (小时级别)
  used: number;          // 用量
}

/**
 * Codex 使用统计（profiles 接口，日级 Token 用量）
 */
export interface CodexUsageStats {
  todayTokens: number;
  yesterdayTokens: number;
  last30dTokens: number;
  lifetimeTokens?: number;
  peakDailyTokens?: number;
  currentStreakDays?: number;
  longestStreakDays?: number;
}

/**
 * MCP 工具调用历史记录
 */
export interface McpUsageRecord {
  date: string;          // 'YYYY-MM-DD' (日级别) 或 'YYYY-MM-DDTHH' (小时级别)
  search: number;        // 联网搜索次数
  webRead: number;       // 网页阅读次数
  zread: number;         // ZRead 次数
}

/**
 * 智谱每日用量历史（credit-usage/activity 接口）
 */
export interface ZaiDailyUsageItem {
  date: string;          // 'YYYY-MM-DD'
  totalTokens: number;   // 当日 Token 消耗
  totalCredits: number;  // 当日 Credits 消耗（Coding Plan 实测恒为 0）
  mcpCalls: number;      // 当日 MCP 调用次数
}

export interface ZaiUsageActivitySummary {
  totalTokens: number;             // 区间总 Token
  peakDailyTokens: number;         // 单日峰值 Token
  peakDailyTokensDate: string;     // 峰值日期 'YYYY-MM-DD'
  totalUsageDurationMs: number;    // 总使用时长（毫秒）
  currentStreakDays: number;       // 当前连续使用天数
  longestStreakDays: number;       // 最长连续使用天数
}

export interface ZaiUsageStats {
  summary: ZaiUsageActivitySummary | null;
  series: ZaiDailyUsageItem[];
  error?: string;
}

/**
 * Qoder Credits 日趋势点（账户用量页 daily-trend 接口）
 */
export interface QoderCreditsTrendPoint {
  date: string;              // 'YYYY-MM-DD'
  credits: number;           // 当日实际消耗 Credits
  referenceCost: number;     // 参考费用
  messageCount: number;      // 消息数
}

export interface QoderCreditsTrend {
  points: QoderCreditsTrendPoint[];
  total: number;
  peak: number;
  peakDate: string;
  avgCreditsPerSession: number;
  avgCreditsPerConversation: number;
}

/**
 * Qoder Credits 年度热力图（账户用量页 credits-heatmap 接口）
 */
export interface QoderCreditsHeatmapItem {
  date: string;              // 'YYYY-MM-DD'
  value: number;             // 当日消耗 Credits
}

export interface QoderCreditsHeatmap {
  year: number;
  unit: string;
  levels: number[];
  items: QoderCreditsHeatmapItem[];
  total: number;
}

/**
 * StepFun 加油包桶（官方前端只展示 type=2 TYPE_TOPUP 的桶）
 */
export interface StepFunTopupBucket {
  total: number;       // 桶总量
  residual: number;    // 桶剩余量
  expireAt: string;    // 过期时间 ISO 8601
}

/**
 * StepFun 订阅桶绝对量（Credit 总卡显示具体用量数值）
 */
export interface StepFunCreditAmounts {
  total: number;       // 订阅桶总量
  residual: number;    // 订阅桶剩余量
}

/**
 * 千问 / 百炼 Token Plan 订阅信息（控制台网关 tokenplan/personal/api/v2/subscription）
 */
export interface QwenSubscription {
  specCode: string;        // 套餐规格，如 lite / essential / standard / pro
  status: string;          // 订阅状态，如 "VALID"
  startAt: string;         // 订阅开始时间 ISO 8601
  endAt: string;           // 订阅到期时间 ISO 8601
  remainingDays?: number;  // 剩余天数
  autoRenew: boolean;      // 是否自动续费
}

/**
 * 分模型 Token 使用历史记录
 */
export interface ModelTokenRecord {
  date: string;
  model: string;
  used: number;
  requests?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  responseTokens?: number;
}

/**
 * 分模型每日费用记录
 */
export interface ModelCostRecord {
  date: string;
  model: string;
  cost: number;
}

/**
 * DeepSeek 工具调用历史记录（function_series，日级次数）
 */
export interface ToolCallRecord {
  date: string;
  tool: string;      // tool-search / tool-fetch / server-tool-search 等
  count: number;     // FUNCTION_CALL 次数
}

/**
 * 模型性能历史记录（单日数据点）
 */
export interface PerformanceRecord {
  date: string;              // 'YYYY-MM-DD'
  liteDecodeSpeed: number;   // tokens/s
  proMaxDecodeSpeed: number; // tokens/s
  liteSuccessRate: number;   // 0~1
  proMaxSuccessRate: number; // 0~1
}

/**
 * 订阅信息
 */
export interface SubscriptionInfo {
  plan: string;             // 套餐标识，如 "V1 PRO"、"V3 PRO"（代际 + 等级）
  status: string;           // 订阅状态，如 "VALID"
  currentRenewTime: string;  // 当前订阅日期
  nextRenewTime: string;    // 下次续费日期
  autoRenew: boolean;       // 是否自动续费
  actualPrice: number;      // 实付价格（元）
  renewPrice: number;       // 续费价格（元）
  billingCycle: string;     // 计费周期，如 "annually"
}

/**
 * 单个可用重置包记录
 */
export interface ResetPackageItem {
  recordId: number;       // 服务端记录 ID
  expireAt: string;       // 过期时间 ISO 8601
}

/**
 * 单类重置包（充值卡）统计
 */
export interface ResetPackageSummary {
  count: number;              // 可用数量（available === true）
  earliestExpireAt?: string;  // 可用卡中最早过期时间 ISO 8601
  items?: ResetPackageItem[]; // 可用包明细（仅含记录 ID 与过期时间均有效的条目）
}

/**
 * 重置包统计（5小时 / 周两类相互独立）
 */
export interface ResetPackages {
  fiveHour: ResetPackageSummary;
  week: ResetPackageSummary;
}

/**
 * 用量查询结果
 */
export interface UsageResult {
  used: number;          // 已用 token 数（兼容旧逻辑）
  total: number;         // 总量
  expiresAt: string;     // 到期时间 ISO 8601
  level?: string;        // 套餐等级，如 "lite"、"pro"、"max"；智谱为代际组合 "V1 PRO"、"V3 PRO"
  error?: string;        // 错误信息（如 key 无效、网络异常等）
  noQuota?: boolean;     // 服务端明确返回无额度（如 Qoder 无套餐账户），托盘按 0% 剩余计算
  details?: {
    quotas?: QuotaItem[];                // 多个额度项
    usageHistory?: UsageRecord[];        // 历史统计
    subscription?: SubscriptionInfo;     // 订阅信息
    resetPackages?: ResetPackages;       // 重置包（充值卡）统计
    codexStats?: CodexUsageStats;        // Codex 使用统计
    [key: string]: unknown;
  };
}

/**
 * Provider 插件接口
 */
export interface Provider {
  name: string;
  fetchUsage(config: ProviderConfig): Promise<UsageResult>;
}

/**
 * 更新检查结果（仅保留在会话内存中）
 */
export interface UpdateInfo {
  version: string;
  downloaded: boolean;
}

/**
 * 主进程统一管理的更新状态
 */
export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'noUpdate' | 'error';

export interface UpdateStatus {
  phase: UpdatePhase;
  version?: string;
  progress?: number; // 0-100 下载进度
}

/**
 * 应用配置
 */
export type TrayDisplayRule = 'lowest' | 'highest' | 'off' | string; // string = compound key "providerType:accountId"

/**
 * 窗口固定状态（header 固定按钮三态）
 */
export type WindowPinMode = 'unpinned' | 'pinned-top' | 'pinned-desktop';

export interface AppConfig {
  refreshInterval: number;
  providers: Record<string, ProviderTypeConfig>;
  display: {
    colorThresholds: {
      green: number;
      yellow: number;
    };
  };
  autoStart: boolean;
  popupTrigger?: 'hover' | 'click';
  memorySavingMode?: boolean;
  showEstimatedCost?: boolean;
  language?: string;
  theme?: 'light' | 'dark' | 'auto';
  trayDisplayRule?: TrayDisplayRule;
  autoCheckUpdate?: boolean;
  popupPosition?: { x: number; y: number };
  popupSize?: { width: number; height: number };
  rememberPopupPosition?: boolean;
}

/**
 * 显示颜色
 */
export type DisplayColor = 'green' | 'yellow' | 'red';

/**
 * API 接口格式
 */
export type ApiFormat = 'openai' | 'anthropic';

/**
 * 并发测试配置
 */
export interface ConcurrencyTestConfig {
  providerKey: string;
  model: string;
  concurrency: number;
  apiFormat: ApiFormat;
}

/**
 * 单个并发请求的指标
 */
export interface RequestMetrics {
  success: boolean;
  ttftMs: number;
  totalMs: number;
  tokensPerSec: number;
  tokenCount: number;
  error?: string;
}

/**
 * 并发测试结果
 */
export interface ConcurrencyTestResult {
  id: string;
  providerKey: string;
  model: string;
  concurrency: number;
  successCount: number;
  failCount: number;
  totalTimeMs: number;
  timestamp: string;
  errors: string[];
  avgTtftMs: number;
  avgTokensPerSec: number;
  minTtftMs: number;
  maxTtftMs: number;
  avgTotalMs: number;
  requestDetails?: RequestMetrics[];
}

/**
 * 智谱 Coding Plan 可用模型
 */
export const ZAI_CODING_MODELS = [
  'GLM-5.1',
  'GLM-5-Turbo',
  'GLM-5v-Turbo',
  'GLM-4.7',
  'GLM-4.5-Air',
] as const;

/**
 * DeepSeek 服务组件当前状态
 */
export type ComponentStatus = 'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage';
export type DayStatus = 'operational' | 'degraded' | 'outage' | 'maintenance';

export interface DeepSeekServiceComponent {
  id: string;
  name: string;
  status: ComponentStatus;
  days: DayStatus[];
  uptime: number;  // 90-day uptime percentage, e.g. 99.95
}

/**
 * 智谱单模型定价（元/百万token，cache 为缓存命中价）
 */
export interface ModelPricing {
  cache: number;
  input: number;
  output: number;
  tier?: string;
  note?: string;
}

/**
 * 智谱定价表：models 键序即"最新在前"的模型清单顺序，tokenRatio 为费用估算的 96/3/1 加权比例
 */
export interface ZaiPricingTable {
  models: Record<string, ModelPricing>;
  tokenRatio: { cache: number; input: number; output: number };
}

/**
 * 生成账户 ID（8 位随机 hex）
 */
export function generateAccountId(): string {
  return Math.random().toString(16).slice(2, 10);
}
