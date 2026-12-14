// Offline Vitest coverage for Command Code keys, timestamps, billing parsing and plan maps.
import { describe, expect, it } from 'vitest'
import {
  COMMANDCODE_MAX_BODY_BYTES,
  COMMANDCODE_MAX_KEY_LENGTH,
  CommandCodeProtocolError,
  parseCommandCodeCreditsBody,
  parseCommandCodeSubscriptionsBody,
  planDisplayName,
  planMonthlyCredits,
  toIsoTime,
  validateCommandCodeApiKey,
} from './commandcode-protocol'

const body = (value: unknown): string => JSON.stringify(value)
const exactFiveReset = new Date(1790100955323).toISOString()
const exactWeekReset = new Date(1790612355323).toISOString()
const secondIso = new Date(1790100955 * 1000).toISOString()
const millisIso = new Date(1790100955323).toISOString()

function expectCommandCodeError(call: () => unknown, messageIncludes: string): void {
  expect(call).toThrow(CommandCodeProtocolError)
  expect(call).toThrow(messageIncludes)
}

describe('Command Code API key validation', () => {
  it('trims and accepts visible ASCII keys within the length limit', () => {
    expect(validateCommandCodeApiKey('  cmd_visible-key.01  ')).toEqual('cmd_visible-key.01')
    expect(
      validateCommandCodeApiKey('a'.repeat(COMMANDCODE_MAX_KEY_LENGTH)).length,
    ).toEqual(256)
    expect(validateCommandCodeApiKey('cmd_x')).toEqual('cmd_x')
    expect(validateCommandCodeApiKey('user_x')).toEqual('user_x')
    expect(validateCommandCodeApiKey('sk-abc')).toEqual('sk-abc')
    expect(validateCommandCodeApiKey('a.b.c')).toEqual('a.b.c')
  })

  it('rejects empty and oversized input', () => {
    expectCommandCodeError(() => validateCommandCodeApiKey('   '), 'empty')
    expectCommandCodeError(() => validateCommandCodeApiKey(undefined), 'empty')
    expectCommandCodeError(() => validateCommandCodeApiKey(null), 'empty')
    expectCommandCodeError(() => validateCommandCodeApiKey(123), 'empty')
    expectCommandCodeError(() => validateCommandCodeApiKey(''), 'empty')
    expectCommandCodeError(
      () => validateCommandCodeApiKey('a'.repeat(257)),
      'longer than',
    )
  })

  it('rejects whitespace and non-ASCII characters', () => {
    expectCommandCodeError(() => validateCommandCodeApiKey('abc def'), 'whitespace')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc\tdef'), 'whitespace')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc\ndef'), 'whitespace')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc密钥'), 'ASCII')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc€'), 'ASCII')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc\u007f'), 'ASCII')
    expectCommandCodeError(() => validateCommandCodeApiKey('abc\u0001'), 'ASCII')
  })
})

describe('Command Code timestamp normalization', () => {
  it('normalizes Unix seconds, milliseconds and numeric strings', () => {
    expect(toIsoTime(1790100955)).toEqual(secondIso)
    expect(toIsoTime(1790100955323)).toEqual(millisIso)
    expect(toIsoTime('1790100955')).toEqual(secondIso)
    expect(toIsoTime('1790100955323')).toEqual(millisIso)
  })

  it('normalizes RFC 3339 values to UTC ISO strings', () => {
    expect(toIsoTime('2026-06-06T07:28:50.000Z')).toEqual('2026-06-06T07:28:50.000Z')
    expect(toIsoTime('2026-06-06T07:28:50Z')).toEqual('2026-06-06T07:28:50.000Z')
    expect(toIsoTime('2026-06-06T07:28:50+08:00')).toEqual('2026-06-05T23:28:50.000Z')
  })

  it('returns an empty string for absent or invalid values', () => {
    expect(toIsoTime(0)).toEqual('')
    expect(toIsoTime(-5)).toEqual('')
    expect(toIsoTime(Number.NaN)).toEqual('')
    expect(toIsoTime(Number.POSITIVE_INFINITY)).toEqual('')
    expect(toIsoTime(1e999)).toEqual('')
    expect(toIsoTime('abc')).toEqual('')
    expect(toIsoTime('')).toEqual('')
    expect(toIsoTime('2026-13-45')).toEqual('')
    expect(toIsoTime(null)).toEqual('')
    expect(toIsoTime(undefined)).toEqual('')
    expect(toIsoTime({})).toEqual('')
    expect(toIsoTime(true)).toEqual('')
    expect(toIsoTime(1e300)).toEqual('')
  })

  it('uses the documented seconds/milliseconds threshold', () => {
    expect(toIsoTime(1e10)).toEqual(new Date(1e10).toISOString())
    expect(toIsoTime(9999999999)).toEqual(new Date(9999999999 * 1000).toISOString())
  })
})

describe('Command Code credits parsing', () => {
  const docCreditsBody = body({
    windowLimits: {
      fiveHour: { used: 12, cap: 100, exceeded: false, resetAt: 1790100955323 },
      weekly: { used: 45, cap: 300, resetAt: 1790612355323 },
    },
    credits: {
      monthlyCredits: 123.4,
      purchasedCredits: 0,
      freeCredits: 0,
      belowThreshold: false,
      creditThreshold: 5,
    },
  })

  it('parses the documentation example and ignores extra fields', () => {
    expect(parseCommandCodeCreditsBody(docCreditsBody)).toEqual({
      monthlyCredits: 123.4,
      purchasedCredits: 0,
      freeCredits: 0,
      fiveHour: { used: 12, cap: 100, resetAt: exactFiveReset },
      weekly: { used: 45, cap: 300, resetAt: exactWeekReset },
    })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: {
            monthlyCredits: 50,
            monthlyCreditsGranted: 110,
            premiumMonthlyCredits: 99,
            opensourceMonthlyCredits: 88,
          },
        }),
      ),
    ).toEqual({ monthlyCredits: 50, purchasedCredits: 0, freeCredits: 0, monthlyCreditsGranted: 110 })
  })

  it('parses string values into the same result as numeric values', () => {
    const stringCreditsBody = body({
      windowLimits: {
        fiveHour: { used: ' 12 ', cap: '100', resetAt: '1790100955323' },
        weekly: { used: '45', cap: '300', resetAt: '1790612355323' },
      },
      credits: { monthlyCredits: '123.4', purchasedCredits: '0', freeCredits: '0' },
    })
    expect(parseCommandCodeCreditsBody(stringCreditsBody)).toEqual(
      parseCommandCodeCreditsBody(docCreditsBody),
    )
  })

  it('resolves windowLimits by the documented location priority', () => {
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: { monthlyCredits: 10, windowLimits: { fiveHour: { used: 1, cap: 2 } } },
        }),
      ).fiveHour,
    ).toEqual({ used: 1, cap: 2, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          data: {
            credits: {
              monthlyCredits: 10,
              windowLimits: { weekly: { used: 2, cap: 3 } },
            },
          },
        }),
      ),
    ).toEqual({
      monthlyCredits: 10,
      purchasedCredits: 0,
      freeCredits: 0,
      weekly: { used: 2, cap: 3, resetAt: '' },
    })
    expect(
      parseCommandCodeCreditsBody(
        body({
          windowLimits: { fiveHour: { used: 1, cap: 10 } },
          credits: {
            monthlyCredits: 10,
            windowLimits: { fiveHour: { used: 9, cap: 90 } },
          },
          data: {
            credits: {
              monthlyCredits: 10,
              windowLimits: { fiveHour: { used: 8, cap: 80 } },
            },
          },
        }),
      ).fiveHour,
    ).toEqual({ used: 1, cap: 10, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: {
            monthlyCredits: 10,
            windowLimits: { fiveHour: { used: 9, cap: 90 } },
          },
          data: {
            credits: {
              monthlyCredits: 10,
              windowLimits: { fiveHour: { used: 8, cap: 80 } },
            },
          },
        }),
      ).fiveHour,
    ).toEqual({ used: 9, cap: 90, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          windowLimits: 'x',
          credits: { monthlyCredits: 10, windowLimits: 7 },
          data: { credits: { monthlyCredits: 10, windowLimits: [] } },
        }),
      ),
    ).toEqual({ monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 })
  })

  it('validates the required credits object and monthly value', () => {
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ data: {} })),
      'credits is missing',
    )
    expect(
      parseCommandCodeCreditsBody(body({ data: { credits: { monthlyCredits: 10 } } })),
    ).toEqual({ monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 })
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: 'x' })),
      'credits is not an object',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: {} })),
      'monthlyCredits is missing',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: 'abc' } })),
      'monthlyCredits is missing',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: 1e999 } })),
      'monthlyCredits is missing',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: true } })),
      'monthlyCredits is missing',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: -1 } })),
      'must not be negative',
    )
  })

  describe('optional window fields', () => {
    const omittedWindow = parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: 10 } }))
    expect(['fiveHour' in omittedWindow, 'weekly' in omittedWindow]).toEqual([false, false])

    for (const cap of [undefined, 0, -1, 'abc']) {
      it(`omits a window when cap is ${JSON.stringify(cap)}`, () => {
        const payload = {
          windowLimits: {
            fiveHour: { used: 1, ...(cap === undefined ? {} : { cap }) },
          },
          credits: { monthlyCredits: 10 },
        }
        expect('fiveHour' in parseCommandCodeCreditsBody(body(payload))).toBe(false)
      })
    }

    expect(
      'fiveHour' in
        parseCommandCodeCreditsBody(
          body({ windowLimits: { fiveHour: null }, credits: { monthlyCredits: 10 } }),
        ),
    ).toBe(false)
  })

  it('normalizes used and resetAt window fields', () => {
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: { monthlyCredits: 10, windowLimits: { fiveHour: { cap: 10 } } },
        }),
      ).fiveHour,
    ).toEqual({ used: 0, cap: 10, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: {
            monthlyCredits: 10,
            windowLimits: { fiveHour: { used: 'abc', cap: 10 } },
          },
        }),
      ).fiveHour,
    ).toEqual({ used: 0, cap: 10, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: {
            monthlyCredits: 10,
            windowLimits: { fiveHour: { used: -1, cap: 10 } },
          },
        }),
      ).fiveHour,
    ).toEqual({ used: 0, cap: 10, resetAt: '' })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: {
            monthlyCredits: 10,
            windowLimits: { fiveHour: { used: 120, cap: 100 } },
          },
        }),
      ).fiveHour,
    ).toEqual({ used: 120, cap: 100, resetAt: '' })

    const window = (resetAt: unknown) =>
      body({
        credits: {
          monthlyCredits: 10,
          windowLimits: { fiveHour: { cap: 1, resetAt } },
        },
      })
    expect(parseCommandCodeCreditsBody(window(1790100955)).fiveHour).toEqual({
      used: 0,
      cap: 1,
      resetAt: secondIso,
    })
    expect(parseCommandCodeCreditsBody(window(1790100955323)).fiveHour).toEqual({
      used: 0,
      cap: 1,
      resetAt: millisIso,
    })
    expect(
      parseCommandCodeCreditsBody(window('2026-06-06T07:28:50+08:00')).fiveHour,
    ).toEqual({ used: 0, cap: 1, resetAt: '2026-06-05T23:28:50.000Z' })
    expect(parseCommandCodeCreditsBody(window('bad')).fiveHour).toEqual({
      used: 0,
      cap: 1,
      resetAt: '',
    })
  })

  it('carries granted credits only when positive', () => {
    const noGranted = parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: 10 } }))
    expect('monthlyCreditsGranted' in noGranted).toBe(false)
    expect(
      'monthlyCreditsGranted' in
        parseCommandCodeCreditsBody(
          body({ credits: { monthlyCredits: 10, monthlyCreditsGranted: 0 } }),
        ),
    ).toBe(false)
    expect(
      'monthlyCreditsGranted' in
        parseCommandCodeCreditsBody(
          body({ credits: { monthlyCredits: 10, monthlyCreditsGranted: -2 } }),
        ),
    ).toBe(false)
    expect(
      parseCommandCodeCreditsBody(
        body({ credits: { monthlyCredits: 10, monthlyCreditsGranted: '20' } }),
      ).monthlyCreditsGranted,
    ).toEqual(20)
  })

  it('defaults negative or missing balances to zero', () => {
    expect(
      parseCommandCodeCreditsBody(body({ credits: { monthlyCredits: 10 } })),
    ).toEqual({ monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: { monthlyCredits: 10, purchasedCredits: -1, freeCredits: -2 },
        }),
      ),
    ).toEqual({ monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 })
    expect(
      parseCommandCodeCreditsBody(
        body({
          credits: { monthlyCredits: 10, purchasedCredits: '2.5', freeCredits: '3' },
        }),
      ),
    ).toEqual({ monthlyCredits: 10, purchasedCredits: 2.5, freeCredits: 3 })
  })

  it('enforces the exact byte-size boundary', () => {
    expectCommandCodeError(
      () =>
        parseCommandCodeCreditsBody(
          body({
            credits: { monthlyCredits: 1 },
            padding: 'x'.repeat(COMMANDCODE_MAX_BODY_BYTES),
          }),
        ),
      'exceeds',
    )
    const creditsSkeleton = body({ credits: { monthlyCredits: 10 }, padding: '' })
    const exactCreditsBody = body({
      credits: { monthlyCredits: 10 },
      padding: 'x'.repeat(COMMANDCODE_MAX_BODY_BYTES - creditsSkeleton.length),
    })
    expect([
      Buffer.byteLength(exactCreditsBody),
      parseCommandCodeCreditsBody(exactCreditsBody).monthlyCredits,
    ]).toEqual([COMMANDCODE_MAX_BODY_BYTES, 10])
    expectCommandCodeError(
      () =>
        parseCommandCodeCreditsBody(
          body({
            credits: { monthlyCredits: 10 },
            padding: '中'.repeat(Math.ceil(COMMANDCODE_MAX_BODY_BYTES / 3) + 1),
          }),
        ),
      'exceeds',
    )
  })

  it('rejects non-object or non-text response bodies', () => {
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody('<html>'),
      'not valid JSON',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody('[1,2]'),
      'not a JSON object',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody('null'),
      'not a JSON object',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody('"str"'),
      'not a JSON object',
    )
    expectCommandCodeError(
      () => parseCommandCodeCreditsBody(undefined as unknown as string),
      'not text',
    )
  })
})

describe('Command Code subscription parsing', () => {
  it('parses a complete subscription and ignores extra fields', () => {
    expect(
      parseCommandCodeSubscriptionsBody(
        body({
          success: true,
          data: {
            planId: 'individual-pro',
            status: 'active',
            currentPeriodStart: '2026-11-01T00:00:00Z',
            currentPeriodEnd: '2026-12-01T00:00:00Z',
            cancelAtPeriodEnd: true,
            internalFlag: 'ignore',
            price: 123,
          },
        }),
      ),
    ).toEqual({
      planId: 'individual-pro',
      status: 'active',
      currentPeriodStart: '2026-11-01T00:00:00.000Z',
      currentPeriodEnd: '2026-12-01T00:00:00.000Z',
      cancelAtPeriodEnd: true,
    })
  })

  it('treats null data as the free plan', () => {
    expect(
      parseCommandCodeSubscriptionsBody(body({ success: true, data: null })),
    ).toBeNull()
  })

  it('validates the response envelope', () => {
    expectCommandCodeError(
      () => parseCommandCodeSubscriptionsBody(body({ data: { planId: 'pro' } })),
      'not a boolean',
    )
    expectCommandCodeError(
      () =>
        parseCommandCodeSubscriptionsBody(
          body({ success: 'true', data: { planId: 'pro' } }),
        ),
      'not a boolean',
    )
    expectCommandCodeError(
      () =>
        parseCommandCodeSubscriptionsBody(body({ success: false, data: { planId: 'pro' } })),
      'success is false',
    )
    expectCommandCodeError(
      () => parseCommandCodeSubscriptionsBody(body({ success: true })),
      'data is missing or not an object',
    )
    expectCommandCodeError(
      () =>
        parseCommandCodeSubscriptionsBody(body({ success: true, data: 'x' })),
      'data is missing or not an object',
    )
    expectCommandCodeError(
      () => parseCommandCodeSubscriptionsBody(body({ success: true, data: [] })),
      'data is missing or not an object',
    )
  })

  for (const planId of [undefined, '', '  ', 123]) {
    it(`requires a non-empty planId for ${JSON.stringify(planId)}`, () => {
      expectCommandCodeError(
        () =>
          parseCommandCodeSubscriptionsBody(
            body({ success: true, data: { planId } }),
          ),
        'planId is missing or empty',
      )
    })
  }

  it('applies defaults and normalizes period timestamps', () => {
    expect(
      parseCommandCodeSubscriptionsBody(
        body({ success: true, data: { planId: 'go' } }),
      ),
    ).toEqual({
      planId: 'go',
      status: '',
      currentPeriodStart: '',
      currentPeriodEnd: '',
      cancelAtPeriodEnd: false,
    })
    const stringCancel = parseCommandCodeSubscriptionsBody(
        body({
          success: true,
          data: { planId: 'go', cancelAtPeriodEnd: 'true' },
        }),
    )
    expect(stringCancel?.cancelAtPeriodEnd).toBe(false)
    const numberCancel = parseCommandCodeSubscriptionsBody(
        body({
          success: true,
          data: { planId: 'go', cancelAtPeriodEnd: 1 },
        }),
    )
    expect(numberCancel?.cancelAtPeriodEnd).toBe(false)
    const secondsEnd = parseCommandCodeSubscriptionsBody(
        body({
          success: true,
          data: { planId: 'go', currentPeriodEnd: 1790100955 },
        }),
    )
    expect(secondsEnd?.currentPeriodEnd).toEqual(secondIso)
    const stringEnd = parseCommandCodeSubscriptionsBody(
        body({
          success: true,
          data: { planId: 'go', currentPeriodEnd: '1790100955' },
        }),
    )
    expect(stringEnd?.currentPeriodEnd).toEqual(secondIso)
    expectCommandCodeError(
      () => parseCommandCodeSubscriptionsBody('<html>'),
      'not valid JSON',
    )
  })
})

describe('Command Code plan mappings', () => {
  it('maps known plan names and preserves unknown plan names', () => {
    expect([
      planDisplayName('individual-go'),
      planDisplayName('individual-goat'),
      planDisplayName('individual-pro'),
      planDisplayName('individual-pro-v1'),
      planDisplayName('individual-max'),
      planDisplayName('individual-ultra'),
      planDisplayName('Individual-PRO-V1'),
      planDisplayName('individual-team'),
      planDisplayName(''),
    ]).toEqual(['Go', 'GOAT', 'Pro', 'Pro', 'Max', 'Ultra', 'Pro', 'individual-team', ''])
    expect([
      planDisplayName('constructor'),
      planDisplayName('__proto__'),
      planDisplayName('__defineGetter__'),
    ]).toEqual(['constructor', '__proto__', '__defineGetter__'])
  })

  it('maps monthly credits without prototype-chain lookups', () => {
    expect([
      planMonthlyCredits('go'),
      planMonthlyCredits('go-v1'),
      planMonthlyCredits('goat'),
      planMonthlyCredits('pro'),
      planMonthlyCredits('individual-pro-v1'),
      planMonthlyCredits('max'),
      planMonthlyCredits('ultra'),
      planMonthlyCredits('INDIVIDUAL-GOAT'),
      planMonthlyCredits('unknown'),
    ]).toEqual([10, 10, 70, 30, 80, 150, 300, 70, undefined])
    expect([
      planMonthlyCredits('constructor'),
      planMonthlyCredits('__proto__'),
      planMonthlyCredits('__defineGetter__'),
    ]).toEqual([undefined, undefined, undefined])
  })
})
