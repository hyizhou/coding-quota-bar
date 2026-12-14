// Runs packaged Electron smoke scenarios, records runtime versions, and writes
// the aggregate smoke result for the release gate.

import { mkdir, rename, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runScenario, SCENARIOS } from './scenarios.mjs';

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function resolveExpectedElectronVersion(rootDir) {
  const gateManifest = await readJsonIfExists(path.join(rootDir, '.gate', 'version-manifest.json'));
  if (typeof gateManifest?.electron?.version === 'string' && gateManifest.electron.version) {
    return gateManifest.electron.version;
  }
  const packageLock = await readJsonIfExists(path.join(rootDir, 'package-lock.json'));
  const version = packageLock?.packages?.['node_modules/electron']?.version;
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('Unable to determine expected Electron version from gate manifest or package-lock.json');
  }
  return version;
}

async function atomicWriteJson(filePath, value) {
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, filePath);
}

async function persistRuntimeVersions(rootDir, runtimeVersions) {
  if (!runtimeVersions) return;
  const gateDirectory = path.join(rootDir, '.gate');
  await mkdir(gateDirectory, { recursive: true });
  await atomicWriteJson(path.join(gateDirectory, 'runtime-versions.json'), runtimeVersions);

  const releaseDirectory = path.join(rootDir, 'release');
  if (!existsSync(releaseDirectory)) return;
  const manifestPath = path.join(releaseDirectory, 'version-manifest.json');
  const existing = await readJsonIfExists(manifestPath);
  await atomicWriteJson(manifestPath, {
    ...(existing && typeof existing === 'object' ? existing : {}),
    runtimeVersions,
  });
}

export async function runSmoke({ rootDir, exePath, noGui = false } = {}) {
  const startedAt = Date.now();
  const projectRoot = path.resolve(rootDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));

  if (noGui) {
    return {
      id: 'smoke',
      status: 'SKIPPED',
      summary: 'Electron smoke scenarios skipped in no-GUI mode',
      durationMs: Date.now() - startedAt,
    };
  }

  const executable = path.resolve(exePath ?? path.join(
    projectRoot,
    'release',
    'win-unpacked',
    'Coding Quota Bar.exe',
  ));
  if (!existsSync(executable)) {
    return {
      id: 'smoke',
      status: 'FAIL',
      summary: 'Electron smoke scenarios failed',
      errors: [`Packaged executable not found: ${executable}`],
      durationMs: Date.now() - startedAt,
    };
  }

  let expectedElectronVersion;
  let expectedVersion;
  try {
    expectedElectronVersion = await resolveExpectedElectronVersion(projectRoot);
    const packageJson = await readJsonIfExists(path.join(projectRoot, 'package.json'));
    expectedVersion = packageJson?.version;
    if (typeof expectedVersion !== 'string') throw new Error('Unable to read package.json version');
  } catch (error) {
    return {
      id: 'smoke',
      status: 'FAIL',
      summary: 'Electron smoke setup failed',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const smokeRoot = path.join(projectRoot, '.gate', `smoke-${stamp}-${process.pid}`);
  const failureRoot = path.join(projectRoot, '.gate', 'smoke-failures');
  await mkdir(failureRoot, { recursive: true });
  await mkdir(smokeRoot, { recursive: true });

  const results = [];
  for (const scenario of SCENARIOS) {
    results.push(await runScenario(scenario, {
      rootDir: projectRoot,
      exePath: executable,
      expectedElectronVersion,
      expectedVersion,
      smokeRoot,
      failureRoot,
    }));
  }

  const runtimeVersions = results
    .map((result) => result.runtimeVersions ?? result.details?.runtimeVersions)
    .find(Boolean);
  try {
    await persistRuntimeVersions(projectRoot, runtimeVersions);
  } catch (error) {
    results.push({
      id: 'runtime-version-persistence',
      status: 'FAIL',
      summary: 'Runtime version persistence failed',
      errors: [error?.message || String(error)],
    });
  }

  const failures = results.filter((result) => result.status === 'FAIL');
  if (failures.length === 0) {
    await rm(smokeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  const skipped = results.filter((result) => result.status === 'SKIPPED');
  const aggregateErrors = failures.flatMap((result) => result.errors ?? []);
  return {
    id: 'smoke',
    status: failures.length > 0 ? 'FAIL' : 'PASS',
    summary: failures.length > 0
      ? `Electron smoke scenarios failed (${failures.length} failure${failures.length === 1 ? '' : 's'}, ${results.length} total)`
      : `Electron smoke scenarios passed (${results.length} total, ${skipped.length} skipped)`,
    details: {
      expectedElectronVersion,
      expectedVersion,
      executable,
      scenarios: results,
      failureDirectory: failureRoot,
    },
    ...(aggregateErrors.length ? { errors: aggregateErrors } : {}),
    durationMs: Date.now() - startedAt,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const noGui = process.argv.includes('--no-gui');
  const executableIndex = process.argv.indexOf('--exe');
  const result = await runSmoke({
    rootDir: projectRoot,
    noGui,
    exePath: executableIndex >= 0 ? process.argv[executableIndex + 1] : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' || result.status === 'SKIPPED' ? 0 : 1;
}
