// Coordinates all native installation and MSIX checks, enforces the disposable
// machine guard, and writes the aggregate native gate report.

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { runNsisLifecycle } from './nsis-lifecycle.mjs';
import { runNsisUpgrade } from './nsis-upgrade.mjs';
import { runMsixCheck } from './msix-check.mjs';

const CHECK_IDS = ['nsis-lifecycle', 'nsis-upgrade', 'msix-check'];

function normalizeOnly(only) {
  if (only === null || only === undefined || only === '') return null;
  const aliases = {
    lifecycle: 'nsis-lifecycle',
    'nsis-lifecycle': 'nsis-lifecycle',
    upgrade: 'nsis-upgrade',
    'nsis-upgrade': 'nsis-upgrade',
    msix: 'msix-check',
    'msix-check': 'msix-check',
  };
  const normalized = aliases[String(only).toLowerCase()];
  if (!normalized) {
    throw new Error(`Unknown native check "${only}". Expected one of: ${CHECK_IDS.join(', ')}`);
  }
  return normalized;
}

async function atomicWriteJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, filePath);
}

function aggregate(id, startedAt, results, reportPath, guardPassed) {
  const failures = results.filter((item) => item.status === 'FAIL');
  const status = failures.length > 0
    ? 'FAIL'
    : results.every((item) => item.status === 'SKIPPED')
      ? 'SKIPPED'
      : 'PASS';
  return {
    id,
    status,
    summary: failures.length > 0
      ? `${failures.length} native check${failures.length === 1 ? '' : 's'} failed`
      : status === 'SKIPPED'
        ? 'No native checks ran'
        : `${results.length} native check${results.length === 1 ? '' : 's'} passed`,
    details: {
      disposableMachineGuard: guardPassed,
      reportPath,
      results,
    },
    ...(failures.length ? { errors: failures.flatMap((item) => item.errors || []) } : {}),
    durationMs: Date.now() - startedAt,
  };
}

export async function runNative({ rootDir, only } = {}) {
  // This must remain the first operation in runNative: this gate mutates the
  // real installer, registry, package, and certificate state.
  if (process.env.CQB_GATE_DISPOSABLE !== '1') {
    return {
      id: 'native',
      status: 'FAIL',
      exitCode: 2,
      summary: 'Refusing to run native tests without CQB_GATE_DISPOSABLE=1',
      errors: ['Set CQB_GATE_DISPOSABLE=1 only on a disposable Windows machine or inside CQBGate'],
    };
  }

  const startedAt = Date.now();
  const projectRoot = path.resolve(rootDir || path.resolve(process.cwd()));
  let reportPath = path.join(projectRoot, '.gate', 'native-report.json');
  try {
    const selectedOnly = normalizeOnly(only);
    const selected = selectedOnly
      ? [selectedOnly]
      : CHECK_IDS;
    const runners = {
      'nsis-lifecycle': () => runNsisLifecycle({ rootDir: projectRoot }),
      'nsis-upgrade': () => runNsisUpgrade({ rootDir: projectRoot }),
      'msix-check': () => runMsixCheck({ rootDir: projectRoot }),
    };
    const results = [];
    for (const checkId of selected) {
      try {
        const result = await runners[checkId]();
        results.push({
          id: checkId,
          status: result.status || 'FAIL',
          summary: result.summary || '',
          ...(result.details ? { details: result.details } : {}),
          ...(result.errors?.length ? { errors: result.errors } : {}),
          ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
        });
      } catch (error) {
        results.push({
          id: checkId,
          status: 'FAIL',
          summary: `${checkId} runner failed`,
          errors: [error?.message || String(error)],
        });
      }
    }
    await atomicWriteJson(reportPath, {
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date().toISOString(),
      disposableMachineGuard: true,
      results,
    });
    return aggregate('native', startedAt, results, reportPath, true);
  } catch (error) {
    const result = {
      id: 'native',
      status: 'FAIL',
      summary: 'Native gate setup failed',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
    try {
      await atomicWriteJson(reportPath, {
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date().toISOString(),
        disposableMachineGuard: true,
        results: [result],
      });
    } catch {
      // The returned error remains authoritative when report writing fails.
    }
    return {
      ...result,
      exitCode: 1,
    };
  }
}

async function runStandalone() {
  const scriptDirectory = path.dirname(new URL(import.meta.url).pathname === '' ? '.' : process.argv[1] || '.');
  const rootDir = path.resolve(scriptDirectory, '..', '..', '..');
  let only;
  for (let index = 2; index < process.argv.length; index += 1) {
    if (process.argv[index] === '--only') only = process.argv[++index];
    else throw new Error(`Unknown argument: ${process.argv[index]}`);
  }
  const result = await runNative({ rootDir, only });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.exitCode ?? (result.status === 'FAIL' ? 1 : 0);
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  try {
    await runStandalone();
  } catch (error) {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  }
}
