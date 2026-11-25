/**
 * Kimi Code 协议纯函数：API Key 本地校验 + 用量响应解析（fail-closed）。
 * 接口 GET /coding/v1/usages 返回 usage（7 天主窗口）与 limits（滚动限速窗口，可为 null）；
 * 任一窗口无效即整体抛错，绝不把失败降级为「只展示有效窗口」。
 * 本文件不依赖 Electron，可被 Node 直接加载（scripts/test-kimi-parse.mjs）。
 */
import type { QuotaItem } from '../shared/types';

/** 响应体上限（字节），超过视为无效数据 */
export const KIMI_MAX_BODY_BYTES = 1_048_576;

/** API Key 最大长度（字符） */
export const KIMI_MAX_KEY_LENGTH = 16384;

/** 限速窗口最大数量 */
export const KIMI_MAX_LIMIT_WINDOWS = 8;

/** 窗口最长 7 天（分钟） */
const MAX_WINDOW_MINUTES = 10080;

/** Unix 时间戳达到该值即按毫秒解释，否则按秒 */
const MS_THRESHOLD = 100_000_000_000;

/** 重置时间字段名，四种等价，按此顺序取第一个存在的 */
const RESET_TIME_KEYS = ['resetTime', 'resetAt', 'reset_time', 'reset_at'] as const;

/** RFC 3339：日期 + T/空格 + 时间（可带小数秒）+ Z 或时区偏移 */
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

/** 十进制数字字符串（兼容小数与科学计数法） */
const NUMERIC_STRING_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const MAIN_WINDOW_LABEL = 'quota.kimiWeekly';
const MAIN_WINDOW_LIMIT_TYPE = 'kimi-weekly';
const RATE_WINDOW_LIMIT_TYPE = 'kimi-rate';

/** 限速窗口 timeUnit → 标签 i18n key */
const RATE_WINDOW_LABELS: Record<string, string> = {
  TIME_UNIT_MINUTE: 'quota.kimiRateMinutes',
  TIME_UNIT_HOUR: 'quota.kimiRateHours',
  TIME_UNIT_DAY: 'quota.kimiRateDays',
};

/** 协议层错误：凭证不合规或响应数据无效 */
export class KimiProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KimiProtocolError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 校验并规范化 API Key，返回 trim 后的值。
 * Key 会直接放入 Authorization 头，因此只接受可见 ASCII（无控制字符、无空白）；
 * 网页登录态凭证（完整 Authorization 头、Cookie、kimi-auth Cookie 值、三段式 JWT）
 * 不适用于本接口，在发起请求前直接拒绝。
 */
export function validateKimiApiKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new KimiProtocolError('API Key is empty');
  }
  if (key.length > KIMI_MAX_KEY_LENGTH) {
    throw new KimiProtocolError(`API Key is longer than ${KIMI_MAX_KEY_LENGTH} characters`);
  }
  const lower = key.toLowerCase();
  if (lower.startsWith('bearer ')) {
    throw new KimiProtocolError('API Key looks like a full Authorization header, remove the "Bearer " prefix');
  }
  if (lower.startsWith('cookie:')) {
    throw new KimiProtocolError('API Key looks like a browser Cookie header, which is not an API Key');
  }
  if (lower.startsWith('kimi-auth=')) {
    throw new KimiProtocolError('API Key looks like a kimi-auth login Cookie, which is not an API Key');
  }
  const segments = key.split('.');
  if (segments.length === 3 && segments.every(segment => segment !== '')) {
    throw new KimiProtocolError('API Key looks like a login JWT, which is not an API Key');
  }
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      throw new KimiProtocolError('API Key must contain only visible ASCII characters');
    }
  }
  return key;
}

/**
 * 读取计数（limit / used / remaining / duration）：数字或字符串数字，有限且非负。
 * null 与字段缺失等价（返回 undefined）；其余类型或无法解析的字符串视为无效数据。
 */
function readCount(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (text.length > 64) throw new KimiProtocolError(`${field} is longer than 64 characters`);
    if (!NUMERIC_STRING_PATTERN.test(text)) throw new KimiProtocolError(`${field} is not a numeric string`);
    n = Number(text);
  } else {
    throw new KimiProtocolError(`${field} is not a number`);
  }
  if (!Number.isFinite(n) || n < 0) {
    throw new KimiProtocolError(`${field} is not a non-negative finite number`);
  }
  return n;
}

/** 单个时间戳（RFC 3339 字符串或 Unix 秒/毫秒）→ ISO 8601 字符串 */
function toIsoTime(value: unknown, field: string): string {
  let ms: number;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!RFC3339_PATTERN.test(text)) throw new KimiProtocolError(`${field} is not an RFC 3339 timestamp`);
    ms = Date.parse(text);
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new KimiProtocolError(`${field} is not a valid Unix timestamp`);
    ms = value >= MS_THRESHOLD ? value : value * 1000;
  } else {
    throw new KimiProtocolError(`${field} is not a timestamp`);
  }
  const time = new Date(ms).getTime();
  if (!Number.isFinite(time)) throw new KimiProtocolError(`${field} is not a valid timestamp`);
  return new Date(time).toISOString();
}

/**
 * 读取重置时间：四种字段名等价，按 resetTime → resetAt → reset_time → reset_at 取第一个存在的；
 * 全部缺失返回空串，存在但无法解析视为无效数据。
 */
function readResetTime(detail: Record<string, unknown>, prefix: string): string {
  for (const key of RESET_TIME_KEYS) {
    const value = detail[key];
    if (value === undefined || value === null) continue;
    return toIsoTime(value, `${prefix}.${key}`);
  }
  return '';
}

interface WindowDetail {
  limit: number;
  used: number;
  resetAt: string;
}

/**
 * 解析计数明细（usage 与 limits[].detail 共用结构）。
 * used 为权威值：存在时忽略 remaining（套餐超额时接口可能独立上报过期或错误的 remaining）；
 * 仅当 used 缺失才采用 remaining，此时 remaining 不得超过 limit。
 */
function readWindowDetail(detail: Record<string, unknown>, prefix: string): WindowDetail {
  const limit = readCount(detail.limit, `${prefix}.limit`);
  if (limit === undefined) throw new KimiProtocolError(`${prefix}.limit is missing`);
  if (limit <= 0) throw new KimiProtocolError(`${prefix}.limit must be greater than 0`);

  let used = readCount(detail.used, `${prefix}.used`);
  if (used === undefined) {
    const remaining = readCount(detail.remaining, `${prefix}.remaining`);
    if (remaining === undefined) throw new KimiProtocolError(`${prefix} has neither used nor remaining`);
    if (remaining > limit) throw new KimiProtocolError(`${prefix}.remaining is greater than limit`);
    used = limit - remaining;
  }

  return { limit, used, resetAt: readResetTime(detail, prefix) };
}

/** 限速窗口元信息 → 标签 i18n key 与 duration */
function readRateWindow(window: Record<string, unknown>, prefix: string): { label: string; duration: number } {
  const duration = readCount(window.duration, `${prefix}.duration`);
  if (duration === undefined) throw new KimiProtocolError(`${prefix}.duration is missing`);
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_WINDOW_MINUTES) {
    throw new KimiProtocolError(`${prefix}.duration must be an integer between 1 and ${MAX_WINDOW_MINUTES}`);
  }
  const label = typeof window.timeUnit === 'string' ? RATE_WINDOW_LABELS[window.timeUnit] : undefined;
  if (!label) throw new KimiProtocolError(`${prefix}.timeUnit is not a supported value`);
  return { label, duration };
}

function toQuotaItem(
  detail: WindowDetail,
  label: string,
  limitType: string,
  labelParams?: Record<string, string | number>,
): QuotaItem {
  return {
    label,
    ...(labelParams ? { labelParams } : {}),
    // 存原始请求次数，超额（used > limit）如实保留不截断
    used: detail.used,
    total: detail.limit,
    usageRate: (detail.used / detail.limit) * 100,
    resetAt: detail.resetAt,
    limitType,
  };
}

/**
 * 解析 GET /coding/v1/usages 响应体，输出额度项列表：
 * 主窗口（7 天编码额度）在前，limits 限速窗口按接口返回顺序依次排列，不重排。
 * 解析是整体性的：任一窗口无效即抛 KimiProtocolError，不输出部分结果。
 */
export function parseKimiUsageBody(body: string): QuotaItem[] {
  if (typeof body !== 'string') throw new KimiProtocolError('response body is not text');
  if (Buffer.byteLength(body, 'utf8') > KIMI_MAX_BODY_BYTES) {
    throw new KimiProtocolError(`response body exceeds ${KIMI_MAX_BODY_BYTES} bytes`);
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new KimiProtocolError('response body is not valid JSON');
  }
  if (!isRecord(json)) throw new KimiProtocolError('response body is not a JSON object');

  const usage = json.usage;
  if (!isRecord(usage)) throw new KimiProtocolError('usage is missing or not an object');
  const quotas: QuotaItem[] = [
    toQuotaItem(readWindowDetail(usage, 'usage'), MAIN_WINDOW_LABEL, MAIN_WINDOW_LIMIT_TYPE),
  ];

  const limits = json.limits;
  if (limits === undefined || limits === null) return quotas;
  if (!Array.isArray(limits)) throw new KimiProtocolError('limits is not an array');
  if (limits.length > KIMI_MAX_LIMIT_WINDOWS) {
    throw new KimiProtocolError(`limits has more than ${KIMI_MAX_LIMIT_WINDOWS} items`);
  }
  limits.forEach((item, index) => {
    const prefix = `limits[${index}]`;
    if (!isRecord(item)) throw new KimiProtocolError(`${prefix} is not an object`);
    if (!isRecord(item.window) || !isRecord(item.detail)) {
      throw new KimiProtocolError(`${prefix} is missing window or detail`);
    }
    const rate = readRateWindow(item.window, `${prefix}.window`);
    quotas.push(
      toQuotaItem(
        readWindowDetail(item.detail, `${prefix}.detail`),
        rate.label,
        RATE_WINDOW_LIMIT_TYPE,
        { n: rate.duration },
      ),
    );
  });

  return quotas;
}
