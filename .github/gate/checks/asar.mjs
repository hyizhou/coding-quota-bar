// Audits the packaged app.asar for required runtime files, unwanted repository
// artifacts, and embedded secrets before release.

import { copyFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as asar from '@electron/asar';
import { runGitleaksCheck } from './gitleaks.mjs';

const FORBIDDEN_RULES = [
  { id: 'dotenv', pattern: /(^|\/)\.env($|\.)/ },
  { id: 'root-or-dev-config', pattern: /(^|\/)config(\.dev)?\.json$/ },
  { id: 'result-json', pattern: /result\.json$/ },
  { id: 'local-agent-docs', pattern: /(^|\/)(AGENTS|CLAUDE)\.md$/ },
  { id: 'development-directory', pattern: /^(\.github|docs|scripts|tools|tests|src)\// },
  { id: 'typescript-outside-dependencies', pattern: /\.ts$/, applies: (entry) => !entry.startsWith('node_modules/') },
  { id: 'source-map', pattern: /\.map$/, applies: (entry) => !entry.startsWith('node_modules/') },
];

function normalizeArchiveEntry(entry) {
  let normalized = String(entry).replaceAll('\\', '/');
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  return normalized;
}

function makeFailure(summary, errors, details) {
  return {
    id: 'asar-audit',
    status: 'FAIL',
    summary,
    ...(details ? { details } : {}),
    ...(errors.length ? { errors } : []),
  };
}

export async function runAsarAudit({ rootDir, asarPath } = {}) {
  const projectRoot = path.resolve(rootDir ?? process.cwd());
  const archive = path.resolve(asarPath ?? path.join(
    projectRoot,
    'release',
    'win-unpacked',
    'resources',
    'app.asar',
  ));
  const startedAt = Date.now();

  if (!existsSync(archive)) {
    return makeFailure(`app.asar is missing: ${archive}`, [`Archive not found: ${archive}`]);
  }

  let entries;
  try {
    entries = asar
      .listPackage(archive, { isPack: false })
      .map(normalizeArchiveEntry)
      .filter((entry) => entry.length > 0 && entry !== '.');
  } catch (error) {
    return makeFailure('Unable to inspect app.asar', [error?.message || String(error)]);
  }

  const entrySet = new Set(entries);
  const required = [
    'out/main/index.js',
    'out/preload/index.js',
    'out/renderer/index.html',
  ];
  const missingRequired = required.filter((entry) => !entrySet.has(entry));
  const hasUpdater = entries.some((entry) => entry.startsWith('node_modules/electron-updater/'));
  if (!hasUpdater) missingRequired.push('node_modules/electron-updater/<entry>');

  const forbidden = [];
  for (const entry of entries) {
    for (const rule of FORBIDDEN_RULES) {
      if (rule.pattern.test(entry) && (!rule.applies || rule.applies(entry))) {
        forbidden.push({ entry, rule: rule.id });
      }
    }
  }

  const extractDir = path.join(projectRoot, '.gate', `tmp-asar-${Date.now()}`);
  let secretScan;
  try {
    await mkdir(path.dirname(extractDir), { recursive: true });
    asar.extractAll(archive, extractDir);
    secretScan = await runGitleaksCheck({
      rootDir: projectRoot,
      targetDir: extractDir,
      mode: 'dir',
    });
  } catch (error) {
    secretScan = {
      id: 'gitleaks',
      status: 'FAIL',
      summary: 'Secret scan failed',
      errors: [error?.message || String(error)],
    };
  } finally {
    await rm(extractDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  const errors = [];
  if (missingRequired.length > 0) {
    errors.push(`Missing required entries: ${missingRequired.join(', ')}`);
  }
  if (forbidden.length > 0) {
    errors.push(`${forbidden.length} forbidden archive entr${forbidden.length === 1 ? 'y' : 'ies'} found`);
  }
  if (secretScan.status === 'FAIL') {
    errors.push('Secret scan failed');
    errors.push(...(secretScan.errors ?? []));
  }

  let manifestCopied = false;
  const sourceManifest = path.join(projectRoot, '.gate', 'version-manifest.json');
  const targetManifest = path.join(projectRoot, 'release', 'version-manifest.json');
  if (existsSync(sourceManifest)) {
    try {
      await mkdir(path.dirname(targetManifest), { recursive: true });
      await copyFile(sourceManifest, targetManifest);
      manifestCopied = true;
    } catch (error) {
      errors.push(`Unable to copy version manifest: ${error?.message || String(error)}`);
    }
  }

  const details = {
    archive,
    entryCount: entries.length,
    requiredEntries: required,
    missingRequired,
    forbidden,
    secretScan: {
      id: secretScan.id,
      status: secretScan.status,
      summary: secretScan.summary,
    },
    manifestCopied,
  };

  if (errors.length > 0) {
    return makeFailure('app.asar audit failed', errors, details);
  }

  return {
    id: 'asar-audit',
    status: 'PASS',
    summary: `app.asar passed structure and secret audit (${entries.length} entries)`,
    details,
    durationMs: Date.now() - startedAt,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const asarArgumentIndex = process.argv.indexOf('--asar');
  const result = await runAsarAudit({
    rootDir: projectRoot,
    asarPath: asarArgumentIndex >= 0 ? process.argv[asarArgumentIndex + 1] : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}
