// Layered verification gate check for npm, Electron, Node, and GitHub Action vulnerabilities.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HTTP_TIMEOUT_MS = 25_000;
const OSV_BATCH_SIZE = 500;
const VULN_FETCH_CONCURRENCY = 10;
const OSV_BATCH_URL = 'https://api.osv.dev/v1/querybatch';
const OSV_VULN_URL = 'https://api.osv.dev/v1/vulns';
const GITHUB_ACTIONS_ECOSYSTEM = 'GitHub Actions';
const EXEMPTIONS_RELATIVE_PATH = path.join('.github', 'gate', 'vuln-exemptions.json');

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
}

function parseSemver(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(left, right) {
  const leftSemver = parseSemver(left);
  const rightSemver = parseSemver(right);
  if (!leftSemver || !rightSemver) return null;
  for (const field of ['major', 'minor', 'patch']) {
    if (leftSemver[field] !== rightSemver[field]) {
      return leftSemver[field] < rightSemver[field] ? -1 : 1;
    }
  }
  return 0;
}

export function isWithinLastKnownRange(version, rangeExpr) {
  if (typeof version !== 'string' || typeof rangeExpr !== 'string') return false;
  const match = /^(<=?)\s*(v?\d+\.\d+\.\d+(?:[-+].*)?)$/.exec(rangeExpr.trim());
  if (!match) return false;
  const comparison = compareSemver(version, match[2]);
  return comparison !== null && (match[1] === '<' ? comparison < 0 : comparison <= 0);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isDateBefore(value, reference) {
  return new Date(`${value}T00:00:00.000Z`) < new Date(`${reference}T00:00:00.000Z`);
}

function packageNameFromLockPath(packagePath) {
  const segments = [...packagePath.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
  const lastSegment = segments.at(-1);
  return lastSegment?.[1];
}

function extractActionUses(line) {
  const match = line.match(/^\s*(?:-\s+)?['"]?uses['"]?\s*:\s*(.+?)(?:\s+#.*)?$/);
  if (!match) return null;
  let value = match[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  }
  return value.trim();
}

function scanGithubActionFile(relativeFile, absoluteFile) {
  const content = readFileSync(absoluteFile, 'utf8');
  const actions = [];
  content.split(/\r?\n/).forEach((line, index) => {
    const usesValue = extractActionUses(line);
    if (usesValue === null) return;
    if (usesValue.length === 0 || usesValue.startsWith('./') || usesValue.startsWith('../') || usesValue.startsWith('docker://')) {
      return;
    }

    const atIndex = usesValue.lastIndexOf('@');
    const referenceWithoutRef = atIndex > 0 ? usesValue.slice(0, atIndex) : '';
    const ref = atIndex > 0 ? usesValue.slice(atIndex + 1) : '';
    const ownerRepoMatch = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:\/[^@]+)?$/.exec(
      referenceWithoutRef,
    );
    if (!ownerRepoMatch || ref.length === 0) {
      throw new Error(`Invalid GitHub Action reference at ${relativeFile}:${index + 1}: ${usesValue}`);
    }

    actions.push({
      name: `${ownerRepoMatch[1]}/${ownerRepoMatch[2]}`,
      version: ref,
      file: relativeFile.replaceAll('\\', '/'),
      line: index + 1,
    });
  });
  return actions;
}

function readGithubActions(rootDir) {
  const workflowsDir = path.join(rootDir, '.github', 'workflows');
  if (!existsSync(workflowsDir) || !statSync(workflowsDir).isDirectory()) {
    return [];
  }

  return readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .flatMap((fileName) => scanGithubActionFile(path.posix.join('.github', 'workflows', fileName), path.join(workflowsDir, fileName)));
}

function writeManifestAtomically(manifestPath, manifest) {
  mkdirSync(path.dirname(manifestPath), { recursive: true });
  const temporaryPath = `${manifestPath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, manifestPath);
}

export function collectVersionInventory(rootDir) {
  const root = path.resolve(rootDir ?? process.cwd());
  const lockPath = path.join(root, 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  if (lock.packages === null || typeof lock.packages !== 'object') {
    throw new Error('package-lock.json does not contain a packages map');
  }

  const electronEntry = lock.packages['node_modules/electron'];
  const electronVersion = electronEntry?.version;
  assertNonEmptyString(electronVersion, 'Locked electron version');
  const electronSemver = parseSemver(electronVersion);
  if (!electronSemver) {
    throw new Error(`Locked electron version is not semantic semver: ${electronVersion}`);
  }

  const packageSet = new Map();
  for (const [packagePath, entry] of Object.entries(lock.packages)) {
    if (packagePath === '' || !entry || typeof entry.version !== 'string' || entry.version.length === 0) continue;
    const name = packageNameFromLockPath(packagePath);
    if (!name) continue;
    packageSet.set(`${name}@${entry.version}`, { name, version: entry.version });
  }

  const npmPackages = [...packageSet.values()].sort((left, right) =>
    left.name.localeCompare(right.name) || left.version.localeCompare(right.version, undefined, { numeric: true }),
  );
  const githubActions = readGithubActions(root).sort((left, right) =>
    left.file.localeCompare(right.file) || left.line - right.line || left.name.localeCompare(right.name),
  );

  const nodeVersion = process.versions.node;
  const nodeSemver = parseSemver(nodeVersion);
  if (!nodeSemver) {
    throw new Error(`Current Node version is not semantic semver: ${nodeVersion}`);
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    node: {
      version: nodeVersion,
      major: nodeSemver.major,
    },
    electron: {
      version: electronVersion,
      majorCycle: electronSemver.major,
    },
    npmPackageCount: npmPackages.length,
    npmPackages,
    githubActions,
  };
  writeManifestAtomically(path.join(root, '.gate', 'version-manifest.json'), manifest);
  return manifest;
}

function transientHttpFailure(status) {
  return status >= 500 && status <= 599;
}

function transientNetworkError(error) {
  return typeof error?.httpStatus !== 'number';
}

async function requestJson(url, { method = 'GET', body, timeoutMs = HTTP_TIMEOUT_MS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const responseText = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300);
        const error = new Error(`${method} ${url} returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`);
        error.httpStatus = response.status;
        if (attempt === 0 && transientHttpFailure(response.status)) {
          lastError = error;
          continue;
        }
        throw error;
      }

      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt === 0 && transientNetworkError(error)) continue;
      const reason = error?.cause?.code ?? error?.message ?? 'unknown error';
      throw new Error(`${method} ${url} failed: ${reason}`);
    }
  }
  throw new Error(`${method} ${url} failed after one retry: ${lastError?.message ?? 'unknown error'}`);
}

function validateActionRefs(actions, errors, warnings) {
  for (const action of actions) {
    const normalizedRef = action.version.toLowerCase();
    if (['main', 'master', 'latest'].includes(normalizedRef)) {
      errors.push(`${action.file}:${action.line} uses floating GitHub Action ref ${action.name}@${action.version}`);
      continue;
    }
    if (!/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(action.version)) {
      errors.push(`${action.file}:${action.line} does not use a full version tag for ${action.name}: ${action.version}`);
    }
  }
}

async function queryOsv(queries, errors) {
  const batches = [];
  for (let offset = 0; offset < queries.length; offset += OSV_BATCH_SIZE) {
    batches.push(queries.slice(offset, offset + OSV_BATCH_SIZE));
  }

  const matched = new Map();
  let queryErrors = 0;
  for (const [batchIndex, batch] of batches.entries()) {
    const response = await requestJson(OSV_BATCH_URL, {
      method: 'POST',
      body: JSON.stringify({
        queries: batch.map((query) => query.package.ecosystem === GITHUB_ACTIONS_ECOSYSTEM
          ? { package: query.package }
          : query),
      }),
    });
    if (response === null || typeof response !== 'object' || !Array.isArray(response.results)) {
      throw new Error(`OSV querybatch response ${batchIndex + 1}/${batches.length} is not a results array`);
    }
    if (response.results.length !== batch.length) {
      throw new Error(`OSV querybatch response ${batchIndex + 1}/${batches.length} has ${response.results.length} results for ${batch.length} queries`);
    }

    response.results.forEach((result, resultIndex) => {
      const query = batch[resultIndex];
      const packageKey = `${query.package.ecosystem}:${query.package.name}@${query.version}`;
      if (result?.error) {
        queryErrors += 1;
        errors.push(`OSV rejected query for ${packageKey}: ${result.error.message ?? JSON.stringify(result.error)}`);
        return;
      }
      for (const matchedVuln of Array.isArray(result?.vulns) ? result.vulns : []) {
        if (typeof matchedVuln?.id !== 'string' || matchedVuln.id.length === 0) {
          queryErrors += 1;
          errors.push(`OSV returned a vulnerability without an ID for ${packageKey}`);
          continue;
        }
        if (!matched.has(matchedVuln.id)) {
          matched.set(matchedVuln.id, {
            id: matchedVuln.id,
            vulnerability: matchedVuln,
            packages: new Map(),
          });
        }
        matched.get(matchedVuln.id).packages.set(packageKey, {
          name: query.package.name,
          version: query.version,
          ecosystem: query.package.ecosystem,
        });
      }
    });
  }

  return {
    batches,
    matched,
    queryErrors,
  };
}

async function fetchVulnerabilityDetails(id) {
  const vulnerability = await requestJson(`${OSV_VULN_URL}/${encodeURIComponent(id)}`);
  if (vulnerability === null || typeof vulnerability !== 'object' || vulnerability.id !== id) {
    throw new Error(`OSV vulnerability response for ${id} is invalid`);
  }
  return vulnerability;
}

async function fetchMatchedVulnerabilities(matched) {
  const ids = [...matched.keys()];
  for (let offset = 0; offset < ids.length; offset += VULN_FETCH_CONCURRENCY) {
    const chunk = ids.slice(offset, offset + VULN_FETCH_CONCURRENCY);
    await Promise.all(chunk.map(async (id) => {
      matched.get(id).vulnerability = await fetchVulnerabilityDetails(id);
    }));
  }
}

function severityFor(vulnerability) {
  const databaseSeverity = vulnerability.database_specific?.severity;
  if (typeof databaseSeverity === 'string' && databaseSeverity.length > 0) {
    return databaseSeverity;
  }
  const firstSeverity = Array.isArray(vulnerability.severity) ? vulnerability.severity[0] : undefined;
  return firstSeverity?.score ?? firstSeverity?.type ?? 'unknown';
}

function versionsIncludeActionVersion(versions, actionVersion) {
  const normalizedVersion = actionVersion.replace(/^v/, '');
  return (Array.isArray(versions) ? versions : [])
    .filter((version) => typeof version === 'string')
    .some((version) => version.replace(/^v/, '') === normalizedVersion);
}

function rangeCoversVersion(version, range, affected) {
  if (!range || (range.type !== 'ECOSYSTEM' && range.type !== 'SEMVER') || !Array.isArray(range.events)) {
    return false;
  }

  const introducedEvents = range.events.filter((event) => event && Object.hasOwn(event, 'introduced'));
  for (const introducedEvent of introducedEvents) {
    const introduced = introducedEvent.introduced;
    const introducedIndex = range.events.indexOf(introducedEvent);
    const closingEvent = range.events
      .slice(introducedIndex + 1)
      .find((event) => event && (Object.hasOwn(event, 'fixed') || Object.hasOwn(event, 'last_affected')));
    const afterIntroduced = introduced === '0' || (compareSemver(version, introduced) ?? Number.NEGATIVE_INFINITY) >= 0;
    if (!afterIntroduced) continue;

    if (!closingEvent) {
      const lastKnownRange = affected?.database_specific?.last_known_affected_version_range;
      if (typeof lastKnownRange === 'string' && lastKnownRange.trim().startsWith('<')) {
        if (isWithinLastKnownRange(version, lastKnownRange)) return true;
        continue;
      }
      return true;
    }
    if (Object.hasOwn(closingEvent, 'fixed')) {
      const comparison = compareSemver(version, closingEvent.fixed);
      if (comparison !== null && comparison < 0) return true;
    } else {
      const comparison = compareSemver(version, closingEvent.last_affected);
      if (comparison !== null && comparison <= 0) return true;
    }
  }
  return false;
}

export function isVersionAffectedByAdvisory(ecosystem, pkgName, pkgVersion, vuln) {
  if (!vuln || typeof pkgName !== 'string' || typeof pkgVersion !== 'string') return false;
  if (!parseSemver(pkgVersion)) return false;

  return (Array.isArray(vuln.affected) ? vuln.affected : []).some((affected) => {
    const affectedPackage = affected?.package;
    if (affectedPackage?.ecosystem !== ecosystem) return false;
    if (typeof affectedPackage.name !== 'string' || affectedPackage.name.toLowerCase() !== pkgName.toLowerCase()) {
      return false;
    }
    if (versionsIncludeActionVersion(affected.versions, pkgVersion)) return true;
    return (Array.isArray(affected.ranges) ? affected.ranges : []).some((range) =>
      rangeCoversVersion(pkgVersion, range, affected),
    );
  });
}

export function isActionVersionAffected(vulnerability, action) {
  if (!action || typeof action.name !== 'string' || typeof action.version !== 'string') return false;
  return isVersionAffectedByAdvisory(GITHUB_ACTIONS_ECOSYSTEM, action.name, action.version, vulnerability);
}

function dropUnaffectedVulnerabilities(matched) {
  for (const [id, item] of matched.entries()) {
    for (const [packageKey, affectedPackage] of [...item.packages.entries()]) {
      const isAffected = isVersionAffectedByAdvisory(
        affectedPackage.ecosystem,
        affectedPackage.name,
        affectedPackage.version,
        item.vulnerability,
      );
      if (!isAffected) item.packages.delete(packageKey);
    }
    if (item.packages.size === 0) matched.delete(id);
  }
}

function normalizeVulnerabilities(matched, errors) {
  const vulnerabilities = [];
  const withdrawn = [];
  for (const item of matched.values()) {
    const vulnerability = item.vulnerability;
    if (Boolean(vulnerability.withdrawn)) {
      withdrawn.push({ id: vulnerability.id, withdrawnAt: vulnerability.withdrawn });
      continue;
    }

    vulnerabilities.push({
      id: vulnerability.id,
      summary: typeof vulnerability.summary === 'string' ? vulnerability.summary : '',
      severity: severityFor(vulnerability),
      aliases: Array.isArray(vulnerability.aliases) ? vulnerability.aliases.filter((alias) => typeof alias === 'string') : [],
      packages: [...item.packages.values()].sort((left, right) =>
        left.ecosystem.localeCompare(right.ecosystem) || left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
      ),
    });
  }

  vulnerabilities.sort((left, right) => left.id.localeCompare(right.id));
  return { vulnerabilities, withdrawn };
}

function eolStatus(cycles, productName, version, today) {
  const semver = parseSemver(version);
  if (!semver) {
    return {
      supported: false,
      error: `${productName} version ${version} has no numeric major cycle`,
    };
  }

  const major = String(semver.major);
  const cycle = cycles.find((entry) => String(entry?.cycle) === major)
    ?? cycles.find((entry) => typeof entry?.cycle === 'string' && entry.cycle.startsWith(`${major}.`));
  if (!cycle) {
    return {
      supported: false,
      error: `${productName} cycle ${major} was not found in endoflife.date data`,
    };
  }

  if (cycle.eol === true) {
    return {
      supported: false,
      error: `${productName} ${version} cycle ${String(cycle.cycle)} is EOL`,
    };
  }

  if (typeof cycle.eol === 'string') {
    if (!isValidIsoDate(cycle.eol)) {
      return {
        supported: false,
        error: `${productName} cycle ${String(cycle.cycle)} has invalid EOL date ${cycle.eol}`,
      };
    }
    if (isDateBefore(cycle.eol, today)) {
      return {
        supported: false,
        error: `${productName} ${version} cycle ${String(cycle.cycle)} is EOL`,
      };
    }
  } else if (cycle.eol !== false) {
    return {
      supported: false,
      error: `${productName} cycle ${String(cycle.cycle)} has invalid EOL data`,
    };
  }

  return {
    supported: true,
    cycle: String(cycle.cycle),
    eol: cycle.eol,
  };
}

function nodeLatestPatchStatus(nodeVersion, releases, today, errors, warnings) {
  const current = parseSemver(nodeVersion);
  if (!current) {
    return {
      current: nodeVersion,
      behind: false,
      enforcement: 'unknown',
      error: `Current Node version cannot be compared: ${nodeVersion}`,
    };
  }

  const candidates = (Array.isArray(releases) ? releases : [])
    .map((release) => ({ release, semver: parseSemver(release?.version) }))
    .filter((candidate) => candidate.semver?.major === current.major);
  if (candidates.length === 0) {
    return {
      current: nodeVersion,
      major: current.major,
      behind: false,
      enforcement: 'unknown',
      error: `Node release line v${current.major}.x was not found in npmmirror release data`,
    };
  }

  const latest = candidates.reduce((left, right) => {
    if (right.semver.minor !== left.semver.minor) {
      return right.semver.minor > left.semver.minor ? right : left;
    }
    return right.semver.patch > left.semver.patch ? right : left;
  });
  const latestVersion = latest.release.version;
  const behind = current.minor < latest.semver.minor
    || (current.minor === latest.semver.minor && current.patch < latest.semver.patch);
  const strict = process.env.GITHUB_ACTIONS === 'true' || process.env.CQB_GATE_STRICT_NODE === '1';
  const status = {
    current: nodeVersion,
    major: current.major,
    latest: latestVersion,
    behind,
    enforcement: strict ? 'CI-blocking' : 'local-warning',
  };

  if (!behind) return status;
  if (strict) {
    errors.push(`CI Node v${nodeVersion} is behind latest patch ${latestVersion} in v${current.major}.x`);
  } else {
    const warning = `Node v${nodeVersion} is behind latest patch ${latestVersion} in v${current.major}.x; local runs are non-blocking`;
    status.warning = warning;
    warnings.push(warning);
  }
  return status;
}

function exemptionIdentifierMatches(exemption, vulnerability) {
  return exemption.id === vulnerability.id || vulnerability.aliases.includes(exemption.id);
}

function exemptionPackageMatches(exemption, vulnerability) {
  return vulnerability.packages.some((affected) => affected.name === exemption.package);
}

function readExemptions(rootDir, today, errors) {
  const exemptionPath = path.join(rootDir, EXEMPTIONS_RELATIVE_PATH);
  if (!existsSync(exemptionPath)) {
    errors.push(`Required exemptions file is missing: ${EXEMPTIONS_RELATIVE_PATH.replaceAll('\\', '/')}`);
    return [];
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(exemptionPath, 'utf8'));
  } catch (error) {
    errors.push(`Exemptions file is not valid JSON: ${error.message}`);
    return [];
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.exemptions)) {
    errors.push('Exemptions file must contain an "exemptions" array');
    return [];
  }

  const exemptions = [];
  parsed.exemptions.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object') {
      errors.push(`Exemption entry ${index + 1} must be an object`);
      return;
    }
    const invalidFields = [];
    for (const field of ['id', 'package', 'reason', 'reviewBy']) {
      if (typeof entry[field] !== 'string' || entry[field].trim().length === 0) invalidFields.push(field);
    }
    if (invalidFields.length > 0) {
      errors.push(`Exemption entry ${index + 1} has missing or empty fields: ${invalidFields.join(', ')}`);
      return;
    }
    if (!isValidIsoDate(entry.reviewBy)) {
      errors.push(`Exemption for ${entry.id} has invalid reviewBy date ${entry.reviewBy}`);
      return;
    }
    if (entry.reviewBy < today) {
      errors.push(`Exemption for ${entry.id} expired on ${entry.reviewBy}`);
    }
    exemptions.push(entry);
  });
  return exemptions;
}

function assessExemptions(vulnerabilities, exemptions, errors, exempted) {
  const blocking = [];
  for (const vulnerability of vulnerabilities) {
    const matchingExemptions = exemptions.filter((exemption) =>
      exemptionIdentifierMatches(exemption, vulnerability)
      && exemptionPackageMatches(exemption, vulnerability)
      && exemption.reviewBy >= todayIso(),
    );

    if (matchingExemptions.length > 0) {
      for (const exemption of matchingExemptions) {
        exempted.push({
          id: vulnerability.id,
          package: exemption.package,
          reason: exemption.reason,
          reviewBy: exemption.reviewBy,
        });
      }
      continue;
    }

    blocking.push(vulnerability);
    const affectedText = vulnerability.packages
      .map((affected) => `${affected.ecosystem}:${affected.name}@${affected.version}`)
      .join(', ');
    errors.push(`Unexempted vulnerability ${vulnerability.id} affects ${affectedText}`);
  }
  return blocking;
}

function failureResult(error, rootDir, startedAt, startedMs) {
  return {
    id: 'vuln-scan',
    status: 'FAIL',
    summary: `FAIL: vulnerability and support scan could not complete: ${error.message}`,
    details: {
      rootDir: path.resolve(rootDir ?? process.cwd()),
      generatedAt: startedAt,
    },
    errors: [`Data source or gate input unavailable: ${error.message}`],
    durationMs: Date.now() - startedMs,
  };
}

export async function runVulnScan({ rootDir } = {}) {
  const root = path.resolve(rootDir ?? process.cwd());
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const errors = [];
  const warnings = [];
  const exempted = [];

  let inventory;
  try {
    inventory = collectVersionInventory(root);
  } catch (error) {
    return failureResult(error, root, startedAt, startedMs);
  }

  validateActionRefs(inventory.githubActions, errors, warnings);
  const today = todayIso();

  try {
    const actionQueriesByIdentity = new Map(
      inventory.githubActions.map((action) => [action.name, action]),
    );
    const queries = [
      ...inventory.npmPackages.map((item) => ({
        package: { name: item.name, ecosystem: 'npm' },
        version: item.version,
      })),
      ...[...actionQueriesByIdentity.values()].map((action) => ({
        package: { name: action.name, ecosystem: GITHUB_ACTIONS_ECOSYSTEM },
        version: action.version,
      })),
    ];
    const osvScan = await queryOsv(queries, errors);
    await fetchMatchedVulnerabilities(osvScan.matched);
    dropUnaffectedVulnerabilities(osvScan.matched);
    const normalized = normalizeVulnerabilities(osvScan.matched, errors);
    const exemptions = readExemptions(root, today, errors);
    const blockingVulnerabilities = assessExemptions(normalized.vulnerabilities, exemptions, errors, exempted);

    const electronData = await requestJson('https://endoflife.date/api/electron.json');
    if (!Array.isArray(electronData)) throw new Error('endoflife.date electron response is not an array');
    const electronEol = eolStatus(electronData, 'Electron', inventory.electron.version, today);
    if (!electronEol.supported) errors.push(electronEol.error);

    const nodeData = await requestJson('https://endoflife.date/api/nodejs.json');
    if (!Array.isArray(nodeData)) throw new Error('endoflife.date nodejs response is not an array');
    const nodeEol = eolStatus(nodeData, 'Node', inventory.node.version, today);
    if (!nodeEol.supported) errors.push(nodeEol.error);

    const nodeReleases = await requestJson('https://cdn.npmmirror.com/binaries/node/index.json');
    if (!Array.isArray(nodeReleases)) throw new Error('npmmirror Node release response is not an array');
    const nodePatch = nodeLatestPatchStatus(inventory.node.version, nodeReleases, today, errors, warnings);
    if (nodePatch.error) errors.push(nodePatch.error);

    const summaryParts = [];
    if (blockingVulnerabilities.length === 0) {
      summaryParts.push('no blocking vulnerabilities');
    } else {
      summaryParts.push(`${blockingVulnerabilities.length} blocking vulnerabilit${blockingVulnerabilities.length === 1 ? 'y' : 'ies'}`);
    }
    summaryParts.push(`${normalized.withdrawn.length} withdrawn OSV ${normalized.withdrawn.length === 1 ? 'entry' : 'entries'} ignored`);
    if (electronEol.supported) summaryParts.push(`Electron ${inventory.electron.version} is supported`);
    if (nodeEol.supported) summaryParts.push(`Node ${inventory.node.version} is supported`);
    const status = errors.length === 0 ? 'PASS' : 'FAIL';

    return {
      durationMs: Date.now() - startedMs,
      id: 'vuln-scan',
      status,
      summary: `${status}: ${summaryParts.join('; ')}`,
      details: {
        generatedAt: startedAt,
        rootDir: root,
        inventory: {
          node: inventory.node,
          electron: inventory.electron,
          npmPackageCount: inventory.npmPackageCount,
          githubActionCount: inventory.githubActions.length,
          manifestPath: '.gate/version-manifest.json',
        },
        osv: {
          queryCount: queries.length,
          batchCount: osvScan.batches.length,
          matchedVulnerabilityCount: osvScan.matched.size,
          withdrawnCount: normalized.withdrawn.length,
          actionEcosystem: GITHUB_ACTIONS_ECOSYSTEM,
        },
        vulnerabilities: normalized.vulnerabilities,
        withdrawnVulnerabilities: normalized.withdrawn,
        exempted,
        eol: {
          electron: electronEol,
          node: nodeEol,
        },
        nodePatch,
        actionRefs: {
          total: inventory.githubActions.length,
        },
        warnings,
      },
      errors,
    };
  } catch (error) {
    return failureResult(error, root, startedAt, startedMs);
  }
}

function printHumanSummary(result, projectRoot) {
  console.log(`Vulnerability scan: ${result.status}`);
  console.log(`Summary: ${result.summary}`);
  console.log(`Version manifest: ${path.join(projectRoot, '.gate', 'version-manifest.json')}`);
  for (const warning of result.details.warnings ?? []) {
    console.log(`Warning: ${warning}`);
  }
  for (const error of result.errors) {
    console.error(`Error: ${error}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const projectRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..');
  try {
    const result = await runVulnScan({ rootDir: projectRoot });
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printHumanSummary(result, projectRoot);
    }
    process.exitCode = result.status === 'PASS' ? 0 : 1;
  } catch (error) {
    console.error(`Error: vulnerability scan crashed: ${error.message}`);
    process.exitCode = 1;
  }
}
