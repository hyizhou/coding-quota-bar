/**
 * Command Code 协议纯函数：API Key 校验 + Credits / Subscriptions 响应解析。
 * 解析采用宽容策略：仅必填字段缺失或不合规时抛错；可选字段非法一律取缺省值或省略，
 * 以兼容尚未取得真实 200 响应前的字段位置与数字字符串变体。
 * 本文件不依赖 Electron，可被 Node 直接加载（scripts/test-commandcode-parse.mjs）。
 */

/** 响应体上限（字节），超过视为无效数据 */
export const COMMANDCODE_MAX_BODY_BYTES = 1_048_576;

/** API Key 最大长度（字符） */
export const COMMANDCODE_MAX_KEY_LENGTH = 256;

/** planId（小写、去 individual- 前缀）→ 月度赠送额度；键全小写 */
export const COMMANDCODE_PLAN_CREDITS: Readonly<Record<string, number>> = {
  go: 10,
  'go-v1': 10,
  goat: 70,
  pro: 30,
  'pro-v1': 80,
  max: 150,
  ultra: 300,
};

/** 已知套餐的展示名；查表前会去掉 individual- 前缀与 -v1 后缀 */
const PLAN_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  go: 'Go',
  goat: 'GOAT',
  pro: 'Pro',
  max: 'Max',
  ultra: 'Ultra',
};

/** 十进制数字字符串（兼容小数与科学计数法） */
const NUMERIC_STRING_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** ISO 8601：日期 + 可选 T/空格 + 时间与偏移；日期单独也接受 */
const ISO_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?$/;

/** Unix 时间戳达到该值即按毫秒解释，否则按秒 */
const MS_THRESHOLD = 10_000_000_000;

/** 协议层错误：凭证不合规或响应必填数据无效 */
export class CommandCodeProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandCodeProtocolError';
  }
}

/** 滚动窗口用量；resetAt 无法解析时为空串 */
export interface CommandCodeWindowUsage {
  used: number;
  cap: number;
  resetAt: string;
}

/** Credits 接口解析结果；未知可选值会直接省略属性 */
export interface CommandCodeCredits {
  monthlyCredits: number;
  purchasedCredits: number;
  freeCredits: number;
  monthlyCreditsGranted?: number;
  fiveHour?: CommandCodeWindowUsage;
  weekly?: CommandCodeWindowUsage;
}

/** Subscriptions 接口解析结果；data 为 null 表示免费版无订阅 */
export interface CommandCodeSubscription {
  planId: string;
  status: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读取可选数值：数字或数字字符串；无效、缺失和 null 统一返回 undefined，不抛错 */
function readNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (text.length > 64 || !NUMERIC_STRING_PATTERN.test(text)) return undefined;
    parsed = Number(text);
  } else {
    return undefined;
  }
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 校验并规范化 API Key；只做可见 ASCII 与长度限制，不做前缀或格式假设 */
export function validateCommandCodeApiKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new CommandCodeProtocolError('API Key is empty');
  }
  if (key.length > COMMANDCODE_MAX_KEY_LENGTH) {
    throw new CommandCodeProtocolError(`API Key is longer than ${COMMANDCODE_MAX_KEY_LENGTH} characters`);
  }
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) {
      throw new CommandCodeProtocolError('API Key must not contain whitespace');
    }
    if (code < 0x21 || code > 0x7e) {
      throw new CommandCodeProtocolError('API Key must contain only visible ASCII characters');
    }
  }
  return key;
}

/** 时间戳（Unix 秒/毫秒、数字字符串或 ISO 8601）→ ISO 8601 字符串；无法解析返回空串 */
export function toIsoTime(value: unknown): string {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.length <= 64 && NUMERIC_STRING_PATTERN.test(text)) {
      raw = Number(text);
    } else if (ISO_TIME_PATTERN.test(text)) {
      const time = Date.parse(text.replace(' ', 'T'));
      return Number.isFinite(time) ? new Date(time).toISOString() : '';
    } else {
      return '';
    }
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return '';

  const ms = raw < MS_THRESHOLD ? raw * 1000 : raw;
  const time = new Date(ms).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

/** 解析响应 JSON 的公共前置检查，返回根对象 */
function parseJsonObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'string') throw new CommandCodeProtocolError('response body is not text');
  if (Buffer.byteLength(body, 'utf8') > COMMANDCODE_MAX_BODY_BYTES) {
    throw new CommandCodeProtocolError(`response body exceeds ${COMMANDCODE_MAX_BODY_BYTES} bytes`);
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new CommandCodeProtocolError('response body is not valid JSON');
  }
  if (!isRecord(json)) {
    throw new CommandCodeProtocolError('response body is not a JSON object');
  }
  return json;
}

/** 读取单个滚动窗口；cap 缺失或不可用则整个窗口省略 */
function readWindowUsage(value: unknown): CommandCodeWindowUsage | undefined {
  if (!isRecord(value)) return undefined;
  const cap = readNumber(value.cap);
  if (cap === undefined || cap <= 0) return undefined;
  const used = readNumber(value.used);
  return {
    used: used !== undefined && used >= 0 ? used : 0,
    cap,
    resetAt: toIsoTime(value.resetAt),
  };
}

/**
 * 解析 GET billing/credits 响应体。
 * windowLimits 依次尝试根级、credits 级与 data.credits 级；仅输出可完整解析的 fiveHour / weekly。
 */
export function parseCommandCodeCreditsBody(body: string): CommandCodeCredits {
  const json = parseJsonObject(body);

  let credits: unknown = json.credits;
  if (credits === undefined || credits === null) {
    const data = json.data;
    credits = isRecord(data) ? data.credits : undefined;
    if (credits === undefined || credits === null) {
      throw new CommandCodeProtocolError('credits is missing');
    }
  }
  if (!isRecord(credits)) throw new CommandCodeProtocolError('credits is not an object');

  const monthlyCredits = readNumber(credits.monthlyCredits);
  if (monthlyCredits === undefined) {
    throw new CommandCodeProtocolError('credits.monthlyCredits is missing');
  }
  if (monthlyCredits < 0) {
    throw new CommandCodeProtocolError('credits.monthlyCredits must not be negative');
  }

  const purchasedCredits = readNumber(credits.purchasedCredits);
  const freeCredits = readNumber(credits.freeCredits);
  const monthlyCreditsGranted = readNumber(credits.monthlyCreditsGranted);

  const rootWindows = json.windowLimits;
  const data = json.data;
  const dataCredits = isRecord(data) ? data.credits : undefined;
  const windows =
    [rootWindows, credits.windowLimits, isRecord(dataCredits) ? dataCredits.windowLimits : undefined]
      .find(candidate => isRecord(candidate)) ?? undefined;

  const fiveHour = readWindowUsage(isRecord(windows) ? windows.fiveHour : undefined);
  const weekly = readWindowUsage(isRecord(windows) ? windows.weekly : undefined);

  return {
    monthlyCredits,
    purchasedCredits: purchasedCredits !== undefined && purchasedCredits >= 0 ? purchasedCredits : 0,
    freeCredits: freeCredits !== undefined && freeCredits >= 0 ? freeCredits : 0,
    ...(monthlyCreditsGranted !== undefined && monthlyCreditsGranted > 0
      ? { monthlyCreditsGranted }
      : {}),
    ...(fiveHour ? { fiveHour } : {}),
    ...(weekly ? { weekly } : {}),
  };
}

/**
 * 解析 GET billing/subscriptions 响应体。
 * 信封 success 必须为 true；data 为 null 是合法的免费版结果，其余必填字段缺失时抛错。
 */
export function parseCommandCodeSubscriptionsBody(body: string): CommandCodeSubscription | null {
  const json = parseJsonObject(body);
  if (typeof json.success !== 'boolean') {
    throw new CommandCodeProtocolError('success is missing or not a boolean');
  }
  if (!json.success) throw new CommandCodeProtocolError('success is false');
  if (json.data === null) return null;
  if (!isRecord(json.data)) {
    throw new CommandCodeProtocolError('data is missing or not an object');
  }

  const data = json.data;
  const rawPlanId = data.planId;
  if (typeof rawPlanId !== 'string' || rawPlanId.trim() === '') {
    throw new CommandCodeProtocolError('planId is missing or empty');
  }

  return {
    planId: rawPlanId.trim(),
    status: typeof data.status === 'string' ? data.status.trim() : '',
    currentPeriodStart: toIsoTime(data.currentPeriodStart),
    currentPeriodEnd: toIsoTime(data.currentPeriodEnd),
    cancelAtPeriodEnd: data.cancelAtPeriodEnd === true,
  };
}

/** planId 规范化：trim、小写并去掉 individual- 前缀 */
function normalizePlanId(planId: string): string {
  const normalized = planId.trim().toLowerCase();
  return normalized.startsWith('individual-') ? normalized.slice('individual-'.length) : normalized;
}

/** 已知套餐返回展示名；未知套餐原样返回调用方传入的字符串 */
export function planDisplayName(planId: string): string {
  const normalized = normalizePlanId(planId);
  const withoutVersion = normalized.endsWith('-v1') ? normalized.slice(0, -3) : normalized;
  return Object.hasOwn(PLAN_DISPLAY_NAMES, withoutVersion) ? PLAN_DISPLAY_NAMES[withoutVersion] : planId;
}

/** 已知套餐返回月度赠送额度；未知套餐返回 undefined */
export function planMonthlyCredits(planId: string): number | undefined {
  const key = normalizePlanId(planId);
  return Object.hasOwn(COMMANDCODE_PLAN_CREDITS, key) ? COMMANDCODE_PLAN_CREDITS[key] : undefined;
}
