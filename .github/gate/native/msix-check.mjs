// Validates the packaged MSIX manifest, then optionally signs and sideloads it
// to verify store-build data isolation and hidden update/auto-start behavior.

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  awaitExit,
  evaluateCdp,
  getTwoFreeTcpPorts,
  psQuote,
  readJson,
  runPowerShell,
  runPowerShellJson,
  spawnProcess,
} from './nsis-lifecycle.mjs';

const EXECUTABLE_NAME = 'Coding Quota Bar.exe';
const IDENTITY_NAME = 'hyizhou.CodingQuotaBar';
const APPLICATION_ID = 'CodingQuotaBar';

function addError(errors, message) {
  if (!errors.includes(message)) errors.push(message);
}

async function findAppx(rootDir) {
  const releaseDirectory = path.join(rootDir, 'release');
  if (!existsSync(releaseDirectory)) return null;
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(entryPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.appx')) files.push(entryPath);
    }
  }
  await walk(releaseDirectory);
  return files[0] || null;
}

async function extractManifest(rootDir, appxPath) {
  const gateDirectory = path.join(rootDir, '.gate');
  await mkdir(gateDirectory, { recursive: true });
  const temporaryDirectory = path.join(gateDirectory, `msix-static-${process.pid}-${Date.now()}`);
  await mkdir(temporaryDirectory, { recursive: true });
  try {
    const result = await runPowerShellJson(`
      $destination = ${psQuote(temporaryDirectory)}
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [System.IO.Compression.ZipFile]::ExtractToDirectory(
        ${psQuote(appxPath)},
        $destination
      )
      $manifest = Get-ChildItem -Path $destination -Recurse -Filter AppxManifest.xml |
        Select-Object -First 1
      if (-not $manifest) { throw 'AppxManifest.xml is absent from the package' }
      [pscustomobject]@{ manifestPath = $manifest.FullName } | ConvertTo-Json -Compress
    `, 30_000);
    if (result.code !== 0 || !result.value?.manifestPath) {
      throw new Error(result.stderr.trim() || `Unable to extract AppxManifest.xml (exit ${result.code})`);
    }
    return { manifestPath: result.value.manifestPath, temporaryDirectory };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function staticManifestChecks(appxPath, rootDir, errors, checks) {
  const extraction = await extractManifest(rootDir, appxPath);
  try {
    const [manifest, packageJson, builderConfig] = await Promise.all([
      readFile(extraction.manifestPath, 'utf8'),
      readJson(path.join(rootDir, 'package.json')),
      readJson(path.join(rootDir, 'electron-builder.json')),
    ]);
    const expectedPublisher = builderConfig.appx?.publisher;
    checks.identityName = manifest.includes(`Name="${IDENTITY_NAME}"`);
    checks.applicationId = manifest.includes(`Id="${APPLICATION_ID}"`);
    checks.publisher = Boolean(expectedPublisher) && manifest.includes(`Publisher="${expectedPublisher}"`);
    checks.version = new RegExp(`Version="${escapeRegExp(packageJson.version)}\\.\\d+"`).test(manifest);
    checks.capabilities = {
      internetClient: /(?:^|\s)Name\s*=\s*"internetClient"/.test(manifest),
      runFullTrust: /(?:^|\s)Name\s*=\s*"runFullTrust"/.test(manifest),
    };
    if (!checks.identityName) addError(errors, `Manifest identity Name does not equal ${IDENTITY_NAME}`);
    if (!checks.applicationId) addError(errors, `Manifest application Id does not equal ${APPLICATION_ID}`);
    if (!checks.publisher) addError(errors, 'Manifest publisher does not match electron-builder.json');
    if (!checks.version) addError(errors, `Manifest identity Version does not start with ${packageJson.version}.`);
    if (!checks.capabilities.internetClient) addError(errors, 'Manifest capability internetClient is missing');
    if (!checks.capabilities.runFullTrust) addError(errors, 'Manifest capability runFullTrust is missing');
    return { packageVersion: packageJson.version, expectedPublisher };
  } finally {
    await rm(extraction.temporaryDirectory, { recursive: true, force: true });
  }
}

function escapeRegExp(value) {
  return String(value).replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function locateSigntool() {
  const configured = process.env.CQB_SIGNTOOL_PATH;
  if (configured && existsSync(configured)) return configured;
  const pathResult = await runPowerShell(
    `(Get-Command signtool.exe -ErrorAction SilentlyContinue).Source`,
    5_000,
  );
  const fromPath = pathResult.stdout.trim();
  if (pathResult.code === 0 && fromPath && existsSync(fromPath)) return fromPath;
  const roots = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files\\Windows Kits\\10\\bin',
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const versions = await readdir(root, { withFileTypes: true });
    const candidates = versions
      .filter((entry) => entry.isDirectory() && /^10\.\d+\.\d+\.0$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const version of candidates.reverse()) {
      const candidate = path.join(root, version, 'x64', 'signtool.exe');
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function sideloadingEnabled() {
  const result = await runPowerShellJson(`
    $path = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock'
    $properties = Get-ItemProperty -Path $path -ErrorAction SilentlyContinue
    [pscustomobject]@{
      trustedApps = ($properties.AllowAllTrustedApps -eq 1)
      developerMode = ($properties.AllowDevelopmentWithoutDevLicense -eq 1)
    } | ConvertTo-Json -Compress
  `, 5_000);
  return result.value?.trustedApps === true || result.value?.developerMode === true;
}

async function packageExists() {
  const result = await runPowerShellJson(`
    $package = Get-AppxPackage -Name ${psQuote(IDENTITY_NAME)} -ErrorAction SilentlyContinue
    [pscustomobject]@{ exists = ($null -ne $package) } | ConvertTo-Json -Compress
  `, 15_000);
  if (result.code !== 0 || !result.value) throw new Error('Unable to query existing Appx package');
  return result.value.exists === true;
}

async function createCertificate(subject, workDirectory) {
  const certificateCommand = [
    'New-SelfSignedCertificate -Type Custom -Subject $subject',
    "-TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3')",
    '-KeyUsage DigitalSignature -KeyExportPolicy Exportable',
    '-NotAfter ((Get-Date).AddHours(2)) -CertStoreLocation Cert:\\CurrentUser\\My',
  ].join(' ');
  const result = await runPowerShellJson(`
    $ErrorActionPreference = 'Stop'
    $subject = ${psQuote(subject)}
    $existing = Get-ChildItem Cert:\\CurrentUser\\My |
      Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey }
    if ($existing) { throw 'A matching signing certificate already exists' }
    $certificate = ${certificateCommand}
    $cerPath = Join-Path ${psQuote(workDirectory)} 'gate-signing.cer'
    Export-Certificate -Cert $certificate -FilePath $cerPath | Out-Null
    Import-Certificate -FilePath $cerPath -CertStoreLocation Cert:\\CurrentUser\\TrustedPeople | Out-Null
    [pscustomobject]@{ thumbprint = $certificate.Thumbprint; cerPath = $cerPath } |
      ConvertTo-Json -Compress
  `, 30_000);
  if (result.code !== 0 || !result.value?.thumbprint) {
    throw new Error(`Unable to create temporary signing certificate: ${result.stderr.trim() || `exit ${result.code}`}`);
  }
  return result.value;
}

async function signAppx(signtoolPath, subject, thumbprint, sourcePath, signedPath) {
  await copyFile(sourcePath, signedPath);
  const signLines = [
    `& ${psQuote(signtoolPath)} sign /fd SHA256`,
    `/sha1 ${psQuote(thumbprint)}`,
    `/n ${psQuote(subject)}`,
    psQuote(signedPath),
  ];
  const signCommand = [
    signLines.join(' '),
    'exit $LASTEXITCODE',
  ].join('\n');
  const result = await runPowerShell(signCommand, 60_000);
  if (result.code !== 0) throw new Error(`signtool failed with exit ${result.code}: ${result.stderr.trim()}`);
}

async function addSignedAppx(signedPath) {
  const result = await runPowerShellJson(`
    $ErrorActionPreference = 'Stop'
    Add-AppxPackage -Path ${psQuote(signedPath)} -ErrorAction Stop
    $package = Get-AppxPackage -Name ${psQuote(IDENTITY_NAME)} -ErrorAction Stop
    [pscustomobject]@{
      packageFullName = $package.PackageFullName
      installLocation = $package.InstallLocation
    } | ConvertTo-Json -Compress
  `, 60_000);
  if (result.code !== 0 || !result.value?.packageFullName) {
    throw new Error(`Add-AppxPackage failed: ${result.stderr.trim() || `exit ${result.code}`}`);
  }
  return result.value;
}

async function removeSignedAppx(packageFullName) {
  const result = await runPowerShell(`
    Remove-AppxPackage -Package ${psQuote(packageFullName)} -ErrorAction Stop
  `, 30_000);
  if (result.code !== 0) throw new Error(`Remove-AppxPackage failed: ${result.stderr.trim()}`);
}

async function removeCertificate(thumbprint) {
  if (!thumbprint) return;
  await runPowerShell(`
    $thumbprint = ${psQuote(thumbprint)}
    Get-Item -Path ('Cert:\\CurrentUser\\My\\' + $thumbprint) -ErrorAction SilentlyContinue |
      Remove-Item -Force
    Get-Item -Path ('Cert:\\CurrentUser\\TrustedPeople\\' + $thumbprint) -ErrorAction SilentlyContinue |
      Remove-Item -Force
  `, 10_000);
}

async function waitUntil(predicate, timeoutMs = 20_000, intervalMs = 500) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return true;
    await delay(intervalMs);
  }
  return false;
}

async function sideloadCheck(appxPath, rootDir, checks, errors) {
  const signtoolPath = await locateSigntool();
  const enabled = await sideloadingEnabled();
  checks.sideload = {
    signtoolAvailable: Boolean(signtoolPath),
    sideloadingEnabled: enabled,
  };
  const required = process.env.CQB_GATE_REQUIRE_MSIX_SIDELOAD === '1';
  if (!signtoolPath || !enabled) {
    const reason = !signtoolPath ? 'signtool.exe is unavailable' : 'Sideload/trusted-app policy is disabled';
    checks.sideload.mode = 'static-only';
    if (required) addError(errors, `${reason}, but CQB_GATE_REQUIRE_MSIX_SIDELOAD=1`);
    else checks.sideload.skipped = reason;
    return;
  }

  if (await packageExists()) throw new Error(`Appx package ${IDENTITY_NAME} already exists`);
  const workDirectory = path.join(rootDir, '.gate', `msix-sideload-${process.pid}-${Date.now()}`);
  const signedPath = path.join(workDirectory, path.basename(appxPath));
  const subject = (await readJson(path.join(rootDir, 'electron-builder.json'))).appx.publisher;
  let certificate;
  let packageInfo;
  let appChild = null;
  try {
    await mkdir(workDirectory, { recursive: true });
    certificate = await createCertificate(subject, workDirectory);
    checks.sideload.certificateCreated = true;
    await signAppx(signtoolPath, subject, certificate.thumbprint, appxPath, signedPath);
    checks.sideload.signed = true;
    packageInfo = await addSignedAppx(signedPath);
    checks.sideload.packageFullName = packageInfo.packageFullName;

    const [cdpPort] = await getTwoFreeTcpPorts();
    const installedExe = path.join(packageInfo.installLocation, EXECUTABLE_NAME);
    appChild = spawnProcess(installedExe, [`--remote-debugging-port=${cdpPort}`]);
    const rendererUrl = `http://127.0.0.1:${cdpPort}/json`;
    const buildInfo = await evaluateCdp(rendererUrl, 'window.electronAPI.getBuildInfo()', {
      awaitPromise: true,
    });
    const isolatedConfig = path.join(
      process.env.LOCALAPPDATA || '',
      'Packages',
      packageInfo.packageFullName,
      'LocalState',
      'Roaming',
      'coding-quota-bar',
      'config.json',
    );
    const configCreated = await waitUntil(() => existsSync(isolatedConfig), 20_000);
    await evaluateCdp(rendererUrl, 'window.electronAPI.updateConfig({ autoStart: true })', {
      awaitPromise: true,
    });
    await delay(1_000);
    const autoStart = await runPowerShellJson(`
      $name = ${psQuote('electron.app.Coding Quota Bar')}
      $runKey = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue
      $value = $null
      if ($runKey) { $value = $runKey.PSObject.Properties[$name].Value }
      [pscustomobject]@{ exists = ($null -ne $value) } | ConvertTo-Json -Compress
    `, 5_000);
    checks.sideload.buildInfo = buildInfo;
    checks.sideload.isolatedConfigCreated = configCreated;
    checks.sideload.storeBuild = buildInfo?.storeBuild === true;
    checks.sideload.autoStartRegistryCreated = autoStart.value?.exists === true;
    if (!configCreated) addError(errors, 'MSIX app did not create isolated LocalState config.json');
    if (buildInfo?.storeBuild !== true) addError(errors, 'MSIX app did not identify itself as a store build');
    if (autoStart.value?.exists === true) addError(errors, 'Store build unexpectedly registered auto-start');
  } finally {
    if (appChild && (appChild.exitCode === null || appChild.signalCode === null)) {
      appChild.kill('SIGKILL');
      await awaitExit(appChild, 5_000);
    }
    if (packageInfo?.packageFullName) {
      try {
        await removeSignedAppx(packageInfo.packageFullName);
      } catch (error) {
        addError(errors, error?.message || String(error));
      }
      const isolatedDirectory = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(
        path.join(process.env.LOCALAPPDATA || '', 'Packages', packageInfo.packageFullName, 'placeholder'),
      )))));
      const isolatedRemoved = await waitUntil(() => !existsSync(isolatedDirectory), 20_000);
      checks.sideload.isolatedDataRemoved = isolatedRemoved;
      if (!isolatedRemoved) addError(errors, 'MSIX isolated LocalState directory was not removed');
    }
    try {
      await removeCertificate(certificate?.thumbprint);
    } catch (error) {
      addError(errors, `Temporary signing certificate cleanup failed: ${error?.message || String(error)}`);
    }
    await rm(workDirectory, { recursive: true, force: true });
  }
}

export async function runMsixCheck({ rootDir, appxPath, staticOnly = false } = {}) {
  const startedAt = Date.now();
  const errors = [];
  const checks = {};
  const projectRoot = path.resolve(rootDir || process.cwd());
  try {
    const packagePath = appxPath ? path.resolve(appxPath) : await findAppx(projectRoot);
    checks.appx = packagePath;
    if (!packagePath || !existsSync(packagePath)) {
      addError(errors, `No .appx package found in ${path.join(projectRoot, 'release')}`);
    } else {
      await staticManifestChecks(packagePath, projectRoot, errors, checks);
      const environmentStaticOnly = process.env.CQB_GATE_MSIX_STATIC_ONLY === '1';
      if (!staticOnly && !environmentStaticOnly) await sideloadCheck(packagePath, projectRoot, checks, errors);
      else checks.sideload = { mode: 'static-only', skipped: 'Requested by configuration' };
    }
  } catch (error) {
    addError(errors, error?.message || String(error));
  }

  return {
    id: 'msix-check',
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    summary: errors.length === 0
      ? (checks.sideload?.mode === 'static-only' ? 'MSIX static manifest check passed' : 'MSIX static and sideload checks passed')
      : 'MSIX verification failed',
    details: { checks },
    ...(errors.length ? { errors } : {}),
    durationMs: Date.now() - startedAt,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const scriptPath = fileURLToPath(import.meta.url);
  const projectRoot = path.resolve(path.dirname(scriptPath), '..', '..', '..');
  const args = process.argv.slice(2);
  const appxIndex = args.indexOf('--appx');
  const appxPath = appxIndex >= 0 ? args[appxIndex + 1] : undefined;
  const result = await runMsixCheck({
    rootDir: projectRoot,
    appxPath,
    staticOnly: args.includes('--static-only'),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}
