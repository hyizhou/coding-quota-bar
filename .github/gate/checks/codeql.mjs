// CI-side CodeQL status check used by the verification gate.

const DEFAULT_REPOSITORY = 'hyizhou/coding-quota-bar';
const API_VERSION = '2022-11-28';

function authHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': API_VERSION,
  };
}

async function requestJson(url, token) {
  let response;
  try {
    response = await fetch(url, { headers: authHeaders(token), signal: AbortSignal.timeout(30000) });
  } catch (error) {
    throw new Error(`GitHub API request failed: ${error.message}`);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.message || response.statusText || 'request failed';
    throw new Error(`GitHub API ${url} returned ${response.status}: ${message}`);
  }
  return body;
}

function repositoryFromEnvironment() {
  const repository = process.env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY;
  const [owner, repo] = repository.split('/', 2);
  if (!owner || !repo) throw new Error(`Invalid GITHUB_REPOSITORY: ${repository}`);
  return { owner, repo };
}

function toolName(analysis) {
  if (typeof analysis?.tool === 'string') return analysis.tool;
  return analysis?.tool?.name || analysis?.tool?.version?.tool?.name || '';
}

function alertMessage(alert) {
  return `#${alert.number} [${alert.severity}] ${alert.ruleId} (${alert.path}:${alert.line})`;
}

async function findAnalysis(baseUrl, token, expectedSha) {
  const url = `${baseUrl}/code-scanning/analyses?ref=refs/heads/main&per_page=10`;
  const analyses = await requestJson(url, token);
  if (!Array.isArray(analyses)) throw new Error('GitHub returned a non-array analyses response');
  return analyses.find(
    (analysis) => (analysis.commit_sha || analysis.commit) === expectedSha && toolName(analysis) === 'CodeQL',
  );
}

function alertItem(alert) {
  const instance = alert.most_recent_instance;
  const location = instance?.location;
  return {
    number: alert.number,
    ruleId: alert.rule?.id || 'unknown',
    severity: alert.rule?.security_severity_level || alert.rule?.severity || 'unknown',
    path: location?.path || '',
    line: Number(location?.start_line || 0),
  };
}

function isBlockingAlert(alert) {
  const securitySeverity = alert.rule?.security_severity_level?.toLowerCase();
  return securitySeverity === 'high' || securitySeverity === 'critical' || alert.rule?.severity === 'error';
}

export async function runCodeqlCheck({ rootDir } = {}) {
  const startedAt = Date.now();
  if (process.env.CQB_GATE_SKIP_CODEQL === '1') {
    return {
      id: 'codeql',
      status: 'SKIPPED',
      summary: 'Skipped via CQB_GATE_SKIP_CODEQL',
      durationMs: Date.now() - startedAt,
    };
  }
  if (process.env.GITHUB_ACTIONS !== 'true' && process.env.CQB_GATE_CHECK_CODEQL !== '1') {
    return {
      id: 'codeql',
      status: 'SKIPPED',
      summary: 'CI-only (runs in GitHub Actions)',
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (!token) throw new Error('GITHUB_TOKEN or GH_TOKEN is required for CodeQL');
    const { owner, repo } = repositoryFromEnvironment();
    const baseUrl = `https://api.github.com/repos/${owner}/${repo}`;
    const expectedSha = process.env.CQB_CODEQL_SHA || process.env.GITHUB_SHA;
    if (!expectedSha) throw new Error('GITHUB_SHA or CQB_CODEQL_SHA is required for CodeQL');

    let analysis = await findAnalysis(baseUrl, token, expectedSha);
    if (!analysis && process.env.CQB_CODEQL_SKIP_WAIT !== '1') {
      const deadline = Date.now() + 180000;
      while (!analysis && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
        analysis = await findAnalysis(baseUrl, token, expectedSha);
      }
    }
    if (!analysis) throw new Error(`No CodeQL analysis found for commit ${expectedSha}`);

    const alerts = await requestJson(
      `${baseUrl}/code-scanning/alerts?state=open&ref=refs/heads/main&per_page=100`,
      token,
    );
    if (!Array.isArray(alerts)) throw new Error('GitHub returned a non-array alerts response');
    const blocking = alerts.filter(isBlockingAlert).map(alertItem);

    return {
      id: 'codeql',
      status: blocking.length > 0 ? 'FAIL' : 'PASS',
      summary:
        blocking.length > 0
          ? `${blocking.length} high or critical CodeQL alert${blocking.length === 1 ? '' : 's'}`
          : 'No high or critical CodeQL alerts',
      details: { commit: expectedSha, openAlertsChecked: alerts.length, alerts: blocking },
      errors: blocking.length > 0 ? blocking.map(alertMessage) : undefined,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      id: 'codeql',
      status: 'FAIL',
      summary: 'CodeQL gate failed',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
  }
}
