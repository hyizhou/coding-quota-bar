// Unified verification-gate runner for pre-package, post-package, and native stages.

import { spawn } from 'node:child_process';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDirectory, '..', '..');
const isWindows = process.platform === 'win32';

function parseArguments(argv) {
  const options = {
    stage: null,
    json: false,
    strict: false,
    noGui: false,
    skipBuild: false,
    skipPackage: false,
    only: null,
    continueOnError: false,
  };
  for (let index = 2; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === 'pre' || value === 'post' || value === 'native') options.stage = value;
    else if (value === '--json') options.json = true;
    else if (value === '--strict') options.strict = true;
    else if (value === '--no-gui') options.noGui = true;
    else if (value === '--skip-build') options.skipBuild = true;
    else if (value === '--skip-package') options.skipPackage = true;
    else if (value === '--continue') options.continueOnError = true;
    else if (value === '--only') options.only = argv[++index] || null;
    else throw new Error(`Unknown argument: ${value}`);
  }
  if (!options.stage) throw new Error('Usage: node .github/gate/gate.mjs <pre|post|native> [options]');
  return options;
}

function runNpm(scriptName) {
  const command = isWindows ? process.env.ComSpec || 'cmd.exe' : 'npm';
  const args = isWindows ? ['/d', '/s', '/c', 'npm', 'run', scriptName] : ['run', scriptName];
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(command, args, {
      cwd: rootDir,
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', (error) => {
      resolve({
        status: 'FAIL',
        summary: `npm run ${scriptName} could not start: ${error.message}`,
        errors: [error.message],
        durationMs: Date.now() - startedAt,
      });
    });
    child.on('exit', (code, signal) => {
      const failed = code !== 0;
      resolve({
        status: failed ? 'FAIL' : 'PASS',
        summary: `npm run ${scriptName}${failed ? ` exited with ${signal || `code ${code}`}` : ''}`,
        errors: failed ? [`npm run ${scriptName} exited with ${signal || `code ${code}`}`] : undefined,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

async function importCheck(relativePath, functionName, args) {
  const module = await import(relativePath);
  return module[functionName](args);
}

async function preSteps(options) {
  const steps = [
    { id: 'typecheck', run: () => runNpm('typecheck') },
    { id: 'test', run: () => runNpm('test') },
    { id: 'build', run: () => runNpm('build') },
    {
      id: 'vuln-scan',
      run: () => importCheck('./checks/vuln-scan.mjs', 'runVulnScan', { rootDir }),
    },
    {
      id: 'license',
      run: () => importCheck('./checks/license.mjs', 'runLicenseCheck', { rootDir }),
    },
    {
      id: 'gitleaks',
      run: () => importCheck('./checks/gitleaks.mjs', 'runGitleaksCheck', { rootDir, mode: 'git' }),
    },
    {
      id: 'electron-security',
      run: () => importCheck('./checks/electron-security.mjs', 'runElectronSecurityCheck', { rootDir }),
    },
    {
      id: 'codeql',
      run: () => importCheck('./checks/codeql.mjs', 'runCodeqlCheck', { rootDir }),
    },
  ];
  if (options.skipBuild) {
    steps.splice(steps.findIndex((step) => step.id === 'build'), 1);
  }
  if (process.env.CQB_GATE_SKIP_CODEQL === '1') {
    steps.splice(steps.findIndex((step) => step.id === 'codeql'), 1);
  }
  return steps;
}

async function postSteps(options) {
  const steps = [
    {
      id: 'package',
      run: () => runNpm('package:win'),
    },
    {
      id: 'asar-audit',
      run: () => importCheck('./checks/asar.mjs', 'runAsarAudit', { rootDir }),
    },
    {
      id: 'update-manifest',
      run: () => importCheck('./checks/update-manifest.mjs', 'runUpdateManifestCheck', { rootDir }),
    },
    {
      id: 'smoke',
      run: () => importCheck('./smoke/run-smoke.mjs', 'runSmoke', { rootDir, noGui: options.noGui }),
    },
  ];
  if (options.skipPackage) {
    steps.splice(steps.findIndex((step) => step.id === 'package'), 1);
  }
  return steps;
}

async function nativeSteps(options) {
  return [{
    id: options.only || 'native',
    run: async () => importCheck('./native/run-native.mjs', 'runNative', { rootDir, only: options.only }),
  }];
}

async function selectedSteps(stage, options) {
  const steps = stage === 'pre'
    ? await preSteps(options)
    : stage === 'post'
      ? await postSteps(options)
      : await nativeSteps(options);
  return options.only && stage !== 'native'
    ? steps.filter((step) => step.id === options.only)
    : steps;
}

async function executeSteps(stage, options) {
  const steps = await selectedSteps(stage, options);
  const results = [];
  for (const step of steps) {
    if (options.only && stage === 'pre' && step.id !== options.only) continue;
    try {
      const result = normalizeResult(step.id, await step.run());
      results.push(result);
      if (result.status === 'FAIL' && !options.continueOnError) break;
    } catch (error) {
      results.push(normalizeResult(step.id, {
        status: 'FAIL',
        summary: `${step.id} runner failed`,
        errors: [error?.message || String(error)],
      }));
      if (!options.continueOnError) break;
    }
  }
  return results;
}

function normalizeResult(id, result) {
  return {
    id,
    status: result.status || 'FAIL',
    summary: result.summary || '',
    ...(result.details ? { details: result.details } : {}),
    ...(result.errors?.length ? { errors: result.errors } : {}),
    ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
    ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
  };
}

async function writeReport(stage, report) {
  const gateDirectory = path.join(rootDir, '.gate');
  await mkdir(gateDirectory, { recursive: true });
  const target = path.join(gateDirectory, `report-${stage}.json`);
  const temporary = `${target}.tmp`;
  await writeFile(temporary, JSON.stringify(report, null, 2));
  await rename(temporary, target);
}

function printResults(results) {
  for (const result of results) {
    const duration = String(result.durationMs ?? 0);
    console.log(`[${result.status}] ${result.id} (${duration}ms) - ${result.summary}`);
    for (const error of result.errors || []) console.log(`  ${error}`);
  }
  const skippedSteps = results.filter((result) => result.status === 'SKIPPED');
  if (skippedSteps.length > 0) {
    console.log(`Reminder: ${skippedSteps.length} step${skippedSteps.length === 1 ? '' : 's'} skipped.`);
  }
}

async function main() {
  const startedAt = Date.now();
  const options = parseArguments(process.argv);
  const results = await executeSteps(options.stage, options);
  const report = {
    stage: options.stage,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    results,
  };
  await writeReport(options.stage, report);

  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printResults(results);

  const failed = results.some((result) => result.status === 'FAIL');
  const skippedSteps = results.some((result) => result.status === 'SKIPPED');
  const propagatedExitCode = results.map((result) => result.exitCode).find(Number.isInteger);
  process.exitCode = propagatedExitCode ?? (failed || (options.strict && skippedSteps) ? 1 : 0);
}

try {
  await main();
} catch (error) {
  console.error(error?.message || String(error));
  process.exitCode = 1;
}
