// Downloads or accepts a previous NSIS release, seeds a legacy single-account
// config, upgrades it with the current installer, and verifies version plus
// config migration.

import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  awaitExit,
  evaluateCdp,
  findNsisInstaller,
  getTwoFreeTcpPorts,
  queryInstallState,
  readJson,
  silentInstall,
  silentUninstall,
  spawnProcess,
} from './nsis-lifecycle.mjs';

const EXECUTABLE_NAME = 'Coding Quota Bar.exe';

function addError(errors, message) {
  if (!errors.includes(message)) errors.push(message);
}

async function readJsonIfExists(filePath) {
  try {
    return await readJson(filePath);
  } catch {
    return null;
  }
}

async function resolvePreviousInstaller(rootDir) {
  const configured = process.env.CQB_GATE_PREV_INSTALLER;
  if (configured) {
    if (!existsSync(configured)) throw new Error(`Previous installer not found: ${configured}`);
    return { filePath: path.resolve(configured), downloaded: false };
  }

  const headers = {
    'User-Agent': 'coding-quota-bar-native-gate',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch('https://api.github.com/repos/hyizhou/coding-quota-bar/releases/latest', {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub latest release request failed with HTTP ${response.status}`);
  const release = await response.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const executables = assets.filter((asset) => typeof asset?.browser_download_url === 'string'
    && asset.browser_download_url.toLowerCase().endsWith('.exe'));
  const asset = executables.find((item) => String(item.name || '').toLowerCase().includes('setup'))
    || executables[0];
  if (!asset) throw new Error('Latest GitHub release has no executable asset');

  const gateDirectory = path.join(rootDir, '.gate');
  await mkdir(gateDirectory, { recursive: true });
  const target = path.join(gateDirectory, 'prev-installer.exe');
  const download = await fetch(asset.browser_download_url, {
    headers: { 'User-Agent': headers['User-Agent'] },
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!download.ok || !download.body) {
    throw new Error(`Previous installer download failed with HTTP ${download.status}`);
  }
  await pipeline(Readable.fromWeb(download.body), createWriteStream(target));
  const downloadedStat = await stat(target);
  if (downloadedStat.size < 1024) throw new Error('Downloaded previous installer is unexpectedly small');
  return { filePath: target, downloaded: true, assetName: asset.name };
}

async function killProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  child.kill('SIGKILL');
  await awaitExit(child, 5_000);
}

function assertMigratedConfig(config, expectedProvider) {
  const provider = config?.providers?.[expectedProvider];
  if (!provider || typeof provider !== 'object') return ['Seeded provider was not retained'];
  if (!Array.isArray(provider.accounts) || provider.accounts.length !== 1) {
    return [`Provider ${expectedProvider} did not migrate to exactly one account`];
  }
  return [];
}

export async function runNsisUpgrade({ rootDir, installerPath } = {}) {
  const startedAt = Date.now();
  const errors = [];
  const checks = {};
  const projectRoot = path.resolve(rootDir || process.cwd());
  let previousInstaller;
  let currentInstaller;
  let appChild = null;
  let uninstallStarted = false;
  let configDirectory;
  let configPath;
  let packageJson;

  try {
    packageJson = await readJson(path.join(projectRoot, 'package.json'));
    if (typeof packageJson?.version !== 'string') throw new Error('Unable to read package.json version');
    previousInstaller = await resolvePreviousInstaller(projectRoot);
    checks.previousInstaller = {
      path: previousInstaller.filePath,
      downloaded: previousInstaller.downloaded,
      ...(previousInstaller.assetName ? { assetName: previousInstaller.assetName } : {}),
    };
    await silentInstall(previousInstaller.filePath);

    configDirectory = path.join(process.env.APPDATA || '', 'coding-quota-bar');
    configPath = path.join(configDirectory, 'config.json');
    const seeded = await readFile(configPath, 'utf8').catch(() => null);
    if (!seeded) {
      await mkdir(configDirectory, { recursive: true });
      await writeFile(
        configPath,
        `${JSON.stringify({
          autoCheckUpdate: false,
          providers: {
            zhipu: {
              enabled: true,
              apiKey: 'cqb-gate-legacy-placeholder',
            },
          },
        }, null, 2)}\n`,
        'utf8',
      );
    }
    const seedBeforeUpgrade = await readJsonIfExists(configPath);
    if (seedBeforeUpgrade?.autoCheckUpdate !== false) throw new Error('Legacy config seed was not written');

    currentInstaller = await findNsisInstaller(projectRoot, installerPath);
    checks.currentInstaller = currentInstaller;
    await silentInstall(currentInstaller);

    const [cdpPort] = await getTwoFreeTcpPorts();
    const installedState = await queryInstallState(projectRoot);
    const installedExe = path.join(installedState.installDir, EXECUTABLE_NAME);
    appChild = spawnProcess(installedExe, [`--remote-debugging-port=${cdpPort}`]);
    const rendererUrl = `http://127.0.0.1:${cdpPort}/json`;
    const buildInfo = await evaluateCdp(rendererUrl, 'window.electronAPI.getBuildInfo()', {
      awaitPromise: true,
    });
    checks.buildInfo = buildInfo;
    if (buildInfo?.version !== packageJson.version) {
      addError(errors, `Upgraded version ${buildInfo?.version} does not match package.json ${packageJson.version}`);
    }

    appChild.kill('SIGTERM');
    await awaitExit(appChild, 10_000);
    appChild = null;
    const migratedConfig = await waitForConfig(configPath);
    checks.migratedConfig = {
      exists: existsSync(configPath),
      autoCheckUpdate: migratedConfig?.autoCheckUpdate,
      accounts: migratedConfig?.providers?.zhipu?.accounts?.length ?? 0,
    };
    if (!migratedConfig) addError(errors, 'config.json was removed or became unreadable after upgrade');
    else errors.push(...assertMigratedConfig(migratedConfig, 'zhipu'));
    if (migratedConfig?.autoCheckUpdate !== false) addError(errors, 'autoCheckUpdate=false did not survive upgrade');

    uninstallStarted = true;
    const uninstallState = await queryInstallState(projectRoot);
    await silentUninstall(uninstallState);
    const cleaned = await queryInstallState(projectRoot);
    checks.uninstall = {
      registryRemoved: cleaned.entries.length === 0,
      exeRemoved: !cleaned.exeExists,
    };
    if (!checks.uninstall.registryRemoved || !checks.uninstall.exeRemoved) {
      addError(errors, 'Upgraded NSIS package was not uninstalled cleanly');
    }
  } catch (error) {
    addError(errors, error?.message || String(error));
  } finally {
    await killProcess(appChild);
    if (!uninstallStarted) {
      try {
        const current = await queryInstallState(projectRoot);
        await silentUninstall(current);
      } catch {
        // Preserve the original verification failure.
      }
    }
  }

  return {
    id: 'nsis-upgrade',
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    summary: errors.length === 0
      ? 'NSIS upgrade and config migration passed'
      : 'NSIS upgrade verification failed',
    details: { checks },
    ...(errors.length ? { errors } : {}),
    durationMs: Date.now() - startedAt,
  };
}

async function waitForConfig(filePath) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const value = await readJsonIfExists(filePath);
    if (value) return value;
    await delay(250);
  }
  return null;
}

