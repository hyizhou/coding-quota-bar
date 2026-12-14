// Installs, exercises, and uninstalls the packaged NSIS build through its real
// registry entries, shortcuts, tray lifecycle, single-instance lock, and
// auto-start plumbing.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const PRODUCT_NAME = 'Coding Quota Bar';
const EXECUTABLE_NAME = `${PRODUCT_NAME}.exe`;
const APP_ID = 'top.hyizhou.codingquotabar';
const LOGIN_ITEM_NAME = 'electron.app.Coding Quota Bar';

export async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

export function psQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function runPowerShell(script, timeoutMs = 20_000) {
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    child.on('error', (error) => finish({ code: 127, stdout, stderr: `${stderr}${error.message}` }));
    child.on('close', (code) => finish({ code: code ?? 1, stdout, stderr }));
  });
}

export async function runPowerShellJson(script, timeoutMs = 20_000) {
  const result = await runPowerShell(`
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    ${script}
  `, timeoutMs);
  const value = result.code === 0 ? JSON.parse(result.stdout.trim() || 'null') : null;
  return { ...result, value };
}

export async function findNsisInstaller(rootDir, preferredPath) {
  if (preferredPath) {
    if (!existsSync(preferredPath)) throw new Error(`Installer not found: ${preferredPath}`);
    return path.resolve(preferredPath);
  }
  const releaseDirectory = path.join(rootDir, 'release');
  if (!existsSync(releaseDirectory)) throw new Error(`Release directory not found: ${releaseDirectory}`);
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.toLowerCase().includes('unpacked')) await walk(entryPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
        files.push(entryPath);
      }
    }
  }
  await walk(releaseDirectory);
  const candidates = files.filter((file) => {
    const name = path.basename(file);
    return name.toLowerCase().includes('uninstall') === false;
  });
  if (candidates.length === 0) throw new Error(`No NSIS installer found in ${releaseDirectory}`);
  const preferred = candidates.find((file) => path.basename(file).startsWith(`${PRODUCT_NAME} Setup `));
  return path.resolve(preferred || candidates[0]);
}

export function spawnProcess(file, args = [], options = {}) {
  const child = spawn(file, args, {
    stdio: options.stdio ?? 'ignore',
    windowsHide: options.windowsHide ?? false,
    detached: false,
    shell: false,
  });
  child.on('error', () => child.emit('exit', 127));
  return child;
}

export function awaitExit(child, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (timedOut, code = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut, code });
    };
    const timer = setTimeout(() => {
      child.removeAllListeners('close');
      finish(true);
    }, timeoutMs);
    child.on('error', () => finish(false, 127));
    child.on('close', (code) => finish(false, code));
  });
}

export async function waitFor(predicate, timeoutMs = 30_000, intervalMs = 500) {
  const startedAt = Date.now();
  let latest;
  while (Date.now() - startedAt < timeoutMs) {
    latest = await predicate();
    if (latest) return latest;
    await delay(intervalMs);
  }
  return latest;
}

export function cdpTargetsUrl(port, pathName = '/json') {
  return `http://127.0.0.1:${port}${pathName}`;
}

export async function getJsonEndpoints(url, timeoutMs = 30_000) {
  const endpoint = await waitFor(async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (!response.ok) return null;
      const value = await response.json();
      return Array.isArray(value) && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }, timeoutMs, 400);
  if (!endpoint) throw new Error(`Timed out waiting for CDP endpoint ${url}`);
  return endpoint;
}

export async function evaluateCdp(url, expression, options = {}) {
  const endpoints = await getJsonEndpoints(url, options.targetTimeoutMs ?? 5_000);
  const target = endpoints.find((item) => item.type === options.targetType)
    || (options.targetType ? null : endpoints[0]);
  if (!target?.webSocketDebuggerUrl) throw new Error(`CDP target has no debugger URL (${url})`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const onOpen = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error(`Unable to connect to ${url}`)); };
      const cleanup = () => {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
      };
      socket.addEventListener('open', onOpen, { once: true });
      socket.addEventListener('error', onError, { once: true });
    });
    return await new Promise((resolve, reject) => {
      const id = 1;
      const onMessage = (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.id !== id) return;
        socket.removeEventListener('message', onMessage);
        if (message.error) reject(new Error(message.error.message || 'CDP request failed'));
        else if (message.result?.exceptionDetails) {
          reject(new Error(message.result.exceptionDetails.exception?.description
            || message.result.exceptionDetails.text
            || 'CDP JavaScript evaluation failed'));
        } else resolve(message.result?.result?.value);
      };
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: {
          expression,
          returnByValue: true,
          awaitPromise: options.awaitPromise === true,
        },
      }));
    });
  } finally {
    try {
      socket.close();
    } catch {
      // Closing an already-failed debugging socket is harmless.
    }
  }
}

export async function getFreeTcpPort() {
  const { createServer } = await import('node:net');
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function getTwoFreeTcpPorts() {
  const first = await getFreeTcpPort();
  let second = await getFreeTcpPort();
  if (second === first) second = await getFreeTcpPort();
  return [first, second];
}

export async function queryInstallState(rootDir) {
  const localProgramDirectory = path.join(
    process.env.LOCALAPPDATA || '',
    'Programs',
    PRODUCT_NAME,
  );
  const result = await runPowerShellJson(`
    $entries = @(
      Get-ItemProperty -Path (
        'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
      ) -ErrorAction SilentlyContinue |
        Where-Object {
          ($_.DisplayName -like '*${PRODUCT_NAME}*') -or
          ($_.UninstallString -like '*${PRODUCT_NAME}*') -or
          ($_.UninstallString -like '*${APP_ID}*')
        } |
        Select-Object DisplayName, DisplayVersion, InstallLocation, UninstallString
    )
    $installDir = ${psQuote(localProgramDirectory)}
    foreach ($entry in @($entries)) {
      if ($entry.InstallLocation -and (Test-Path -LiteralPath (
        Join-Path $entry.InstallLocation ${psQuote(EXECUTABLE_NAME)}
      ) -PathType Leaf)) {
        $installDir = $entry.InstallLocation
        break
      }
    }
    $exePath = Join-Path $installDir ${psQuote(EXECUTABLE_NAME)}
    [pscustomobject]@{
      entries = @($entries)
      installDir = $installDir
      installDirExists = (Test-Path -LiteralPath $installDir -PathType Container)
      exeExists = (Test-Path -LiteralPath $exePath -PathType Leaf)
      userStartMenuShortcut = (Test-Path -LiteralPath (
        Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\${PRODUCT_NAME}.lnk'
      ) -PathType Leaf)
      commonStartMenuShortcut = (Test-Path -LiteralPath (
        Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs\\${PRODUCT_NAME}.lnk'
      ) -PathType Leaf)
    } | ConvertTo-Json -Compress -Depth 4
  `);
  if (result.code !== 0 || !result.value) {
    throw new Error(`Unable to query NSIS install state: ${result.stderr.trim() || `exit ${result.code}`}`);
  }
  return { ...result.value, localProgramDirectory, rootDir };
}

function addError(errors, message) {
  if (!errors.includes(message)) errors.push(message);
}

function instrumentExpression() {
  return `(() => {
  const electron = require('electron');
  const state = globalThis.__cqbGate ||= {
    trays: [], windows: [], notifications: [], notificationShowCalls: [],
  };
  function trackConstructor(name, key) {
    const original = electron[name];
    if (!original) return false;
    if (original.__cqbGateWrapped) return true;
    function Wrapped(...args) {
      const instance = new original(...args);
      state[key].push(instance);
      return instance;
    }
    Object.setPrototypeOf(Wrapped, original);
    Wrapped.prototype = original.prototype;
    Object.defineProperty(Wrapped, 'name', { value: original.name, configurable: true });
    Object.defineProperty(Wrapped, '__cqbGateWrapped', { value: true });
    electron[name] = Wrapped;
    return true;
  }
  const tray = trackConstructor('Tray', 'trays');
  const browserWindow = trackConstructor('BrowserWindow', 'windows');
  let notificationShow = false;
  if (electron.Notification) {
    const show = electron.Notification.prototype.show;
    if (show && !show.__cqbGateWrapped) {
      electron.Notification.prototype.show = function showInstrumented(...args) {
        state.notificationShowCalls.push({ at: Date.now() });
        return show.apply(this, args);
      };
      Object.defineProperty(electron.Notification.prototype.show, '__cqbGateWrapped', { value: true });
    }
    notificationShow = Boolean(electron.Notification.prototype.show?.__cqbGateWrapped);
  }
  return { tray, browserWindow, notificationShow, alreadyInstrumented: Boolean(globalThis.__cqbGate) };
})()`;
}

async function inspectTray(inspectorUrl) {
  return evaluateCdp(inspectorUrl, `(() => {
  const state = globalThis.__cqbGate;
  const trays = (state?.trays || []).filter((item) => !item.isDestroyed?.());
  const bounds = trays.map((item) => item.getBounds?.() || null).filter(Boolean);
  return { count: trays.length, bounds };
})()`);
}

async function inspectWindows(inspectorUrl) {
  return evaluateCdp(inspectorUrl, `(() => {
  const electron = require('electron');
  const state = globalThis.__cqbGate;
  const tracked = (state?.windows || []).filter((item) => !item.isDestroyed?.());
  const windows = (tracked.length ? tracked : electron.BrowserWindow.getAllWindows())
    .map((item) => ({ id: item.id, visible: item.isVisible(), bounds: item.getBounds() }));
  return { count: windows.length, anyVisible: windows.some((item) => item.visible), windows };
})()`);
}

async function moveCursor(x, y) {
  const result = await runPowerShell(`
    Add-Type -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    ' -Name CqbGateNativeMethods -Namespace Win32
    [Win32.CqbGateNativeMethods]::SetCursorPos(${Number(x)}, ${Number(y)})
  `, 5_000);
  if (result.code !== 0 || result.stdout.trim() !== 'True') {
    throw new Error(`SetCursorPos(${x}, ${y}) failed`);
  }
}

async function desktopExplorerRunning() {
  const result = await runPowerShellJson(
    `[pscustomobject]@{ running = (@(Get-Process -Name explorer -ErrorAction SilentlyContinue).Count -gt 0) } | ConvertTo-Json -Compress`,
    5_000,
  );
  return result.value?.running === true;
}

async function queryAutoStart() {
  const result = await runPowerShellJson(`
    $path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    $name = ${psQuote(LOGIN_ITEM_NAME)}
    $runKey = Get-ItemProperty -Path $path -ErrorAction SilentlyContinue
    $value = $null
    if ($runKey) { $value = $runKey.PSObject.Properties[$name].Value }
    [pscustomobject]@{ exists = ($null -ne $value); value = [string]$value } | ConvertTo-Json -Compress
  `, 5_000);
  if (result.code !== 0 || !result.value) throw new Error('Unable to query HKCU auto-start value');
  return result.value;
}

async function quitApp(inspectorUrl, child) {
  if (inspectorUrl) {
    try {
      await evaluateCdp(inspectorUrl, `require('electron').app.quit()`, { targetType: 'node', targetTimeoutMs: 2_000 });
    } catch {
      // taskkill below is the requested fallback.
    }
  }
  if (child.exitCode !== null || child.signalCode) return;
  const exited = await awaitExit(child, 5_000);
  if (!exited.timedOut) return;
  if (child.pid) {
    await runPowerShell(`taskkill /F /PID ${child.pid} /T`, 5_000);
  }
  await awaitExit(child, 5_000);
}

export async function silentInstall(installerPath) {
  const child = spawnProcess(installerPath, ['/S'], { stdio: 'ignore', windowsHide: true });
  const exited = await awaitExit(child, 120_000);
  if (exited.timedOut) throw new Error('NSIS installer did not finish within 120 seconds');
  if (exited.code !== 0) throw new Error(`NSIS installer exited with code ${exited.code}`);
  const installed = await waitFor(async () => {
    const state = await queryInstallState();
    return state.exeExists && state.entries.length > 0 ? state : null;
  }, 30_000);
  if (!installed) throw new Error('NSIS installer completed but install artifacts were not found');
}

function uninstallCommand(uninstallString) {
  const quoted = /^\s*"([^"]+)"\s*(.*)$/.exec(uninstallString || '');
  if (quoted) {
    return {
      file: quoted[1],
      args: [...(quoted[2] ? quoted[2].split(/\s+/).filter(Boolean) : []), '/S'],
    };
  }
  return { file: String(uninstallString).trim(), args: ['/S'] };
}

export async function silentUninstall(installState) {
  const entry = installState.entries.find((item) => item.UninstallString);
  if (!entry) return;
  const command = uninstallCommand(entry.UninstallString);
  const child = spawnProcess(command.file, command.args, { stdio: 'ignore', windowsHide: true });
  await awaitExit(child, 30_000);
}

async function seedLegacyConfigForUpgrade(rootDir, providerKey = 'zhipu') {
  const configDirectory = path.join(process.env.APPDATA || '', 'coding-quota-bar');
  await mkdir(configDirectory, { recursive: true });
  const configPath = path.join(configDirectory, 'config.json');
  await writeFile(configPath, JSON.stringify({
    autoCheckUpdate: false,
    providers: {
      [providerKey]: {
        enabled: true,
        apiKey: 'cqb-gate-legacy-placeholder',
      },
    },
  }, null, 2), 'utf8');
  return { configPath, providerKey, rootDir };
}

export async function runNsisLifecycle({ rootDir, installerPath } = {}) {
  const startedAt = Date.now();
  const errors = [];
  const checks = {};
  let projectRoot = rootDir ? path.resolve(rootDir) : path.resolve(path.dirname(process.argv[1] || '.'), '..', '..');
  let packageJson;
  let installer;
  let appChild = null;
  let cdpPort;
  let inspectorPort;
  let rendererUrl;
  let inspectorUrl;
  let installedState;
  let uninstallStarted = false;
  let userDataExistedAfterLaunch = false;

  try {
    projectRoot = path.resolve(rootDir || path.resolve(process.cwd()));
    packageJson = await readJson(path.join(projectRoot, 'package.json'));
    installer = await findNsisInstaller(projectRoot, installerPath);
    await silentInstall(installer);
    installedState = await queryInstallState(projectRoot);
    checks.installer = installer;
    checks.install = {
      exeExists: installedState.exeExists,
      registryEntryCount: installedState.entries.length,
      startMenuShortcut: installedState.userStartMenuShortcut || installedState.commonStartMenuShortcut,
    };
    if (!installedState.exeExists) addError(errors, 'Installed executable is missing');
    if (installedState.entries.length === 0) addError(errors, 'Uninstall registry entry is missing');
    if (!checks.install.startMenuShortcut) addError(errors, 'Start Menu shortcut is missing');

    [cdpPort, inspectorPort] = await getTwoFreeTcpPorts();
    const installedExe = path.join(installedState.installDir, EXECUTABLE_NAME);
    rendererUrl = cdpTargetsUrl(cdpPort);
    inspectorUrl = cdpTargetsUrl(inspectorPort);
    appChild = spawnProcess(installedExe, [
      `--remote-debugging-port=${cdpPort}`,
      `--inspect=${inspectorPort}`,
    ]);
    await waitFor(async () => {
      try {
        const instrumentation = await evaluateCdp(inspectorUrl, instrumentExpression(), {
          targetType: 'node',
          targetTimeoutMs: 800,
        });
        return instrumentation?.tray && instrumentation?.notificationShow;
      } catch {
        return false;
      }
    }, 30_000, 250);
    const buildInfo = await evaluateCdp(rendererUrl, 'window.electronAPI.getBuildInfo()', {
      awaitPromise: true,
    });
    checks.buildInfo = buildInfo;
    if (buildInfo?.version !== packageJson.version) {
      addError(errors, `Installed version ${buildInfo?.version} does not match package.json ${packageJson.version}`);
    }
    userDataExistedAfterLaunch = existsSync(path.join(process.env.APPDATA || '', 'coding-quota-bar'));

    const explorerRunning = await desktopExplorerRunning();
    const tray = await inspectTray(inspectorUrl);
    const requireDesktop = process.env.CQB_GATE_REQUIRE_DESKTOP === '1';
    const bounds = tray.bounds?.[0] || { x: 0, y: 0, width: 0, height: 0 };
    const trayAvailable = Boolean(explorerRunning && bounds.width > 0 && bounds.height > 0);
    checks.tray = {
      desktopAvailable: explorerRunning && (!requireDesktop || trayAvailable),
      registered: tray.count > 0,
      bounds,
      hoverTested: false,
    };
    if (tray.count === 0) addError(errors, 'Tray was not registered before instrumentation captured it');
    if (!explorerRunning) {
      checks.tray.desktopAvailable = false;
      if (requireDesktop) addError(errors, 'Interactive desktop is required but explorer.exe is not running');
    } else if (!trayAvailable) {
      checks.tray.desktopAvailable = false;
      if (requireDesktop) addError(errors, `Tray bounds are not usable: ${JSON.stringify(bounds)}`);
    }
    if (trayAvailable) {
      await moveCursor(bounds.x + Math.floor(bounds.width / 2), bounds.y + Math.floor(bounds.height / 2));
      await delay(2_000);
      const shown = await inspectWindows(inspectorUrl);
      checks.tray.popupShown = shown.anyVisible;
      checks.tray.hoverTested = true;
      if (!shown.anyVisible) addError(errors, 'Popup BrowserWindow did not become visible after tray hover');
      await moveCursor(0, 0);
      await delay(4_000);
      const hidden = await inspectWindows(inspectorUrl);
      checks.tray.popupHidden = !hidden.anyVisible;
      if (hidden.anyVisible) addError(errors, 'Popup BrowserWindow remained visible after cursor moved away');
    }

    const secondChild = spawnProcess(installedExe, []);
    const secondExit = await awaitExit(secondChild, 10_000);
    checks.secondInstance = secondExit;
    if (secondExit.timedOut || secondExit.code !== 0) {
      addError(errors, `Second instance did not exit cleanly within 10 seconds (${JSON.stringify(secondExit)})`);
    }
    const firstStillAlive = appChild.exitCode === null && appChild.signalCode === null;
    if (!firstStillAlive) addError(errors, 'First instance exited while testing the single-instance lock');

    await evaluateCdp(rendererUrl, 'window.electronAPI.updateConfig({ autoStart: true })', {
      awaitPromise: true,
    });
    const enabledAutoStart = await waitFor(async () => (await queryAutoStart()).exists, 5_000, 250);
    if (!enabledAutoStart) addError(errors, `Auto-start registry value ${LOGIN_ITEM_NAME} was not created`);
    await evaluateCdp(rendererUrl, 'window.electronAPI.updateConfig({ autoStart: false })', {
      awaitPromise: true,
    });
    const disabledAutoStart = await waitFor(async () => !(await queryAutoStart()).exists, 5_000, 250);
    if (!disabledAutoStart) addError(errors, `Auto-start registry value ${LOGIN_ITEM_NAME} was not removed`);
    checks.autoStart = { name: LOGIN_ITEM_NAME, enabled: Boolean(enabledAutoStart), disabled: Boolean(disabledAutoStart) };

    const notification = await evaluateCdp(inspectorUrl, `(() => {
  const electron = require('electron');
  const state = globalThis.__cqbGate ||= {
    trays: [], windows: [], notifications: [], notificationShowCalls: [],
  };
  if (!electron.Notification?.isSupported?.()) {
    return { supported: false, showCalls: state.notificationShowCalls.length };
  }
  const item = new electron.Notification({
    title: 'Coding Quota Bar gate', body: 'Native reset-package notification probe.',
  });
  state.notifications.push(item);
  item.show();
  return { supported: true, showCalls: state.notificationShowCalls.length };
})()`, { targetType: 'node' });
    checks.notification = notification;
    if (!notification?.supported || notification.showCalls < 1) {
      addError(errors, 'Notification.show was not supported or did not run through the instrumented prototype');
    }

    await quitApp(inspectorUrl, appChild);
    if (appChild.exitCode === null && appChild.signalCode === null) addError(errors, 'First instance did not quit cleanly');
    appChild = null;

    uninstallStarted = true;
    await silentUninstall(installedState);
    const removed = await waitFor(async () => {
      const state = await queryInstallState(projectRoot);
      return state.entries.length === 0 && !state.exeExists
        && !(state.userStartMenuShortcut || state.commonStartMenuShortcut) ? state : null;
    }, 30_000);
    checks.uninstall = {
      installDirRemoved: !removed?.exeExists && !removed?.installDirExists,
      registryRemoved: removed?.entries.length === 0,
      startMenuShortcutRemoved: !(removed?.userStartMenuShortcut || removed?.commonStartMenuShortcut),
    };
    if (!checks.uninstall.installDirRemoved) addError(errors, 'Install directory was not removed by silent uninstall');
    if (!checks.uninstall.registryRemoved) addError(errors, 'Uninstall registry entry was not removed');
    if (!checks.uninstall.startMenuShortcutRemoved) addError(errors, 'Start Menu shortcut was not removed');
    const userDataDirectory = path.join(process.env.APPDATA || '', 'coding-quota-bar');
    const userDataPreserved = !userDataExistedAfterLaunch || existsSync(userDataDirectory);
    checks.uninstall.userDataPreserved = userDataPreserved;
    if (!userDataPreserved) addError(errors, 'User data directory was unexpectedly removed');
  } catch (error) {
    addError(errors, error?.message || String(error));
  } finally {
    if (appChild && (appChild.exitCode === null && appChild.signalCode === null)) {
      try {
        await quitApp(inspectorUrl, appChild);
      } catch {
        // Cleanup is best effort after a failed check.
      }
    }
    if (!uninstallStarted) {
      try {
        const current = await queryInstallState(projectRoot);
        await silentUninstall(current);
      } catch {
        // Do not mask the original failure with best-effort uninstall errors.
      }
    }
  }

  return {
    id: 'nsis-lifecycle',
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    summary: errors.length === 0
      ? `NSIS lifecycle passed (${path.basename(installer || '')})`
      : 'NSIS lifecycle verification failed',
    details: { checks },
    ...(errors.length ? { errors } : {}),
    durationMs: Date.now() - startedAt,
  };
}

export { seedLegacyConfigForUpgrade };
