// Pinned gitleaks acquisition and secret scanning for git history and target directories.

import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GITLEAKS_VERSION = 'v8.30.1';
const RELEASES = {
  win32: {
    url: 'https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_windows_x64.zip',
    sha256: 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
    archive: 'gitleaks.zip',
    binary: 'gitleaks.exe',
  },
  linux: {
    url: 'https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz',
    sha256: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
    archive: 'gitleaks.tar.gz',
    binary: 'gitleaks',
  },
};
const EXCLUDED_SEGMENTS = new Set([
  '.git', 'node_modules', 'out', 'release', '.gate', '.worktrees',
  '.playwright-cli', 'temp', 'scripts', 'docs', 'pr',
]);

function toolDirectory(rootDir) {
  return path.join(rootDir, '.gate', 'tools', 'gitleaks');
}

function localBinaryPath(rootDir) {
  const binary = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
  return path.join(toolDirectory(rootDir), binary);
}

async function verifyBinary(binaryPath) {
  await execFileAsync(binaryPath, ['--version'], { windowsHide: true, timeout: 10000 });
  return binaryPath;
}

async function findOnPath() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where.exe', ['gitleaks'], { windowsHide: true });
      const candidate = stdout.split(/\r?\n/).find(Boolean);
      return candidate ? await verifyBinary(candidate.trim()) : null;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync('sh', ['-c', 'command -v gitleaks'], { timeout: 5000 });
    const candidate = stdout.trim();
    return candidate ? await verifyBinary(candidate) : null;
  } catch {
    return null;
  }
}

function hashesMatch(buffer, expected) {
  const actual = createHash('sha256').update(buffer).digest();
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && actual.equals(wanted);
}

async function downloadArchive(url, archivePath) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (!response.ok) {
      throw new Error(`download failed with HTTP ${response.status}`);
    }
    await writeFile(archivePath, Buffer.from(await response.arrayBuffer()));
    return;
  } catch (error) {
    if (process.platform !== 'win32') {
      throw new Error(`gitleaks download failed: ${error.message}`);
    }
  }

  try {
    // curl inherits HTTPS_PROXY / HTTP_PROXY / ALL_PROXY from the environment automatically.
    await execFileAsync('curl.exe', [
      '-sL',
      '--fail',
      '--max-time',
      '60',
      '--connect-timeout',
      '15',
      '-o',
      archivePath,
      url,
    ], {
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`gitleaks download failed: ${error.message}`);
  }
}

async function extractArchive(archivePath, destination) {
  await execFileAsync('tar', ['-xf', archivePath, '-C', destination], {
    windowsHide: true,
    timeout: 120000,
  });
}

async function ensureGitleaks(rootDir) {
  const directory = toolDirectory(rootDir);
  const binary = localBinaryPath(rootDir);

  if (existsSync(binary)) {
    try {
      return await verifyBinary(binary);
    } catch {
      // A damaged local copy must not prevent retrieval of the pinned release.
    }
  }

  const fromPath = await findOnPath();
  if (fromPath) return fromPath;

  const release = RELEASES[process.platform];
  if (!release) {
    throw new Error(`gitleaks ${GITLEAKS_VERSION} has no pinned download for ${process.platform}`);
  }
  await mkdir(directory, { recursive: true });
  const archivePath = path.join(directory, release.archive);

  try {
    await downloadArchive(release.url, archivePath);
    const archive = await readFile(archivePath);
    if (!hashesMatch(archive, release.sha256)) {
      throw new Error('gitleaks archive SHA-256 mismatch');
    }
    await extractArchive(archivePath, directory);
    if (!existsSync(binary)) {
      throw new Error('gitleaks binary was not found after extraction');
    }
    if (process.platform !== 'win32') await chmod(binary, 0o755);
    return await verifyBinary(binary);
  } catch (error) {
    await rm(archivePath, { force: true });
    throw error;
  }
}

function safeChildMessage(error) {
  return String(error?.stderr || error?.message || error).slice(0, 1000);
}

async function runScan(binary, mode, target, reportPath, rootDir) {
  const args = [
    mode,
    '--no-banner',
    '--redact',
    '--report-format', 'json',
    '--report-path', reportPath,
  ];
  if (mode === 'git') args.push('--log-opts=HEAD');
  if (rootDir) {
    const ignorePath = path.join(rootDir, '.gitleaksignore');
    if (existsSync(ignorePath)) args.push('--gitleaks-ignore-path', ignorePath);
  }
  args.push(target);
  try {
    const { stderr } = await execFileAsync(binary, args, {
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, stderr: safeChildMessage({ stderr }) };
  } catch (error) {
    if (error?.code === 1) {
      return { code: 1, stderr: safeChildMessage(error) };
    }
    throw error;
  }
}

async function readReport(reportPath) {
  const text = await readFile(reportPath, 'utf8');
  if (!text.trim()) return [];
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('gitleaks report is not a JSON array');
  return parsed;
}

function finding(item, targetDir) {
  let file = String(item.File ?? item.file ?? '');
  if (path.isAbsolute(file) && file.startsWith(targetDir)) {
    file = path.relative(targetDir, file);
  }
  return {
    ruleID: String(item.RuleID ?? item.ruleID ?? 'unknown'),
    file: file.replaceAll('\\', '/'),
    startLine: Number(item.StartLine ?? item.startLine ?? 0),
    commit: String(item.Commit ?? item.commit ?? ''),
  };
}

async function listTrackedFiles(rootDir) {
  const { stdout } = await execFileAsync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      cwd: rootDir,
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return stdout
    .split('\0')
    .filter(Boolean)
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => {
      const segments = file.split('/');
      const base = segments.at(-1).toLowerCase();
      if (base === '.env' || /^config.*\.json$/.test(base)) return false;
      return !segments.slice(0, -1).some((segment) => EXCLUDED_SEGMENTS.has(segment));
    });
}

async function scanTrackedFiles(rootDir, binary, reportPath) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cqb-gitleaks-files-'));
  try {
    const files = await listTrackedFiles(rootDir);
    for (const file of files) {
      const source = path.join(rootDir, file);
      if (!existsSync(source)) continue;
      const target = path.join(temporary, file);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(source, target, { dereference: false });
    }
    const { code, stderr } = await runScan(binary, 'dir', temporary, reportPath, rootDir);
    const findings = (await readReport(reportPath)).map((item) => finding(item, temporary));
    return { code, stderr, findings };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export { ensureGitleaks };

export async function runGitleaksCheck({ rootDir, targetDir, mode = 'git' } = {}) {
  const startedAt = Date.now();
  const projectRoot = rootDir || process.cwd();
  const reports = [];

  try {
    const binary = await ensureGitleaks(projectRoot);

    if (mode === 'git') {
      await mkdir(path.join(projectRoot, '.gate'), { recursive: true });
      const historyDirectory = await mkdtemp(path.join(projectRoot, '.gate', 'gitleaks-history-'));
      try {
        const historyReport = path.join(historyDirectory, 'history.json');
        const history = await runScan(binary, 'git', projectRoot, historyReport, projectRoot);
        reports.push({
          kind: 'git-history',
          code: history.code,
          findings: (await readReport(historyReport)).map((item) => finding(item, projectRoot)),
          stderr: history.stderr,
        });
      } finally {
        await rm(historyDirectory, { recursive: true, force: true });
      }

      const treeDirectory = await mkdtemp(path.join(projectRoot, '.gate', 'gitleaks-tree-'));
      try {
        const treeReport = path.join(treeDirectory, 'tracked.json');
        const tree = await scanTrackedFiles(projectRoot, binary, treeReport);
        reports.push({ kind: 'tracked-working-tree', code: tree.code, findings: tree.findings, stderr: tree.stderr });
      } finally {
        await rm(treeDirectory, { recursive: true, force: true });
      }
    } else if (mode === 'dir') {
      await mkdir(path.join(projectRoot, '.gate'), { recursive: true });
      const directory = await mkdtemp(path.join(projectRoot, '.gate', 'gitleaks-dir-'));
      try {
        const report = path.join(directory, 'target.json');
        const scanTarget = targetDir || projectRoot;
        const scan = await runScan(binary, 'dir', scanTarget, report, projectRoot);
        reports.push({
          kind: 'dir',
          code: scan.code,
          findings: (await readReport(report)).map((item) => finding(item, scanTarget)),
          stderr: scan.stderr,
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } else {
      throw new Error(`Unsupported gitleaks check mode: ${mode}`);
    }

    const findings = reports.flatMap((scan) => scan.findings);
    return {
      id: 'gitleaks',
      status: findings.length > 0 ? 'FAIL' : 'PASS',
      summary:
        findings.length > 0
          ? `${findings.length} potential secret${findings.length === 1 ? '' : 's'} found`
          : `No secrets found (${GITLEAKS_VERSION}, ${mode})`,
      details: { scans: reports.map(({ kind, findings: items }) => ({ kind, count: items.length })) },
      errors: findings.length > 0 ? findings.map((item) => `${item.file}:${item.startLine} [${item.ruleID}] ${item.commit}`.trim()) : undefined,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      id: 'gitleaks',
      status: 'FAIL',
      summary: 'Gitleaks scan failed',
      errors: [safeChildMessage(error)],
      durationMs: Date.now() - startedAt,
    };
  }
}

export const __filename = fileURLToPath(import.meta.url);
