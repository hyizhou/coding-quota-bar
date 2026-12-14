// Electron release smoke scenarios: cold start, mock UI/i18n, configuration
// migration/recovery, offline resilience, and web-login window reachability,
// with isolated user data and failure artifact capture.

import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';

const execFileAsync = promisify(execFile);

export const PROVIDER_KEYS = [
  'zhipu',
  'minimax',
  'deepseek',
  'kimi',
  'commandcode',
  'mimo',
  'opencode-go',
  'codex',
  'openrouter',
  'qoder',
  'stepfun',
  'qwen',
];

const WEB_LOGIN_TARGETS = [
  { provider: 'deepseek', method: 'deepseekWebLogin', args: [] },
  { provider: 'mimo', method: 'mimoWebLogin', args: [] },
  { provider: 'qoder', method: 'qoderWebLogin', args: ['international'] },
  { provider: 'stepfun', method: 'stepfunWebLogin', args: ['cn'] },
  { provider: 'qwen', method: 'qwenWebLogin', args: ['cn'] },
  { provider: 'commandcode', method: 'commandcodeWebLogin', args: [] },
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessRunning(child) {
  return !!child && child.exitCode === null && child.signalCode === null && child.killed !== true;
}

function normalizePath(value) {
  return path.resolve(String(value)).replaceAll('\\', '/').toLowerCase();
}

function cleanEnvironment(baseEnvironment, { mock = false } = {}) {
  const environment = { ...baseEnvironment };
  for (const key of Object.keys(environment)) {
    if (key.startsWith('CQB_') || /^(ELECTRON_|NODE_OPTIONS|CHROMIUM_FLAGS|CHROME_)/i.test(key)) {
      delete environment[key];
    }
  }
  if (mock) {
    environment.CQB_DEV = '1';
    environment.CQB_MOCK = '1';
  }
  return environment;
}

async function writeJsonFile(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function dummyAccount(seed, overrides = {}) {
  return {
    id: `smoke${seed}`,
    enabled: true,
    apiKey: 'smoke_dummy_key',
    label: 'Smoke account',
    authMode: 'apikey',
    region: 'cn',
    ...overrides,
  };
}

function mockApplicationConfig(options = {}) {
  const selectedProviders = options.providers ?? PROVIDER_KEYS;
  const providers = Object.fromEntries(PROVIDER_KEYS.map((key) => [key, { accounts: [] }]));
  let seed = 1;
  for (const provider of selectedProviders) {
    const accountOverrides = {};
    if (provider === 'qoder') accountOverrides.qoderSite = 'international';
    providers[provider] = { accounts: [dummyAccount(seed++, accountOverrides)] };
  }
  return {
    refreshInterval: options.refreshInterval ?? 300,
    providers,
    display: { colorThresholds: { green: 50, yellow: 20 } },
    autoStart: false,
    memorySavingMode: false,
    autoCheckUpdate: false,
    language: options.language ?? 'zh-CN',
    theme: options.theme ?? 'light',
  };
}

async function stopChild(child) {
  if (!child) return { terminated: true, code: null, signal: null };
  const exitPromise = new Promise((resolve) => {
    const finish = (code, signal) => resolve({ terminated: true, code, signal });
    if (!isProcessRunning(child)) finish(child.exitCode, child.signalCode);
    else child.once('exit', finish);
  });
  if (isProcessRunning(child)) child.kill('SIGTERM');
  let exit = await Promise.race([exitPromise, wait(2500).then(() => ({ terminated: false, code: null, signal: null }))]);
  if (!exit.terminated && isProcessRunning(child) && process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } catch {
      // The exit listener may already have completed the process.
    }
    exit = await Promise.race([exitPromise, wait(2500).then(() => ({ terminated: false, code: null, signal: null }))]);
  } else if (!exit.terminated && isProcessRunning(child)) {
    child.kill('SIGKILL');
    exit = await exitPromise;
  }
  return {
    terminated: exit.terminated || !isProcessRunning(child),
    code: exit.code,
    signal: exit.signal,
  };
}

async function spawnColdStart(options) {
  const output = { stdout: '', stderr: '' };
  const child = spawnElectron(options, output);
  return { child, output };
}

function spawnElectron(options, output) {
  const spawned = spawn(options.exePath, options.args, {
    cwd: options.rootDir,
    env: options.environment,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  spawned.stdout.setEncoding('utf8');
  spawned.stderr.setEncoding('utf8');
  spawned.stdout.on('data', (chunk) => {
    output.stdout += chunk;
  });
  spawned.stderr.on('data', (chunk) => {
    output.stderr += chunk;
  });
  return spawned;
}

function recordRendererDiagnostics(handle, page, appProcess) {
  const consoleListener = (message) => {
    handle.consoleLogs.push(`[${message.type()}] ${message.text()}`);
    if (message.type() === 'error') {
      handle.consoleMessages.push(message.text());
    }
  };
  const pageErrorListener = (error) => {
    handle.pageErrors.push(error?.message || String(error));
  };
  const uncaughtListener = (error) => {
    handle.appExceptions.push(error?.message || String(error));
  };
  const rejectionListener = (error) => {
    handle.appExceptions.push(error?.reason?.message || String(error?.reason || 'unhandled rejection'));
  };
  page.on('console', consoleListener);
  page.on('pageerror', pageErrorListener);
  appProcess.on('uncaughtException', uncaughtListener);
  appProcess.on('unhandledRejection', rejectionListener);
  return async () => {
    page.off('console', consoleListener);
    page.off('pageerror', pageErrorListener);
    appProcess.off('uncaughtException', uncaughtListener);
    appProcess.off('unhandledRejection', rejectionListener);
  };
}

async function launchApplication(options) {
  const handle = {
    electronApp: null,
    page: null,
    consoleMessages: [],
    consoleLogs: [],
    pageErrors: [],
    appExceptions: [],
    owner: options,
  };
  try {
    handle.electronApp = await _electron.launch({
      executablePath: options.exePath,
      args: options.args,
      cwd: options.rootDir,
      env: options.environment,
      timeout: 30000,
    });
    handle.page = await handle.electronApp.firstWindow();
    await handle.page.waitForLoadState('domcontentloaded');
    handle.detachDiagnostics = recordRendererDiagnostics(handle, handle.page, handle.electronApp.process());
    if (options) options.activeHandle = handle;
    return handle;
  } catch (error) {
    if (handle.electronApp) await closeApplication(handle);
    throw error;
  }
}

async function closeApplication(handle) {
  if (!handle?.electronApp) return;
  const child = handle.electronApp.process();
  try {
    try {
      await handle.detachDiagnostics?.();
    } catch {
      // Diagnostic teardown must not prevent application shutdown.
    }
    await Promise.race([
      handle.electronApp.close(),
      wait(5000),
    ]);
  } catch {
    // Fall through to unconditional termination below.
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) await stopChild(child);
    handle.page = null;
    handle.electronApp = null;
    if (handle.owner) handle.owner.activeHandle = null;
  }
}

async function screenshotForFailure(handle, filePath) {
  try {
    if (handle?.page && !handle.page.isClosed()) {
      await handle.page.screenshot({ path: filePath, fullPage: true });
      return filePath;
    }
  } catch {
    // Failure preservation must never mask the original scenario failure.
  }
  await writeFile(`${filePath}.not-available.txt`, 'Renderer screenshot unavailable\n', 'utf8');
  return `${filePath}.not-available.txt`;
}

function rendererDiagnostics(handle) {
  const clean = (value) => String(value).slice(0, 4000);
  return {
    consoleLogs: (handle?.consoleLogs ?? []).map(clean),
    consoleErrors: (handle?.consoleMessages ?? []).map(clean),
    pageErrors: (handle?.pageErrors ?? []).map(clean),
    appExceptions: (handle?.appExceptions ?? []).map(clean),
  };
}

async function preserveScenarioFailure(failureDirectory, handle, output, error) {
  await mkdir(failureDirectory, { recursive: true });
  await screenshotForFailure(handle, path.join(failureDirectory, 'renderer.png'));
  await writeFile(path.join(failureDirectory, 'process-output.txt'), [
    `--- stdout ---\n${String(output.stdout || '')}`,
    `--- stderr ---\n${String(output.stderr || '')}`,
    '',
  ].join('\n'), 'utf8');
  await writeFile(path.join(failureDirectory, 'console-logs.json'), `${JSON.stringify({
    ...rendererDiagnostics(handle),
    failure: String(error?.message || String(error)).slice(0, 4000),
    failureStack: String(error?.stack || '').slice(0, 4000),
  }, null, 2)}\n`, 'utf8');
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function pollUntil(action, deadline, intervalMs = 250) {
  let lastValue;
  let lastError;
  while (Date.now() < deadline) {
    try {
      lastValue = await action();
      if (lastValue) return lastValue;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  if (lastError) throw lastError;
  return null;
}

async function assertHealthyRenderer(handle) {
  const buildInfo = await handle.page.evaluate(() => window.electronAPI?.getBuildInfo?.() ?? null);
  assert(buildInfo && typeof buildInfo === 'object', 'Renderer IPC bridge is not healthy');
}

async function waitForUsageData(handle, deadline) {
  return pollUntil(async () => {
    const state = await handle.page.evaluate(() => window.electronAPI?.getUsageData?.() ?? null);
    return Array.isArray(state?.providers) && state.providers.length > 0 ? state : null;
  }, deadline, 500);
}

async function runFirstRunScenario(context) {
  const coldUserData = path.join(context.scenarioDirectory, 'cold-start');
  const uiUserData = path.join(context.scenarioDirectory, 'ui-first-run');
  const environment = cleanEnvironment(process.env);
  await mkdir(coldUserData, { recursive: true });
  await mkdir(uiUserData, { recursive: true });

  const cold = await spawnColdStart({
    ...context,
    args: [`--user-data-dir=${coldUserData}`],
    environment,
  });
  let coldExit;
  try {
    await wait(4000);
    assert(isProcessRunning(cold.child), 'Cold-started Electron exited before 4 seconds');
    assert(cold.output.stdout.trim() === '', 'First-run cold start wrote to stdout');
    assert(cold.output.stderr.trim() === '', 'First-run cold start wrote to stderr');
    const configPath = path.join(coldUserData, 'config.json');
    const config = await pollUntil(() => (existsSync(configPath) ? readJson(configPath) : null), Date.now() + 3000);
    assert(config && typeof config === 'object' && config.providers, 'First run did not create a valid config.json');
  } finally {
    coldExit = await stopChild(cold.child);
  }
  assert(coldExit.terminated, 'Cold-started Electron could not be terminated');
  context.addOutput(cold.output);

  const uiHandle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${uiUserData}`],
    environment,
  });
  try {
    const runtime = await uiHandle.electronApp.evaluate(({ app }) => ({
      userData: app.getPath('userData'),
      versions: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
        v8: process.versions.v8,
      },
    }));
    assert(normalizePath(runtime.userData) === normalizePath(uiUserData), 'Electron did not use the isolated userData directory');
    assert(runtime.versions.electron === context.expectedElectronVersion, `Electron runtime version mismatch (expected ${context.expectedElectronVersion})`);
    const buildInfo = await uiHandle.page.evaluate(() => window.electronAPI?.getBuildInfo?.() ?? null);
    assert(buildInfo?.version === context.expectedVersion, 'Build information version does not match package.json');
    assert(uiHandle.pageErrors.length === 0 && uiHandle.appExceptions.length === 0, 'Renderer or main process raised an uncaught exception');
    context.setRuntimeVersions(runtime.versions);
    return {
      status: 'PASS',
      summary: 'First run starts cleanly, creates config, exposes the correct runtime, and has no uncaught exceptions',
      details: {
        coldStart: { aliveAfterMs: 4000, terminated: coldExit.terminated },
        userDataResolved: runtime.userData,
        runtimeVersions: runtime.versions,
        buildVersion: buildInfo.version,
      },
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, uiHandle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(uiHandle);
  }
}

async function runMockZhScenario(context) {
  const coldUserData = path.join(context.scenarioDirectory, 'mock-zh-cold');
  const uiUserData = path.join(context.scenarioDirectory, 'mock-zh-ui');
  await mkdir(coldUserData, { recursive: true });
  await mkdir(uiUserData, { recursive: true });
  await writeJsonFile(path.join(coldUserData, 'config.json'), mockApplicationConfig({
    language: 'zh-CN',
    theme: 'light',
  }));
  const environment = cleanEnvironment(process.env, { mock: true });
  const coldArgs = [`--user-data-dir=${coldUserData}`];

  const cold = await spawnColdStart({ ...context, args: coldArgs, environment });
  try {
    await wait(4000);
    assert(isProcessRunning(cold.child), 'Mock-mode cold start exited before 4 seconds');
    assert(cold.output.stdout.trim() === '', 'Mock-mode cold start wrote to stdout');
    assert(cold.output.stderr.trim() === '', 'Mock-mode cold start wrote to stderr');
  } finally {
    const exit = await stopChild(cold.child);
    assert(exit.terminated, 'Mock-mode cold start could not be terminated');
  }
  context.addOutput(cold.output);

  await writeJsonFile(path.join(uiUserData, 'config.json'), mockApplicationConfig({
    language: 'zh-CN',
    theme: 'light',
  }));
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${uiUserData}`],
    environment,
  });
  try {
    await handle.page.evaluate(() => window.electronAPI?.showPopup?.());
    await handle.page.waitForFunction(() => document.body?.innerText.trim().length > 0, null, { timeout: 10000 });
    const availableProviders = await handle.page.evaluate(() => window.electronAPI?.getAvailableProviders?.() ?? []);
    const availableKeys = availableProviders.map((item) => (typeof item === 'string' ? item : item?.key)).filter(Boolean);
    assert(new Set(availableKeys).size === PROVIDER_KEYS.length, 'Available provider count is not 12');
    for (const provider of PROVIDER_KEYS) assert(availableKeys.includes(provider), `Available providers omit ${provider}`);

    const usage = await waitForUsageData(handle, Date.now() + 10000);
    assert(usage, 'Mock usage data did not arrive');
    const usageKeys = new Set(usage.providers.map((provider) => provider.key));
    for (const provider of PROVIDER_KEYS) assert(usageKeys.has(provider), `Mock usage data omits ${provider}`);
    for (const provider of usage.providers) assert(provider.accounts.length > 0, `Mock usage provider ${provider.key} has no account data`);

    await handle.electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.webContents.send('show-settings');
    });
    await handle.page.waitForSelector('.provider-tile', { timeout: 10000 });
    const tileCount = await handle.page.locator('.provider-tile').count();
    assert(tileCount === PROVIDER_KEYS.length, 'Settings page did not render all provider tiles');
    await wait(500);
    assert(handle.pageErrors.length === 0, 'Renderer raised a page error');
    assert(handle.consoleMessages.length === 0, 'Renderer emitted console.error');
    return {
      status: 'PASS',
      summary: 'Chinese mock mode renders all providers and settings without console errors and proves packaged zero-log output',
      details: { providerCount: PROVIDER_KEYS.length, providerTileCount: tileCount },
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

async function runMockEnScenario(context) {
  const userData = path.join(context.scenarioDirectory, 'mock-en-data');
  await mkdir(userData, { recursive: true });
  await writeJsonFile(path.join(userData, 'config.json'), mockApplicationConfig({
    language: 'en-US',
    theme: 'dark',
  }));
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${userData}`],
    environment: cleanEnvironment(process.env, { mock: true }),
  });
  try {
    await handle.page.evaluate(() => window.electronAPI?.showPopup?.());
    await handle.page.waitForFunction(() => document.body?.innerText.trim().length > 0, null, { timeout: 10000 });
    await waitForUsageData(handle, Date.now() + 10000);
    const bodyText = await handle.page.evaluate(() => document.body.innerText);
    for (const rawKey of ['main.settingsBtn', 'settings.title', 'providers.zhipu']) {
      assert(!bodyText.includes(rawKey), `Raw i18n key remained visible: ${rawKey}`);
    }
    await wait(500);
    assert(handle.pageErrors.length === 0, 'Renderer raised a page error');
    assert(handle.consoleMessages.length === 0, 'Renderer emitted console.error');
    return {
      status: 'PASS',
      summary: 'English dark mock mode renders translated content without raw i18n keys or console errors',
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

async function runLegacyConfigScenario(context) {
  const userData = path.join(context.scenarioDirectory, 'legacy-config-data');
  const legacyValue = 'legacy_dummy_key';
  await mkdir(userData, { recursive: true });
  await writeJsonFile(path.join(userData, 'config.json'), {
    refreshInterval: 300,
    autoCheckUpdate: false,
    autoStart: false,
    language: 'zh-CN',
    theme: 'light',
    display: {
      colorThresholds: {
        green: 50,
        yellow: 20,
      },
    },
    providers: {
      zhipu: {
        enabled: true,
        apiKey: legacyValue,
      },
    },
  });
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${userData}`],
    environment: cleanEnvironment(process.env, { mock: true }),
  });
  try {
    const configPath = path.join(userData, 'config.json');
    const migrated = await pollUntil(async () => {
      const config = await readJson(configPath);
      return Array.isArray(config?.providers?.zhipu?.accounts) && config.providers.zhipu.accounts.length === 1 ? config : null;
    }, Date.now() + 8000);
    assert(migrated, 'On-disk legacy configuration was not migrated to one accounts[] entry');
    const rendererConfig = await handle.page.evaluate(() => window.electronAPI?.getConfig?.() ?? null);
    const account = rendererConfig?.providers?.zhipu?.accounts?.[0];
    assert(account && typeof account.apiKey === 'string', 'Renderer configuration has no masked API key field');
    assert(!account.apiKey.includes(legacyValue), 'Renderer API key was not masked');
    assert(account.apiKey.includes('*'), 'Renderer API key does not contain mask characters');
    return {
      status: 'PASS',
      summary: 'Legacy single-account configuration migrates on disk and renderer configuration is masked',
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

async function runCorruptConfigScenario(context) {
  const userData = path.join(context.scenarioDirectory, 'corrupt-config-data');
  await mkdir(userData, { recursive: true });
  await writeFile(path.join(userData, 'config.json'), '{ broken json !!!', 'utf8');
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${userData}`],
    environment: cleanEnvironment(process.env, { mock: true }),
  });
  try {
    await assertHealthyRenderer(handle);
    const backupMatches = (await readdir(userData)).filter((name) => /^config\.corrupt-\d+.*\.json$/.test(name));
    assert(backupMatches.length === 1, 'Corrupt configuration was not backed up exactly once');
    const recovered = await readJson(path.join(userData, 'config.json'));
    assert(recovered && recovered.providers && Object.keys(recovered.providers).length === PROVIDER_KEYS.length, 'Valid default configuration was not recreated');
    return {
      status: 'PASS',
      summary: 'Application survives corrupt configuration, backs it up, and recreates valid defaults',
      details: { backupCount: backupMatches.length },
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

async function runOfflineBadProxyScenario(context) {
  const userData = path.join(context.scenarioDirectory, 'offline-proxy-data');
  await mkdir(userData, { recursive: true });
  await writeJsonFile(path.join(userData, 'config.json'), mockApplicationConfig({
    providers: ['deepseek'],
    refreshInterval: 1,
  }));
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${userData}`, '--proxy-server=http://127.0.0.1:1'],
    environment: cleanEnvironment(process.env),
  });
  try {
    const usage = await waitForUsageData(handle, Date.now() + 15000);
    assert(usage, 'Offline bad-proxy run did not produce structured usage state');
    const deepseek = usage.providers.find((provider) => provider.key === 'deepseek');
    assert(Array.isArray(deepseek?.accounts), 'DeepSeek offline response is not structured account state');
    assert(handle.pageErrors.length === 0 && handle.appExceptions.length === 0, 'Offline bad-proxy run caused an uncaught exception');
    return {
      status: 'PASS',
      summary: 'Application remains structurally healthy when a provider request uses an unreachable proxy',
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

async function closeLoginWindow(electronApp, knownIds, timeoutMs = 15000) {
  return electronApp.evaluate(async ({ BrowserWindow }, payload) => {
    const opened = await new Promise((resolve) => {
      const startedAt = Date.now();
      const poll = setInterval(() => {
        const candidate = BrowserWindow.getAllWindows().find((window) => !payload.knownIds.includes(window.id));
        if (candidate) {
          clearInterval(poll);
          resolve({ id: candidate.id });
          return;
        }
        if (Date.now() - startedAt >= payload.detectTimeoutMs) {
          clearInterval(poll);
          resolve(null);
        }
      }, 50);
    });
    if (!opened) return { opened: false, loadedHttps: false, finalUrl: null, closed: false, healthy: false };

    const window = BrowserWindow.fromId(opened.id);
    if (!window) return { opened: true, loadedHttps: false, finalUrl: null, closed: false, healthy: false };
    let loadEvent = false;
    const onLoad = () => {
      loadEvent = true;
    };
    window.webContents.once('did-finish-load', onLoad);
    window.webContents.once('dom-ready', onLoad);

    let loadedHttps = false;
    let finalUrl = null;
    const deadline = Date.now() + payload.loadTimeoutMs;
    while (Date.now() < deadline) {
      const current = BrowserWindow.fromId(opened.id);
      if (!current) break;
      const url = current.webContents.getURL();
      finalUrl = url;
      if (url.startsWith('https://') && (!current.webContents.isLoading() || loadEvent)) {
        loadedHttps = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    let closed = true;
    const active = BrowserWindow.fromId(opened.id);
    if (active) {
      finalUrl = active.webContents.getURL();
      active.webContents.removeListener('did-finish-load', onLoad);
      active.webContents.removeListener('dom-ready', onLoad);
      await new Promise((resolve) => {
        active.once('closed', resolve);
        active.close();
        setTimeout(resolve, 3000);
      });
      closed = !BrowserWindow.getAllWindows().some((item) => item.id === opened.id);
    }
    return {
      opened: true,
      loadedHttps,
      finalUrl,
      closed,
      healthy: BrowserWindow.getAllWindows().length > 0,
    };
  }, { knownIds, detectTimeoutMs: 3000, loadTimeoutMs: timeoutMs });
}

async function runWebLoginReachableScenario(context) {
  if (process.env.CQB_GATE_OFFLINE === '1') {
    return {
      status: 'SKIPPED',
      summary: 'Web-login reachability skipped in offline gate mode',
    };
  }

  const loginProviders = WEB_LOGIN_TARGETS.map((item) => item.provider);
  const userData = path.join(context.scenarioDirectory, 'web-login-data');
  await mkdir(userData, { recursive: true });
  await writeJsonFile(path.join(userData, 'config.json'), mockApplicationConfig({
    providers: loginProviders,
  }));
  const handle = await launchApplication({
    ...context,
    args: [`--user-data-dir=${userData}`],
    environment: cleanEnvironment(process.env, { mock: true }),
  });
  try {
    const results = [];
    for (const target of WEB_LOGIN_TARGETS) {
      const reasons = [];
      let result = {
        provider: target.provider,
        opened: false,
        loadedHttps: false,
        finalUrl: null,
        closed: false,
        healthy: false,
        error: null,
      };
      try {
        const account = (await readJson(path.join(userData, 'config.json'))).providers[target.provider].accounts[0];
        const beforeIds = await handle.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.id));
        await handle.page.evaluate(({ method, args }) => {
          Promise.resolve(window.electronAPI[method](...args)).catch(() => {});
        }, { method: target.method, args: [account.id, ...target.args] });
        result = { ...result, ...await closeLoginWindow(handle.electronApp, beforeIds), provider: target.provider };
        if (!result.opened) reasons.push('login window did not open');
        if (!result.loadedHttps) reasons.push('login window did not load an https URL');
        if (!result.closed) reasons.push('login window did not close cleanly');

        const providers = await handle.page.evaluate(() => window.electronAPI?.getAvailableProviders?.() ?? []);
        if (providers.length !== PROVIDER_KEYS.length) reasons.push('login damaged renderer IPC health');
        result.healthy = result.healthy && providers.length === PROVIDER_KEYS.length;
        if (reasons.length > 0) result.error = reasons.join('; ');
      } catch (error) {
        result.healthy = false;
        result.error = error?.message || String(error);
      }
      results.push(result);
    }

    const failedResults = results.filter((result) => result.error || !result.healthy);
    const errors = failedResults.map((result) => `${result.provider}: ${result.error} (finalUrl: ${result.finalUrl ?? 'n/a'})`);
    if (handle.pageErrors.length > 0 || handle.appExceptions.length > 0) {
      errors.push('Web-login scenario raised an uncaught exception');
    }
    if (errors.length > 0) {
      const failure = new Error(errors.join(' | '));
      await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, failure);
      context.failureSaved = true;
      return {
        status: 'FAIL',
        summary: `Web-login reachability failed (${failedResults.length} of ${WEB_LOGIN_TARGETS.length} providers)`,
        details: { results },
        errors,
      };
    }

    return {
      status: 'PASS',
      summary: 'All six web-login IPC calls opened an https login window, closed cleanly, and left the app healthy',
      details: { providerCount: WEB_LOGIN_TARGETS.length, results },
    };
  } catch (error) {
    await preserveScenarioFailure(context.failureDirectory, handle, { stdout: '', stderr: '' }, error);
    context.failureSaved = true;
    throw error;
  } finally {
    await closeApplication(handle);
  }
}

const SCENARIO_RUNNERS = {
  'first-run': runFirstRunScenario,
  'mock-zh': runMockZhScenario,
  'mock-en': runMockEnScenario,
  'legacy-config': runLegacyConfigScenario,
  'corrupt-config': runCorruptConfigScenario,
  'offline-bad-proxy': runOfflineBadProxyScenario,
  'web-login-reachable': runWebLoginReachableScenario,
};

export const SCENARIOS = Object.keys(SCENARIO_RUNNERS);

export async function runScenario(name, options) {
  const runner = SCENARIO_RUNNERS[name];
  if (!runner) throw new Error(`Unknown smoke scenario: ${name}`);
  const scenarioDirectory = path.join(options.smokeRoot, name);
  const failureDirectory = path.join(options.failureRoot, name);
  await mkdir(scenarioDirectory, { recursive: true });
  await mkdir(failureDirectory, { recursive: true });

  const context = {
    ...options,
    scenarioDirectory,
    failureDirectory,
    runtimeVersions: null,
    activeHandle: null,
    failureSaved: false,
    capturedOutput: [],
    addOutput(output) {
      context.capturedOutput.push(output);
    },
    setRuntimeVersions(value) {
      context.runtimeVersions = value;
    },
  };

  const startedAt = Date.now();
  try {
    const result = await runner(context);
    await rm(scenarioDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return {
      id: name,
      status: result.status,
      summary: result.summary,
      ...(result.details ? { details: result.details } : {}),
      ...(result.errors?.length ? { errors: result.errors } : []),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    if (!context.failureSaved) {
      await preserveScenarioFailure(
        failureDirectory,
        context.activeHandle,
        context.capturedOutput.at(-1) || { stdout: '', stderr: '' },
        error,
      );
    }
    return {
      id: name,
      status: 'FAIL',
      summary: `Scenario failed: ${name}`,
      errors: [error?.message || String(error)],
      ...(context.runtimeVersions ? { runtimeVersions: context.runtimeVersions } : {}),
      durationMs: Date.now() - startedAt,
    };
  }
}
