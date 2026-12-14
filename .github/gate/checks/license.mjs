// Production dependency license audit for the verification gate.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FORBIDDEN_LICENSE_PATTERN = /(?<![A-Z])(A?GPL|SSPL)\b/i;

function normalizeLicenses(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(normalizeLicenses);
  if (typeof value === 'string') return [value];
  if (typeof value === 'object' && typeof value.name === 'string') return [value.name];
  return [];
}

function licenseTexts(entry) {
  return [...normalizeLicenses(entry?.license), ...normalizeLicenses(entry?.licenses)];
}

function hasForbiddenLicense(texts) {
  return texts.some((license) => FORBIDDEN_LICENSE_PATTERN.test(license));
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function findLockEntry(lock, name, parentKey) {
  const packages = lock.packages || {};
  const candidates = [];
  if (parentKey) candidates.push(`${parentKey}/node_modules/${name}`);
  candidates.push(`node_modules/${name}`);
  for (const key of candidates) {
    const entry = packages[key];
    if (entry && !entry.dev) return { key, entry };
  }
  return null;
}

async function findManifest(rootDir, name, lockEntry) {
  if (lockEntry) return lockEntry;
  try {
    return await readJson(path.join(rootDir, 'node_modules', name, 'package.json'));
  } catch {
    return null;
  }
}

async function readRuntimeDependencyClosure(rootDir) {
  const [pkg, lock] = await Promise.all([
    readJson(path.join(rootDir, 'package.json')),
    readJson(path.join(rootDir, 'package-lock.json')),
  ]);

  const visited = new Set();
  const queue = Object.keys(pkg.dependencies || {}).map((name) => ({ name, parentKey: '' }));
  const packages = [];
  const errors = [];

  while (queue.length > 0) {
    const item = queue.shift();
    const identity = `${item.parentKey || 'root'}>${item.name}`;
    if (visited.has(identity)) continue;
    visited.add(identity);

    const lockResolution = findLockEntry(lock, item.name, item.parentKey);
    const entry = await findManifest(rootDir, item.name, lockResolution?.entry);
    const resolved = lockResolution || (entry ? { key: `node_modules/${item.name}` } : null);
    const name = entry?.name || item.name;
    const version = entry?.version || '';
    const texts = licenseTexts(entry);

    if (!entry) {
      errors.push(`Unable to resolve ${item.name} from package-lock.json`);
    }

    packages.push({ name, version, licenses: texts });

    const childNames = Object.keys(entry?.dependencies || {}).concat(
      Object.keys(entry?.optionalDependencies || {}),
    );
    for (const childName of childNames) {
      queue.push({ name: childName, parentKey: resolved?.key || 'node_modules' });
    }
  }

  return { packages, errors };
}

export async function runLicenseCheck({ rootDir } = {}) {
  const startedAt = Date.now();
  try {
    const directory = rootDir || process.cwd();
    const { packages, errors } = await readRuntimeDependencyClosure(directory);
    const uniquePackages = new Map();
    for (const item of packages) {
      uniquePackages.set(`${item.name}@${item.version}`, item);
    }
    const shipped = [...uniquePackages.values()];
    const violations = shipped
      .filter((item) => hasForbiddenLicense(item.licenses))
      .map((item) => `${item.name}@${item.version}: ${item.licenses.join(', ')}`);

    const licenseSet = new Set(shipped.flatMap((item) => item.licenses));
    return {
      id: 'license',
      status: violations.length > 0 ? 'FAIL' : 'PASS',
      summary:
        violations.length > 0
          ? `${violations.length} shipped runtime dependency uses a forbidden license`
          : `${shipped.length} shipped runtime dependencies passed license policy`,
      details: {
        count: shipped.length,
        licenses: [...licenseSet].sort(),
      },
      errors: violations.length > 0
        ? violations
        : errors.length > 0
          ? errors
          : undefined,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      id: 'license',
      status: 'FAIL',
      summary: 'License audit failed',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runLicenseCheck({ rootDir: process.cwd() });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}
