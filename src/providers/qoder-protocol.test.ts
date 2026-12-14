// Offline Vitest coverage for Qoder capture parsing, routing and response protocols.
import { describe, expect, it } from 'vitest'
import {
  detectSiteByHost,
  detectSiteByUrl,
  extractCookieHeader,
  normalizeHost,
  parseManualCapture,
  parseQoderCreditsHeatmapBody,
  parseQoderCreditsTrendBody,
  parseQoderUsageBody,
  shellTokenize,
} from './qoder-protocol'

function expectQoderError(call: () => unknown, messageIncludes: string): void {
  expect(call).toThrow(messageIncludes)
}

describe('Qoder site routing and capture parsing', () => {
  it('normalizes hosts and recognizes only valid Qoder endpoints', () => {
    expect(normalizeHost('  .WWW.Qoder.COM ')).toEqual('www.qoder.com')
    expect([
      detectSiteByHost('qoder.com'),
      detectSiteByHost('www.qoder.com'),
      detectSiteByHost('qoder.com.cn'),
      detectSiteByHost('.www.qoder.com.cn'),
    ]).toEqual(['international', 'international', 'china', 'china'])
    expect(detectSiteByHost('qoder.com:443')).toEqual('international')
    expect([
      detectSiteByHost('qoder.com:99999'),
      detectSiteByHost('evil.com'),
      detectSiteByHost('notqoder.com'),
    ]).toEqual([null, null, null])
    expect([
      detectSiteByUrl('https://www.qoder.com.cn/api/v2/me'),
      detectSiteByUrl('https://qoder.com/account/usage'),
      detectSiteByUrl('javascript:alert(1)'),
    ]).toEqual(['china', 'international', null])
  })

  it('tokenizes bash and cmd shell captures', () => {
    expect(
      shellTokenize("curl 'https://a.com/x' -H \"cookie: a=1; b=\\\"2\\\"\""),
    ).toEqual(['curl', 'https://a.com/x', '-H', 'cookie: a=1; b="2"'])
    expect(shellTokenize('curl https://a.com \\\n  -H x:1')).toEqual([
      'curl',
      'https://a.com',
      '-H',
      'x:1',
    ])
    expect(shellTokenize('curl https://a.com ^\r\n  -H x:1')).toEqual([
      'curl',
      'https://a.com',
      '-H',
      'x:1',
    ])
  })

  it('extracts cookies from common capture formats', () => {
    expect(
      extractCookieHeader("curl 'https://qoder.com/' -H 'Cookie: sid=abc; token=xyz'"),
    ).toEqual('sid=abc; token=xyz')
    expect(
      extractCookieHeader('GET /x HTTP/1.1\ncookie: a=1; b=2\nHost: qoder.com'),
    ).toEqual('a=1; b=2')
    expect(extractCookieHeader('curl https://qoder.com/ --cookie \'k=v\'')).toEqual('k=v')
    expect(extractCookieHeader('curl https://qoder.com/ -b k2=v2')).toEqual('k2=v2')
  })

  it('parses cURL captures and resolves routing conflicts', () => {
    const curlBash = [
      "curl 'https://qoder.com/api/v2/me/usages/big_model_credits?format=1' \\",
      "  -H 'accept: application/json, text/plain, */*' \\",
      "  -H 'cookie: qoder_sid=aaa; qoder_tok=bbb' \\",
      "  -H 'origin: https://qoder.com' \\",
      "  -H 'referer: https://qoder.com/account/usage'",
    ].join('\n')
    const r1 = parseManualCapture(curlBash)
    expect([r1.ok, r1.site, r1.cookieHeader, r1.cookieCount]).toEqual([
      true,
      'international',
      'qoder_sid=aaa; qoder_tok=bbb',
      2,
    ])

    const curlCmd =
      'curl "https://www.qoder.com.cn/api/v2/me/usages/big_model_credits" ^\r\n  -H "Cookie: s=1; t=2; u=3"'
    const r2 = parseManualCapture(curlCmd)
    expect([r2.ok, r2.site, r2.cookieCount]).toEqual([true, 'china', 3])

    const r3 = parseManualCapture(
      "VAR=1 OTHER=2 curl --url 'https://qoder.com.cn/x' -H 'Cookie: a=1'",
    )
    expect([r3.ok, r3.site, r3.cookieHeader]).toEqual([true, 'china', 'a=1'])

    const r4 = parseManualCapture(
      "curl 'https://qoder.com/x' -H 'Host: qoder.com.cn' -H 'Cookie: a=1'",
    )
    expect([r4.ok, r4.error]).toEqual([false, 'invalid'])

    const r5 = parseManualCapture(
      "curl 'https://qoder.com/x' 'https://qoder.com.cn/y' -H 'Cookie: a=1'",
    )
    expect([r5.ok, r5.error]).toEqual([false, 'invalid'])
  })

  it('parses HTTP requests and cookie-only captures', () => {
    const r6 = parseManualCapture(
      'GET https://qoder.com/api/v2/me/usages/big_model_credits HTTP/1.1\nCookie: h=1; i=2\nHost: qoder.com',
    )
    expect([r6.ok, r6.site, r6.cookieCount]).toEqual([true, 'international', 2])

    const r7 = parseManualCapture(
      'GET /api/v2/me/usages/big_model_credits HTTP/1.1\nHost: www.qoder.com.cn\ncookie: j=1',
    )
    expect([r7.ok, r7.site, r7.cookieHeader]).toEqual([true, 'china', 'j=1'])

    const r8 = parseManualCapture(
      'GET /x HTTP/1.1\nHost: qoder.com\nHost: qoder.com.cn\nCookie: a=1',
    )
    expect([r8.ok, r8.error]).toEqual([false, 'invalid'])

    const r9 = parseManualCapture('sid=abc; token=def')
    expect([r9.ok, r9.site, r9.cookieCount]).toEqual([true, 'international', 2])

    const r10 = parseManualCapture('sid=abc; domain=qoder.com.cn')
    expect([r10.ok, r10.site]).toEqual([true, 'china'])

    const r11 = parseManualCapture('a=1; domain=evil.com')
    expect([r11.ok, r11.error]).toEqual([false, 'invalid'])

    const r12 = parseManualCapture('a=1; domain=qoder.com; domain=qoder.com.cn')
    expect([r12.ok, r12.error]).toEqual([false, 'invalid'])

    const r13 = parseManualCapture('')
    expect([r13.ok, r13.error]).toEqual([false, 'empty'])
  })
})

describe('Qoder usage response parsing', () => {
  it('merges camelCase and snake_case quotas', () => {
    const docExample = {
      totalQuota: {
        quotaSummary: {
          usedValue: 120.5,
          limitValue: 500,
          remainingValue: 379.5,
          usagePercentage: 24.1,
          unit: 'credits',
        },
      },
      sharedQuota: { quota_summary: { used_value: 10, limit_value: 100 } },
      nextResetAt: '2026-10-01T00:00:00Z',
    }
    const s1 = parseQoderUsageBody(docExample)
    expect([
      s1.usedCredits,
      s1.totalCredits,
      s1.remainingCredits,
      s1.usagePercentage,
      s1.unit,
      s1.resetsAt,
    ]).toEqual([130.5, 600, 469.5, 21.75, 'credits', '2026-10-01T00:00:00.000Z'])

    const s2 = parseQoderUsageBody({
      totalQuota: { quotaSummary: { usedValue: 30, limitValue: 120 } },
    })
    expect([s2.remainingCredits, s2.usagePercentage]).toEqual([90, 25])

    const s3 = parseQoderUsageBody({
      total_quota: {
        quota_summary: { used_value: '42.5', limit_value: '100', usage_percentage: 50 },
      },
    })
    expect([
      s3.usedCredits,
      s3.totalCredits,
      s3.remainingCredits,
      s3.usagePercentage,
    ]).toEqual([42.5, 100, 57.5, 50])
  })

  it('normalizes reset timestamps', () => {
    const usage = (nextResetAt: unknown) => ({
      totalQuota: { quotaSummary: { usedValue: 1, limitValue: 10 } },
      nextResetAt,
    })
    expect(parseQoderUsageBody(usage(1759276800)).resetsAt).toEqual(
      '2025-10-01T00:00:00.000Z',
    )
    expect(parseQoderUsageBody(usage(1759276800000)).resetsAt).toEqual(
      '2025-10-01T00:00:00.000Z',
    )
    expect(parseQoderUsageBody(usage('2026-10-01T00:00:00.123Z')).resetsAt).toEqual(
      '2026-10-01T00:00:00.123Z',
    )
    expect(
      parseQoderUsageBody({
        totalQuota: { quotaSummary: { usedValue: 1, limitValue: 10 } },
      }).resetsAt,
    ).toBeNull()
  })

  it('validates quota values and extracts the user id', () => {
    expectQoderError(
      () =>
        parseQoderUsageBody({
          totalQuota: { quotaSummary: { usedValue: -1, limitValue: 10 } },
        }),
      'negative',
    )
    expectQoderError(
      () =>
        parseQoderUsageBody({
          totalQuota: { quotaSummary: { usedValue: 1, limitValue: 0 } },
        }),
      'inconsistent zero-limit',
    )
    const s8 = parseQoderUsageBody({
      totalQuota: { quotaSummary: { usedValue: 0, limitValue: 0 } },
    })
    expect([s8.usagePercentage, s8.totalCredits]).toEqual([100, 0])

    const s9 = parseQoderUsageBody({
      user_id: 'user-1',
      total_quota: { quota_summary: { used_value: 12, limit_value: 100 } },
    })
    expect(s9.userId).toEqual('user-1')
    expectQoderError(() => parseQoderUsageBody({ foo: 1 }), 'missing totalQuota.quotaSummary')
    expectQoderError(
      () =>
        parseQoderUsageBody({
          totalQuota: { quotaSummary: { usedValue: 1, limitValue: 2 } },
          sharedQuota: {},
        }),
      'missing sharedQuota.quotaSummary',
    )
  })
})

describe('Qoder account statistics parsing', () => {
  it('sorts and filters daily trend points', () => {
    const trend = parseQoderCreditsTrendBody({
      groupBy: 'all',
      total: 31.25,
      peak: 12.5,
      peakDate: '2026-09-22',
      avgCreditsPerSession: 1.5,
      avgCreditsPerConversation: 3.25,
      trend: [
        {
          date: '2026-09-22',
          groupKey: 'ALL',
          credits: 12.5,
          referenceCost: 0.5,
          messageCount: 8,
        },
        { date: '2026-09-21', credits: '18.75', reference_cost: '0.75', message_count: '12' },
        { date: 'invalid', credits: 9 },
        { credits: 3 },
      ],
    })
    expect(trend).toEqual({
      points: [
        { date: '2026-09-21', credits: 18.75, referenceCost: 0.75, messageCount: 12 },
        { date: '2026-09-22', credits: 12.5, referenceCost: 0.5, messageCount: 8 },
      ],
      total: 31.25,
      peak: 12.5,
      peakDate: '2026-09-22',
      avgCreditsPerSession: 1.5,
      avgCreditsPerConversation: 3.25,
    })

    const localTrend = parseQoderCreditsTrendBody({
      trend: [
        { date: '2026-09-21', credits: 4 },
        { date: '2026-09-22', credits: 6 },
      ],
    })
    expect([localTrend.total, localTrend.peak, localTrend.peakDate]).toEqual([
      10,
      6,
      '2026-09-22',
    ])
  })

  it('sorts and filters heatmap items', () => {
    const heatmap = parseQoderCreditsHeatmapBody({
      year: 2026,
      unit: 'credits',
      levels: [1, 2, 3, 4],
      items: [
        { date: '2026-09-22', value: 3.17 },
        { date: '2026-09-21', value: '0' },
        { date: 'bad', value: 9 },
      ],
    })
    expect(heatmap).toEqual({
      year: 2026,
      unit: 'credits',
      levels: [1, 2, 3, 4],
      items: [
        { date: '2026-09-21', value: 0 },
        { date: '2026-09-22', value: 3.17 },
      ],
      total: 3.17,
    })
  })

  it('rejects missing trend and heatmap arrays', () => {
    expectQoderError(() => parseQoderCreditsTrendBody({}), 'missing trend')
    expectQoderError(() => parseQoderCreditsHeatmapBody({}), 'missing heatmap items')
  })
})
