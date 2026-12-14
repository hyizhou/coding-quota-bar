// Offline Vitest coverage for Kimi protocol key validation and usage parsing.
import { describe, expect, it } from 'vitest'
import {
  KIMI_MAX_BODY_BYTES,
  KIMI_MAX_KEY_LENGTH,
  KimiProtocolError,
  parseKimiUsageBody,
  validateKimiApiKey,
} from './kimi-protocol'

const body = (value: unknown): string => JSON.stringify(value)

function pick(quotas: ReturnType<typeof parseKimiUsageBody>) {
  return quotas.map(quota => ({
    label: quota.label,
    labelParams: quota.labelParams,
    used: quota.used,
    total: quota.total,
    usageRate: quota.usageRate,
    resetAt: quota.resetAt,
    limitType: quota.limitType,
  }))
}

const limitItem = (window: unknown, detail: unknown) => ({ window, detail })
const hour5 = (detail: unknown) =>
  limitItem({ duration: 5, timeUnit: 'TIME_UNIT_HOUR' }, detail)

function expectKimiError(call: () => unknown, messageIncludes: string): void {
  expect(call).toThrow(KimiProtocolError)
  expect(call).toThrow(messageIncludes)
}

describe('Kimi API key validation', () => {
  it('trims a valid key', () => {
    expect(validateKimiApiKey('  sk-kimi-abc_123  ')).toEqual('sk-kimi-abc_123')
  })

  it('accepts case, symbols and dotted non-JWT forms', () => {
    expect(validateKimiApiKey('Kimi_Code.Key-2026')).toEqual('Kimi_Code.Key-2026')
    expect(validateKimiApiKey('a.b')).toEqual('a.b')
    expect(validateKimiApiKey('a..c')).toEqual('a..c')
  })

  it('rejects login-state credentials', () => {
    expectKimiError(
      () => validateKimiApiKey('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'),
      'JWT',
    )
    expectKimiError(() => validateKimiApiKey('cookie: kimi-auth=abc'), 'Cookie')
    expectKimiError(() => validateKimiApiKey('Cookie: a=b'), 'Cookie')
    expectKimiError(() => validateKimiApiKey('kimi-auth=abc'), 'kimi-auth')
    expectKimiError(() => validateKimiApiKey('  KIMI-AUTH=abc'), 'kimi-auth')
    expectKimiError(() => validateKimiApiKey('bearer abc'), 'Bearer')
    expectKimiError(() => validateKimiApiKey('Bearer abc'), 'Bearer')
  })

  it('rejects empty and oversized keys', () => {
    expectKimiError(() => validateKimiApiKey('   '), 'empty')
    expectKimiError(() => validateKimiApiKey(undefined), 'empty')
    expectKimiError(
      () => validateKimiApiKey('a'.repeat(KIMI_MAX_KEY_LENGTH + 1)),
      'longer than',
    )
    expect(validateKimiApiKey('a'.repeat(KIMI_MAX_KEY_LENGTH)).length).toEqual(
      KIMI_MAX_KEY_LENGTH,
    )
  })

  it('rejects invisible and non-ASCII characters', () => {
    expectKimiError(() => validateKimiApiKey('abc def'), 'visible ASCII')
    expectKimiError(() => validateKimiApiKey('abc\ndef'), 'visible ASCII')
    expectKimiError(() => validateKimiApiKey('abc密钥'), 'visible ASCII')
    expectKimiError(() => validateKimiApiKey('abc\u007f'), 'visible ASCII')
  })
})

describe('Kimi usage parsing', () => {
  it('parses the documentation example with the main window first', () => {
    const docExample = body({
      usage: { limit: '100', used: '25', reset_time: '2026-09-12T00:00:00Z' },
      limits: [
        {
          window: { duration: 5, timeUnit: 'TIME_UNIT_HOUR' },
          detail: { limit: 20, remaining: 15, resetAt: '2026-09-06T05:00:00Z' },
        },
      ],
    })
    expect(pick(parseKimiUsageBody(docExample))).toEqual([
      {
        label: 'quota.kimiWeekly',
        used: 25,
        total: 100,
        usageRate: 25,
        resetAt: '2026-09-12T00:00:00.000Z',
        limitType: 'kimi-weekly',
      },
      {
        label: 'quota.kimiRateHours',
        labelParams: { n: 5 },
        used: 5,
        total: 20,
        usageRate: 25,
        resetAt: '2026-09-06T05:00:00.000Z',
        limitType: 'kimi-rate',
      },
    ])
  })

  it('validates the main limit and used/remaining relationship', () => {
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 100 } })),
      'neither used nor remaining',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { used: 1 } })),
      'limit is missing',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 0, used: 0 } })),
      'greater than 0',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: -5, used: 1 } })),
      'non-negative',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 'abc', used: 1 } })),
      'numeric',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: true, used: 1 } })),
      'not a number',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: '  ', used: 1 } })),
      'numeric',
    )
  })

  it('prefers used when both used and remaining exist', () => {
    const bothGiven = parseKimiUsageBody(
      body({
        usage: { limit: 100, used: '25', remaining: '99' },
        limits: [hour5({ limit: 20, used: 30, remaining: 25 })],
      }),
    )
    expect(bothGiven.map(quota => [quota.used, quota.total])).toEqual([
      [25, 100],
      [30, 20],
    ])
    expect(
      parseKimiUsageBody(body({ usage: { limit: 100, remaining: 40 } }))[0].used,
    ).toEqual(60)
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 100, remaining: 101 } })),
      'greater than limit',
    )
  })

  describe('reset-time field names', () => {
    const expectedIso = '2026-09-12T00:00:00.000Z'
    const unixSeconds = Date.UTC(2026, 8, 12) / 1000
    for (const key of ['resetTime', 'resetAt', 'reset_time', 'reset_at']) {
      it(`supports reset-time field ${key}`, () => {
        expect(
          parseKimiUsageBody(
            body({
              usage: { limit: 10, used: 1, [key]: '2026-09-12T00:00:00Z' },
            }),
          )[0].resetAt,
        ).toEqual(expectedIso)
      })
    }
  })

  it('normalizes numeric and RFC 3339 reset timestamps', () => {
    const expectedIso = '2026-09-12T00:00:00.000Z'
    const usage = (resetAt: unknown) =>
      body({ usage: { limit: 10, used: 1, resetAt } })
    expect(parseKimiUsageBody(usage(1789171200))[0].resetAt).toEqual(expectedIso)
    expect(parseKimiUsageBody(usage(1789171200000))[0].resetAt).toEqual(expectedIso)
    expect(parseKimiUsageBody(usage(100000000000))[0].resetAt).toEqual(
      '1973-03-03T09:46:40.000Z',
    )
    expect(parseKimiUsageBody(usage(99999999999))[0].resetAt).toEqual(
      new Date(99999999999 * 1000).toISOString(),
    )
    expect(parseKimiUsageBody(usage('2026-09-12T08:00:00+08:00'))[0].resetAt).toEqual(
      expectedIso,
    )
    expect(
      parseKimiUsageBody(usage('2026-09-12T00:00:00.500Z'))[0].resetAt,
    ).toEqual('2026-09-12T00:00:00.500Z')
    expect(
      parseKimiUsageBody(
        body({
          usage: {
            limit: 10,
            used: 1,
            resetTime: null,
            resetAt: '2026-09-12T00:00:00Z',
          },
        }),
      )[0].resetAt,
    ).toEqual(expectedIso)
    expect(parseKimiUsageBody(body({ usage: { limit: 10, used: 1 } }))[0].resetAt).toEqual('')
  })

  it('rejects invalid reset timestamps as a whole response', () => {
    const usage = (resetAt: unknown) =>
      body({ usage: { limit: 10, used: 1, resetAt } })
    expectKimiError(() => parseKimiUsageBody(usage('2026-09-12')), 'RFC 3339')
    expectKimiError(
      () => parseKimiUsageBody(usage('2026-13-45T00:00:00Z')),
      'valid timestamp',
    )
    expectKimiError(() => parseKimiUsageBody(usage('1789171200')), 'RFC 3339')
    expectKimiError(() => parseKimiUsageBody(usage(true)), 'not a timestamp')
    expectKimiError(() => parseKimiUsageBody(usage(-1)), 'Unix timestamp')
    expectKimiError(() => parseKimiUsageBody(usage(1e300)), 'valid timestamp')
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: { limit: 100, used: 1 },
            limits: [hour5({ limit: 20, used: 1, reset_time: 'not-a-time' })],
          }),
        ),
      'RFC 3339',
    )
  })

  it('accepts null, missing and empty limits with boundaries', () => {
    const mainUsage = { limit: 100, used: 25 }
    expect(parseKimiUsageBody(body({ usage: mainUsage, limits: null })).length).toEqual(1)
    expect(parseKimiUsageBody(body({ usage: mainUsage })).length).toEqual(1)
    expect(parseKimiUsageBody(body({ usage: mainUsage, limits: [] })).length).toEqual(1)

    const eightLimits = Array.from({ length: 8 }, (_, index) =>
      hour5({ limit: 20, used: index }),
    )
    expect(
      parseKimiUsageBody(body({ usage: mainUsage, limits: eightLimits })).length,
    ).toEqual(9)
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: mainUsage,
            limits: [...eightLimits, hour5({ limit: 1, used: 0 })],
          }),
        ),
      'more than 8',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: mainUsage, limits: {} })),
      'not an array',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: mainUsage, limits: 'none' })),
      'not an array',
    )
  })

  describe('rate-window durations', () => {
    const mainUsage = { limit: 100, used: 25 }

    for (const duration of [0, -1, 10081, 1.5, 'abc', null]) {
      it(`rejects duration ${JSON.stringify(duration)}`, () => {
        expectKimiError(
          () =>
            parseKimiUsageBody(
              body({
                usage: mainUsage,
                limits: [
                  limitItem(
                    { duration, timeUnit: 'TIME_UNIT_HOUR' },
                    { limit: 20, used: 1 },
                  ),
                ],
              }),
            ),
          'duration',
        )
      })
    }
  })

  it('validates rate-window units, boundaries and object shape', () => {
    const mainUsage = { limit: 100, used: 25 }
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: mainUsage,
            limits: [
              limitItem({ duration: 5, timeUnit: 'TIME_UNIT_WEEK' }, { limit: 20, used: 1 }),
            ],
          }),
        ),
      'timeUnit',
    )
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: mainUsage,
            limits: [limitItem({ duration: 5 }, { limit: 20, used: 1 })],
          }),
        ),
      'timeUnit',
    )

    expect(
      parseKimiUsageBody(
        body({
          usage: mainUsage,
          limits: [
            limitItem({ duration: 1, timeUnit: 'TIME_UNIT_DAY' }, { limit: 20, used: 1 }),
            limitItem(
              { duration: 10080, timeUnit: 'TIME_UNIT_MINUTE' },
              { limit: 20, used: 1 },
            ),
          ],
        }),
      ).slice(1).map(quota => quota.labelParams),
    ).toEqual([{ n: 1 }, { n: 10080 }])

    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({ usage: mainUsage, limits: [{ detail: { limit: 20, used: 1 } }] }),
        ),
      'missing window or detail',
    )
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: mainUsage,
            limits: [{ window: { duration: 5, timeUnit: 'TIME_UNIT_HOUR' } }],
          }),
        ),
      'missing window or detail',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: mainUsage, limits: [null] })),
      'not an object',
    )
  })

  it('parses string counts exactly like numeric counts', () => {
    const numericForm = parseKimiUsageBody(
      body({
        usage: { limit: 100, used: 25, resetAt: 1789171200 },
        limits: [
          limitItem({ duration: 5, timeUnit: 'TIME_UNIT_HOUR' }, { limit: 20, remaining: 15 }),
        ],
      }),
    )
    const stringForm = parseKimiUsageBody(
      body({
        usage: { limit: '100', used: ' 25 ', resetAt: '2026-09-12T00:00:00Z' },
        limits: [
          limitItem(
            { duration: '5', timeUnit: 'TIME_UNIT_HOUR' },
            { limit: '20', remaining: '15' },
          ),
        ],
      }),
    )
    expect(pick(stringForm)).toEqual(pick(numericForm))
    expect(
      parseKimiUsageBody(body({ usage: { limit: '10.5', used: '2.5' } }))[0].usageRate,
    ).toEqual((2.5 / 10.5) * 100)
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 100, used: -1 } })),
      'non-negative',
    )
    expectKimiError(
      () => parseKimiUsageBody('{"usage":{"limit":100,"used":1e999}}'),
      'non-negative',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: 100, remaining: -1 } })),
      'non-negative',
    )
    expectKimiError(
      () => parseKimiUsageBody(body({ usage: { limit: '1'.repeat(65), used: 1 } })),
      'longer than 64',
    )
    expect(
      parseKimiUsageBody(
        body({ usage: { limit: '1'.repeat(64), used: 0 } }),
      )[0].total,
    ).toEqual(Number('1'.repeat(64)))
  })

  it('keeps over-quota usage unchanged', () => {
    const overQuota = parseKimiUsageBody(body({ usage: { limit: 100, used: 120 } }))[0]
    expect([overQuota.used, overQuota.total, overQuota.usageRate]).toEqual([120, 100, 120])
  })

  it('enforces the byte-size boundary', () => {
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: { limit: 1, used: 0 },
            padding: 'x'.repeat(KIMI_MAX_BODY_BYTES),
          }),
        ),
      'exceeds',
    )
    const skeleton = body({ usage: { limit: 100, used: 25 }, padding: '' })
    const exactBody = body({
      usage: { limit: 100, used: 25 },
      padding: 'x'.repeat(KIMI_MAX_BODY_BYTES - skeleton.length),
    })
    expect([Buffer.byteLength(exactBody), parseKimiUsageBody(exactBody).length]).toEqual([
      KIMI_MAX_BODY_BYTES,
      1,
    ])
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: { limit: 100, used: 25 },
            padding: '中'.repeat(Math.ceil(KIMI_MAX_BODY_BYTES / 3) + 1),
          }),
        ),
      'exceeds',
    )
  })

  it('fails the entire response when any input or window is invalid', () => {
    expectKimiError(() => parseKimiUsageBody('<html>oops</html>'), 'not valid JSON')
    expectKimiError(() => parseKimiUsageBody('[1,2]'), 'not a JSON object')
    expectKimiError(() => parseKimiUsageBody('null'), 'not a JSON object')
    expectKimiError(() => parseKimiUsageBody(body({ limits: [] })), 'usage is missing')
    expectKimiError(() => parseKimiUsageBody(body({ usage: '100' })), 'usage is missing')
    expectKimiError(
      () =>
        parseKimiUsageBody(
          body({
            usage: { limit: 100 },
            limits: [hour5({ limit: 20, used: 1 })],
          }),
        ),
      'neither used nor remaining',
    )

    let partialLeak = null
    try {
      partialLeak = parseKimiUsageBody(
        body({
          usage: { limit: 100, used: 25 },
          limits: [hour5({ limit: 20, used: 1 }), hour5({ limit: 0, used: 0 })],
        }),
      )
    } catch {
      partialLeak = null
    }
    expect(partialLeak).toBeNull()
  })

  it('preserves response order without rate-window sorting', () => {
    const ordered = parseKimiUsageBody(
      body({
        usage: { limit: 100, used: 25 },
        limits: [
          limitItem({ duration: 1, timeUnit: 'TIME_UNIT_DAY' }, { limit: 1000, used: 10 }),
          limitItem({ duration: 30, timeUnit: 'TIME_UNIT_MINUTE' }, { limit: 50, used: 20 }),
          limitItem({ duration: 5, timeUnit: 'TIME_UNIT_HOUR' }, { limit: 20, used: 15 }),
        ],
      }),
    )
    expect(ordered.map(quota => [quota.label, quota.labelParams?.n, quota.limitType])).toEqual([
      ['quota.kimiWeekly', undefined, 'kimi-weekly'],
      ['quota.kimiRateDays', 1, 'kimi-rate'],
      ['quota.kimiRateMinutes', 30, 'kimi-rate'],
      ['quota.kimiRateHours', 5, 'kimi-rate'],
    ])
  })
})
