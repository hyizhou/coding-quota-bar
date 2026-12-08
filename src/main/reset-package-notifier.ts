/**
 * 智谱重置包到账提醒：每次用量刷新后比对账户的重置包记录，发现新到的包时弹系统通知。
 * 基线只存内存：启动后首次拿到的数据只建立基线不提醒；刷新失败或数据缺失时不比较、不动基线。
 */
import { Notification } from 'electron';
import type { ConfigManager } from './config';
import type { AggregatedUsage } from './aggregator';
import { t } from './i18n';
import type { ProviderTypeConfig, ResetPackageSummary } from '../shared/types';

const ZHIPU = 'zhipu';
const PACKAGE_TYPES = ['fiveHour', 'week'] as const;
type PackageType = (typeof PACKAGE_TYPES)[number];

/** 一类重置包中新到的数量与其最早过期时间 */
interface Added {
  type: PackageType;
  count: number;
  earliestExpireAt?: string;
}

/** 各账户上一轮成功拿到的重置包，键为 "zhipu:accountId" */
const baselines = new Map<string, Record<PackageType, ResetPackageSummary>>();

let _getConfigManager: () => ConfigManager | null = () => null;

export function setResetPackageNotifierDeps(deps: {
  getConfigManager: () => ConfigManager | null;
}): void {
  _getConfigManager = deps.getConfigManager;
}

function zhipuConfig(): ProviderTypeConfig | undefined {
  const config = _getConfigManager()?.getConfig();
  return config?.providers[ZHIPU] as ProviderTypeConfig | undefined;
}

/** 智谱平台级开关，缺省开启 */
function isEnabled(): boolean {
  return zhipuConfig()?.notifyNewResetPackage !== false;
}

/**
 * 比对一类重置包，返回新到的包；没有新到返回 null。
 * 优先按记录 ID 识别（数量不变但「过期一个、新到一个」也能发现），
 * 服务端未返回记录 ID 时退回按数量增加判定
 */
export function findAdded(
  prev: ResetPackageSummary,
  next: ResetPackageSummary,
  type: PackageType,
): Added | null {
  // 上一轮有可用包却没有记录明细：无法按身份比对，只看数量
  const identityUsable = prev.count === 0 || (prev.items?.length ?? 0) > 0;
  const prevIds = new Set((prev.items ?? []).map(item => item.recordId));
  const fresh = identityUsable ? (next.items ?? []).filter(item => !prevIds.has(item.recordId)) : [];
  const count = Math.max(fresh.length, next.count - prev.count);
  if (count <= 0) return null;
  // 新到包的过期时间：有记录明细时取新到记录中最早的，否则退回该类最早到期时间
  const freshTimes = fresh.map(item => item.expireAt).sort();
  return { type, count, earliestExpireAt: freshTimes[0] ?? next.earliestExpireAt };
}

/**
 * 每次用量刷新后的入口：逐账户比对基线，有新到重置包时通知
 * （没有已加载 Provider 时调度器会传 null）
 */
export function handleUsageRefreshed(aggregated: AggregatedUsage | null): void {
  if (!aggregated) return;
  if (!isEnabled()) {
    // 关闭提醒：丢弃基线，重新开启后的下一次刷新按首次处理
    baselines.clear();
    return;
  }
  // 已不在结果中的账户（停用/删除）：基线随之丢弃
  for (const key of baselines.keys()) {
    if (!aggregated.results.has(key)) baselines.delete(key);
  }
  for (const [key, result] of aggregated.results) {
    if (!key.startsWith(`${ZHIPU}:`)) continue;
    // 刷新失败或重置包数据缺失：不比较、不动基线
    const packages = result.error ? undefined : result.details?.resetPackages;
    if (!packages) continue;
    const prev = baselines.get(key);
    baselines.set(key, packages);
    // 启动后首次拿到的数据只建立基线
    if (!prev) continue;
    const added = PACKAGE_TYPES
      .map(type => findAdded(prev[type], packages[type], type))
      .filter((item): item is Added => item !== null);
    if (added.length > 0) notify(key.slice(ZHIPU.length + 1), added);
  }
}

/** 账户配置变化（改 Key、换站点等）后丢弃基线，下一次拿到数据按首次处理 */
export function dropResetPackageBaselines(keys: Iterable<string>): void {
  for (const key of keys) baselines.delete(key);
}

function notify(accountId: string, added: Added[]): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: t('notification.resetPackageTitle', { provider: t(`providers.${ZHIPU}`) }),
    body: buildBody(accountId, added)
  });
  // 打包版 console.warn 已由 logger 置为 no-op
  notification.on('failed', (_event, error) => {
    console.warn('[ResetPackageNotifier] Notification failed:', error);
  });
  notification.show();
}

function buildBody(accountId: string, added: Added[]): string {
  const parts = added.map(item => {
    const base = { type: t(`main.resetPackage${item.type === 'fiveHour' ? 'FiveHour' : 'Week'}`), n: item.count };
    const remaining = item.earliestExpireAt ? formatRemaining(item.earliestExpireAt) : '';
    if (!remaining) return t('notification.resetPackagePartPlain', base);
    return t('notification.resetPackagePart', {
      ...base,
      // 新到多个时只给最早的到期时间
      expire: item.count > 1 ? t('notification.resetPackageExpireEarliest', { time: remaining }) : remaining
    });
  });
  const body = parts.join(t('notification.resetPackageSeparator'));
  const label = zhipuConfig()?.accounts.find(account => account.id === accountId)?.label.trim();
  return label
    ? t('notification.resetPackageWithAccount', { account: label, body })
    : t('notification.resetPackagePlain', { body });
}

/**
 * 距到期的剩余时间，档位与重置包徽章的悬停明细一致（ResetPackageBadge.vue）：
 * 3天5小时后到期 / 5小时30分后到期 / 40分钟后到期；恰好整天时省略小时（13天后到期）
 */
function formatRemaining(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (isNaN(ms)) return '';
  if (ms <= 0) return t('provider.expired');
  const totalMinutes = Math.ceil(ms / 60_000);
  if (totalMinutes < 60) return t('provider.expiresInMinutes', { n: totalMinutes });
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) {
    return minutes > 0
      ? t('provider.expiresInHoursMinutes', { h: hours, m: minutes })
      : t('provider.expiresInHours', { n: hours });
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0
    ? t('provider.expiresInDaysHours', { d: days, h: restHours })
    : t('provider.expiresInDays', { n: days });
}
