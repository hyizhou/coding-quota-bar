# Kimi Code 额度查询 API 文档

本文档描述 Kimi Code 编码套餐的额度查询接口：认证方式、请求/响应格式、
字段语义、解析规则与错误处理。内容自包含，可独立依据本文档完成接入。

## 认证方式

接口使用固定的 API Key 认证，通过 HTTP 请求头传递：

```
Authorization: Bearer <KIMI_CODE_API_KEY>
```

API Key 在 Kimi Code 的控制台或客户端设置中创建。

API Key 本身需满足以下约束，不满足时应在本地按认证失败处理：

- Key 缺失时同样按认证失败处理。
- 去除首尾空白后不能为空。
- 总长度不超过 16384 字符。
- 不包含任何控制字符。
- 只能包含可见 ASCII 字符（Key 会放入 HTTP 头，非可见 ASCII 无法构造请求）。

以下凭证类型不是 API Key，即使来自有效的登录会话也不适用于本接口，
接入方应在发起请求前直接拒绝，避免产生语义错误的请求：

| 凭证特征 | 说明 |
| --- | --- |
| `bearer ` 前缀（不区分大小写） | 误将完整 Authorization 头粘贴为 Key |
| `cookie:` 前缀（不区分大小写） | 浏览器会话凭证 |
| `kimi-auth=` 前缀（不区分大小写） | 网页端登录态 Cookie 值 |
| 三段式 JWT（`header.payload.signature`） | 网页端登录态 Token |

JWT 的判定规则为：以 `.` 分隔后恰好三段，且每一段均非空。
少于或多于三段的值不按 JWT 处理。

## 接口定义

查询编码套餐用量只需一个接口：

```
GET https://api.kimi.com/coding/v1/usages
Authorization: Bearer <KIMI_CODE_API_KEY>
Accept: application/json
```

- 方法固定为 `GET`，无请求体、无查询参数。
- 响应为 `application/json`。
- 响应体必须是合法 JSON，解析失败视为无效数据。
- 响应体最大 1 MiB（1048576 字节），超过该大小的响应视为无效数据。
- 接口返回的是当前时间的快照，额度数据短时效内可缓存复用。

## 响应结构

顶层包含两个字段：`usage`（7 天编码额度主窗口）和 `limits`
（滚动限速窗口列表）。完整示例：

```json
{
  "usage": {
    "limit": "100",
    "used": "25",
    "reset_time": "2026-09-12T00:00:00Z"
  },
  "limits": [
    {
      "window": { "duration": 5, "timeUnit": "TIME_UNIT_HOUR" },
      "detail": { "limit": 20, "remaining": 15, "resetAt": "2026-09-06T05:00:00Z" }
    }
  ]
}
```

### 顶层字段

| 字段 | 类型 | 必需 | 含义 |
| --- | --- | --- | --- |
| `usage` | object | 是 | 7 天编码额度的总量与消耗 |
| `limits` | array 或 null | 否 | 限速窗口列表，最多 8 项，可为 `null` 或缺失 |

`limits` 中每一项必须同时包含 `window`（窗口元信息）与 `detail`
（计数明细）两个字段，缺少任一字段即视为无效数据。

### 计数明细

`usage` 本身与每个 `limits[].detail` 共用同一结构：

| 字段 | 类型 | 必需 | 含义 |
| --- | --- | --- | --- |
| `limit` | number 或字符串数字 | 是 | 窗口总量，必须大于 0 |
| `used` | number 或字符串数字 | 与 `remaining` 二选一 | 已用量 |
| `remaining` | number 或字符串数字 | 与 `used` 二选一 | 剩余量 |
| `resetTime` / `resetAt` / `reset_time` / `reset_at` | RFC 3339 字符串或 Unix 时间戳数字 | 否 | 重置时间，四种字段名等价，取第一个存在的 |

数值与时间字段的类型细则：

- 字符串数字：去除首尾空白后按数值解析，字符串长度不得超过 64 字符。
- 数值必须为有限值且不为负数；`null` 与字段缺失等价，视为「未提供」。
- 重置时间为字符串时按 RFC 3339 解析；为数字时按 Unix 时间戳处理，
  数值大于等于 `100000000000` 视为毫秒（自动除以 1000），否则视为秒。

### 限速窗口元信息（`limits[].window`）

| 字段 | 类型 | 必需 | 含义 |
| --- | --- | --- | --- |
| `duration` | 整数，1–10080 | 是 | 窗口长度 |
| `timeUnit` | 枚举字符串 | 是 | 时间单位 |

`timeUnit` 取值：

| 值 | 含义 |
| --- | --- |
| `TIME_UNIT_MINUTE` | 分钟 |
| `TIME_UNIT_HOUR` | 小时 |
| `TIME_UNIT_DAY` | 天 |

## 解析规则

1. **数值兼容**：数值字段可能以字符串返回（如 `"100"`），解析时必须同时
   兼容数字与字符串数字。
2. **used 优先**：`used` 存在时以 `used` 为权威值并忽略 `remaining`。
   套餐超额使用时，接口可能独立上报一个过期或错误的 `remaining`，
   同时采用两者会自相矛盾。仅当 `used` 缺失时才使用 `remaining`。
3. **计数完备**：每个窗口的 `used` 与 `remaining` 至少存在其一，
   同时缺失视为无效数据。
4. **limit 有效**：`limit` 必须存在且大于 0，否则视为无效数据。
5. **重置时间**：四种字段名等价，按 `resetTime`、`resetAt`、`reset_time`、
   `reset_at` 顺序取第一个存在的；存在但无法按 RFC 3339 解析时视为无效数据。
6. **remaining 越界**：`remaining` 与 `limit` 同时存在且
   `remaining > limit` 时，数据自相矛盾，视为无效数据。
7. **remaining 推导**：`remaining` 缺失但 `limit` 与 `used` 都存在时，
   剩余量可按 `max(limit - used, 0)` 推导，超额时下限为 0。
8. **窗口顺序**：解析结果中主窗口（`usage`）在前，`limits` 中的限速窗口
   按接口返回顺序依次排列，不应重排。
9. **窗口命名**：主窗口表示 7 天编码额度，惯例标签为 `Code 7-day`；
   限速窗口惯例标签为 `Rate limit (N unit)`，其中 `N` 为 `duration`，
   `unit` 为单位小写英文（`minute` / `hour` / `day`），`N` 大于 1 时使用
   复数形式（如 `Rate limit (5 hours)`、`Rate limit (1 day)`）。
   计数单位为请求数（requests）。
10. **进度计算**：以 `remaining / limit` 计算剩余百分比；
   无法得到 remaining 时进度视为未知。

## 错误处理

接入方必须遵循 fail-closed 原则：解析失败时明确报错，
绝不能把失败渲染成「额度为 0」或「额度充足」。

解析是整体性的：`usage` 主窗口与 `limits` 中任何一个窗口无效时，
整个响应作废并报错，不会降级为「只展示有效窗口」。

以下情况一律判定为无效数据：

1. 响应缺少 `usage` 字段。
2. 任一窗口的 `limit` 缺失、不大于 0 或无法解析为数字。
3. 任一窗口的 `used` 与 `remaining` 同时缺失。
4. 重置时间存在但无法解析。
5. `limits` 存在但不是数组，或长度超过 8。
6. `limits` 中任一项缺少 `window` 或 `detail` 字段。
7. `window.duration` 非整数或超出 1–10080（即最长 7 天），
   `timeUnit` 不是合法枚举值。
8. 任一计数字段为负数、非有限值，或字符串形式无法解析为数字、
   长度超过 64 字符。
9. `remaining` 与 `limit` 同时存在且 `remaining > limit`。
10. 重置时间为字符串但不符合 RFC 3339，或为数字但不是合法的
   Unix 时间戳（秒或毫秒）。

HTTP 状态码处理：

| 状态码 | 处理 |
| --- | --- |
| 200–299 | 正常解析 |
| 401 / 403 | 认证失败，提示检查 API Key |
| 429 | 触发限流，按 Retry-After 处理：响应携带 `Retry-After` 头且
  等待时长不超过 1 小时时，等待该时长后可重试（头支持秒数或 HTTP 日期
  两种格式，头长度超过 128 字符视为无 Retry-After）；Retry-After 超过
  1 小时或缺失时按不可重试的限流处理 |
| 5xx | 服务端错误，退避后重试 |
| 其他状态码（如 404、3xx） | 服务不可用，不重试 |
| 网络错误 / 超时 | 不生成任何额度数据，仅上报失败原因 |

## 接入要点

- 凭证校验在发起请求前完成：JWT、Cookie、`kimi-auth=` 等网页会话凭证
  一律在本地拒绝，不发出网络请求。
- 同一 API Key 的查询结果可短时间缓存，避免高频轮询触发 429。
- 429 与 5xx 建议指数退避重试；认证失败不重试。
- 超额使用是正常业务状态：此时 `used` 可能大于 `limit`，
  应如实展示，不要按「满额」截断。

## 验收清单

接入完成后，至少验证以下场景：

1. `usage` 与单个 `limits` 项解析为 2 个窗口，主窗口在前。
2. 请求携带 `Authorization: Bearer <key>` 头，不携带 Cookie。
3. JWT 形态、`cookie:`、`kimi-auth=`、`bearer ` 前缀的凭证在请求前被拒绝。
4. 明细只有 `limit` 而无 `used` / `remaining` 时报无效数据。
5. `used` 与 `remaining` 同时存在时只采用 `used`。
6. 重置时间四种字段名均能解析；数字时间戳的秒与毫秒均能解析。
7. `limits` 为 `null` 或缺失时正常返回主窗口；超过 8 项、非法 `timeUnit`、
   `duration` 越界均报无效数据。
8. 字符串数字 `"100"` 与数字 `100` 解析结果一致。
9. `remaining > limit`、负数计数均报无效数据。
10. 响应体超过 1 MiB 时报无效数据。
11. 任一窗口无效时整体失败，不输出部分结果。
12. 429 响应携带不超过 1 小时的 `Retry-After` 时等待后重试；
    缺失或超过 1 小时不重试。

## 边界说明

本接口仅覆盖 Kimi Code 编码套餐用量。Moonshot 开放平台
（`api.moonshot.cn` / `api.moonshot.ai`）的账户余额属于另一套账户体系，
不适用本文档。
