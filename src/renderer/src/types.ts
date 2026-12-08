/**
 * Renderer 进程共享类型定义
 */
import type { CodexUsageStats, QoderCreditsHeatmap, QoderCreditsTrend, QwenSubscription, ResetPackages, ResetPackageSummary, StepFunCreditAmounts, StepFunTopupBucket, TrayDisplayRule, WindowPinMode, ZaiDailyUsageItem, ZaiPricingTable, ZaiUsageActivitySummary, ZaiUsageStats } from '@/shared/types'

export type { WindowPinMode }
export type { ZaiDailyUsageItem }
export type { ZaiPricingTable }
export type { ZaiUsageActivitySummary }
export type { ZaiUsageStats }
export type { ResetPackages, ResetPackageSummary }
export type { CodexUsageStats }
export type { QoderCreditsHeatmap, QoderCreditsTrend }
export type { StepFunCreditAmounts, StepFunTopupBucket }
export type { QwenSubscription }

export interface SubscriptionInfo {
  plan: string
  status: string
  currentRenewTime: string
  nextRenewTime: string
  autoRenew: boolean
  actualPrice: number
  renewPrice: number
  billingCycle: string
}

export interface QuotaItem {
  label: string
  labelParams?: Record<string, string | number>
  used: number
  total: number
  usageRate: number    // 使用率 0-100
  resetAt: string      // 重置时间
  startAt?: string     // 周期开始时间
  color: 'green' | 'yellow' | 'red'
  limitType?: string   // 限制类型标识，如 "tokens"、"mcp"
  hideBar?: boolean    // 为 true 时不显示进度条，仅显示文本
  displayUnit?: 'percent' | 'count' // 显示单位：百分比或次数
  currency?: string    // ISO 币种代码
}

export interface UsageRecord {
  date: string    // 'YYYY-MM-DD' (日级别) 或 'YYYY-MM-DDTHH' (小时级别)
  used: number
}

export interface McpUsageRecord {
  date: string
  search: number
  webRead: number
  zread: number
}

export interface ModelTokenRecord {
  date: string
  model: string
  used: number
  requests?: number
  cacheHitTokens?: number
  cacheMissTokens?: number
  responseTokens?: number
}

export interface ModelCostRecord {
  date: string
  model: string
  cost: number
}

export interface ToolCallRecord {
  date: string
  tool: string
  count: number
}

export interface PerformanceRecord {
  date: string
  liteDecodeSpeed: number
  proMaxDecodeSpeed: number
  liteSuccessRate: number
  proMaxSuccessRate: number
}

/**
 * 单个账户的用量数据
 */
export interface AccountUsageData {
  id: string
  label?: string
  level?: string
  currency?: string
  subscription?: SubscriptionInfo
  resetPackages?: ResetPackages
  error?: string
  /** 数据未到（新开账户/首次刷新未完成）：显示加载中占位 */
  loading?: boolean
  quotas: QuotaItem[]
  history1d: UsageRecord[]
  history7d: UsageRecord[]
  history30d: UsageRecord[]
  totalTokens1d: number
  totalTokens7d: number
  totalTokens30d: number
  estimatedCost1d: number
  estimatedCost7d: number
  estimatedCost30d: number
  modelRates?: Record<string, number>
  mcpHistory1d: McpUsageRecord[]
  mcpHistory7d: McpUsageRecord[]
  mcpHistory30d: McpUsageRecord[]
  modelHistory1d: ModelTokenRecord[]
  modelHistory7d: ModelTokenRecord[]
  modelHistory30d: ModelTokenRecord[]
  modelCostHistory30d: ModelCostRecord[]
  toolCallHistory30d: ToolCallRecord[]
  performanceHistory7d: PerformanceRecord[]
  performanceHistory15d: PerformanceRecord[]
  performanceHistory30d: PerformanceRecord[]
  serviceStatus?: DeepSeekServiceComponent[]
  balance?: { total: string; gift: string; cash: string; frozen: string; currency: string }
  limitReached?: boolean
  codexOrgName?: string
  codexStats?: CodexUsageStats
  qoderRemaining?: number
  qoderUnit?: string
  qoderCreditsTrend?: QoderCreditsTrend
  qoderCreditsHeatmap?: QoderCreditsHeatmap
  stepfunTopupBuckets?: StepFunTopupBucket[]
  stepfunCreditAmounts?: StepFunCreditAmounts
  qwenSubscription?: QwenSubscription
}

/**
 * Provider 用量数据（含多账户）
 */
export interface ProviderUsageData {
  key: string
  name: string
  websiteUrl?: string
  accounts: AccountUsageData[]
}

export interface UsageState {
  providers: ProviderUsageData[]
  lastUpdate: string
  overallPercent: number
}

export interface AccountConfig {
  id: string
  enabled: boolean
  apiKey: string
  label: string
  budget?: number
  authMode?: 'apikey' | 'weblogin'
  webToken?: string
  hasWebToken?: boolean
  qoderCookieSource?: 'session' | 'manual'
  qoderSite?: 'international' | 'china'
  qoderLoggedIn?: boolean
  stepfunCookieSource?: 'session' | 'manual'
  stepfunLoggedIn?: boolean
  commandcodeLoggedIn?: boolean
  region?: 'cn' | 'global'
}

export interface ProviderTypeConfig {
  accounts: AccountConfig[]
  /** 智谱独有：新获得重置包时弹系统通知提醒（所有账户共用），缺省开启 */
  notifyNewResetPackage?: boolean
}

export type ComponentStatus = 'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage'
export type DayStatus = 'operational' | 'degraded' | 'outage' | 'maintenance'

export interface DeepSeekServiceComponent {
  id: string
  name: string
  status: ComponentStatus
  days: DayStatus[]
  uptime: number
}

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'noUpdate' | 'error'

export interface UpdateStatus {
  phase: UpdatePhase
  version?: string
  progress?: number
}

export interface AppConfig {
  refreshInterval: number
  providers: Record<string, ProviderTypeConfig>
  display: {
    colorThresholds: {
      green: number
      yellow: number
    }
  }
  autoStart: boolean
  popupTrigger?: 'hover' | 'click'
  memorySavingMode?: boolean
  showEstimatedCost?: boolean
  language?: string
  theme?: 'light' | 'dark' | 'auto'
  trayDisplayRule?: TrayDisplayRule
  autoCheckUpdate?: boolean
  updateStatus?: UpdateStatus
  popupPosition?: { x: number; y: number }
  popupSize?: { width: number; height: number }
  rememberPopupPosition?: boolean
}

export type ApiFormat = 'openai' | 'anthropic'

export interface ConcurrencyTestConfig {
  providerKey: string
  model: string
  concurrency: number
  apiFormat: ApiFormat
}

export interface RequestMetrics {
  success: boolean
  ttftMs: number
  totalMs: number
  tokensPerSec: number
  tokenCount: number
  error?: string
}

export interface ConcurrencyTestResult {
  id: string
  providerKey: string
  model: string
  concurrency: number
  successCount: number
  failCount: number
  totalTimeMs: number
  timestamp: string
  errors: string[]
  avgTtftMs: number
  avgTokensPerSec: number
  minTtftMs: number
  maxTtftMs: number
  avgTotalMs: number
  requestDetails?: RequestMetrics[]
}

export interface ConcurrencyTestProgress {
  index: number
  total: number
  success: boolean
  ttftMs: number
  totalMs: number
  tokenCount: number
  tokensPerSec: number
  error?: string
}

export interface ConcurrencyTestStreamInfo {
  index: number
  text: string
}

export interface ConcurrencyTestFirstContentInfo {
  index: number
  total: number
}

export interface ProviderConnectionTestResult {
  ok: boolean
  error?: string
  latencyMs: number
  sample?: { used: number; total: number; level: string }
}

export interface ElectronAPI {
  getDevMode: () => Promise<boolean>
  getUsageData: () => Promise<UsageState | null>
  refreshUsage: () => Promise<UsageState | null>
  getConfig: () => Promise<AppConfig | null>
  updateConfig: (updates: unknown) => Promise<AppConfig | null>
  getAvailableProviders: () => Promise<string[]>
  onShowSettings: (callback: (options?: { checkUpdate?: boolean }) => void) => () => void
  onUsageDataUpdated: (callback: (data: UsageState) => void) => () => void
  notifyHoverState: (hovering: boolean) => void
  checkForUpdate: () => Promise<void>
  downloadUpdate: () => Promise<void>
  onUpdateStatusChanged: (callback: (status: UpdateStatus) => void) => () => void
  quitAndInstall: () => Promise<void>
  onTriggerCheckUpdate: (callback: () => void) => () => void
  openExternal: (url: string) => Promise<void>
  showPopup: () => void
  setWindowPinned: (mode: WindowPinMode) => void
  getWindowPinned: () => Promise<WindowPinMode>
  onWindowPinnedState: (callback: (mode: WindowPinMode) => void) => () => void
  getAppVersion: () => Promise<string>
  getBuildInfo: () => Promise<{ version: string; storeBuild: boolean }>
  concurrencyTestStart: (config: ConcurrencyTestConfig) => Promise<ConcurrencyTestResult>
  concurrencyTestGetHistory: (providerKey: string) => Promise<ConcurrencyTestResult[]>
  concurrencyTestDelete: (providerKey: string, id: string) => Promise<void>
  testProviderConnection: (params: {
    providerKey: string
    accountId?: string
    apiKey?: string
    authMode?: 'apikey' | 'weblogin'
    webToken?: string
    webUserAgent?: string
    qoderCookieSource?: 'session' | 'manual'
    qoderSite?: 'international' | 'china'
    stepfunCookieSource?: 'session' | 'manual'
    region?: 'cn' | 'global'
  }) => Promise<ProviderConnectionTestResult>
  onConcurrencyTestProgress: (callback: (progress: ConcurrencyTestProgress) => void) => () => void
  onConcurrencyTestStream: (callback: (info: ConcurrencyTestStreamInfo) => void) => () => void
  onConcurrencyTestFirstContent: (callback: (info: ConcurrencyTestFirstContentInfo) => void) => () => void
  deepseekWebLogin: (accountId: string) => Promise<{ success: boolean; error?: string }>
  deepseekWebLogout: (accountId: string) => Promise<void>
  onDeepseekWebLoginSuccess: (callback: (accountId: string) => void) => () => void
  deepseekFetchMonthUsage: (accountId: string, year: number, month: number) => Promise<{ tokens: ModelTokenRecord[]; costs: ModelCostRecord[]; toolCalls: ToolCallRecord[] }>
  mimoWebLogin: (accountId: string) => Promise<{ success: boolean; error?: string }>
  mimoWebLogout: (accountId: string) => Promise<void>
  onMimoWebLoginSuccess: (callback: (accountId: string) => void) => () => void
  mimoFetchMonthUsage: (accountId: string, year: number, month: number) => Promise<ModelTokenRecord[]>
  qoderWebLogin: (accountId: string, site: string) => Promise<{ success: boolean; error?: string }>
  qoderWebLogout: (accountId: string) => Promise<void>
  onQoderLoginSuccess: (callback: (accountId: string) => void) => () => void
  qoderParseManual: (text: string) => Promise<{ ok: boolean; site?: string; cookieCount?: number; error?: string }>
  stepfunWebLogin: (accountId: string, region: string) => Promise<{ success: boolean; error?: string }>
  stepfunWebLogout: (accountId: string) => Promise<void>
  onStepfunWebLoginSuccess: (callback: (accountId: string) => void) => () => void
  stepfunFetchUsageHistory: (accountId: string, days: 7 | 30) => Promise<ModelTokenRecord[]>
  qwenWebLogin: (accountId: string, region: string) => Promise<{ success: boolean; error?: string }>
  qwenWebLogout: (accountId: string) => Promise<void>
  onQwenWebLoginSuccess: (callback: (accountId: string) => void) => () => void
  commandcodeWebLogin: (accountId: string) => Promise<{ success: boolean; error?: string }>
  commandcodeWebLogout: (accountId: string) => Promise<void>
  onCommandcodeWebLoginSuccess: (callback: (accountId: string) => void) => () => void
  zaiFetchUsageStats: (accountId: string) => Promise<ZaiUsageStats>
  getZaiPricing: () => Promise<ZaiPricingTable>
  onZaiPricingUpdated: (callback: (pricing: ZaiPricingTable) => void) => () => void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
