// Verifies that latest.yml, package version, installer files, sizes, and
// streamed SHA-512 digests form a consistent release update manifest.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

function yamlScalar(value) {
  const trimmed = String(value ?? '').trim();
  const quoted = trimmed.match(/^(['"])(.*)\1$/);
  const text = quoted ? quoted[2] : trimmed;
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : text;
}

export function parseLatestYaml(content) {
  const manifest = { files: [] };
  let currentFile = null;
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listMatch = line.match(/^\s*-\s+([A-Za-z0-9_-]+):\s*(.*)$/);
    if (listMatch) {
      currentFile = {};
      manifest.files.push(currentFile);
      currentFile[listMatch[1]] = yamlScalar(listMatch[2]);
      continue;
    }
    const mapMatch = line.match(/^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!mapMatch) continue;
    const [, indent, key, value] = mapMatch;
    if (indent.length === 0) {
      currentFile = null;
      if (key === 'files') {
        manifest.files = [];
      } else {
        manifest[key] = yamlScalar(value);
      }
    } else if (currentFile) {
      currentFile[key] = yamlScalar(value);
    } else {
      manifest[key] = yamlScalar(value);
    }
  }
  return manifest;
}

function sha512File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

function resolveInstallerPath(releaseDir, reference) {
  const resolvedReleaseDir = path.resolve(releaseDir);
  const resolveInsideReleaseDir = (candidate) => {
    const resolved = path.resolve(candidate);
    if (resolved !== resolvedReleaseDir && !resolved.startsWith(resolvedReleaseDir + path.sep)) {
      throw new Error('Update manifest references a file outside the release directory');
    }
    return resolved;
  };
  const value = String(reference ?? '');
  try {
    const url = new URL(value);
    const candidate = url.protocol === 'file:'
      ? path.resolve(decodeURIComponent(url.pathname))
      : path.join(releaseDir, path.basename(decodeURIComponent(url.pathname)));
    const resolved = resolveInsideReleaseDir(candidate);
    return resolveDiskName(resolved);
  } catch (error) {
    if (error?.message === 'Update manifest references a file outside the release directory') {
      throw error;
    }
    return resolveDiskName(resolveInsideReleaseDir(path.resolve(releaseDir, value.split('#')[0].replaceAll('/', path.sep))));
  }

  function resolveDiskName(resolved) {
    if (existsSync(resolved)) return resolved;
    const requestedName = path.basename(resolved);
    const matched = readdirSync(releaseDir)
      .find((entry) => entry.replaceAll(' ', '-') === requestedName);
    return matched ? resolveInsideReleaseDir(path.join(releaseDir, matched)) : resolved;
  }
}

export async function runUpdateManifestCheck({ rootDir, releaseDir } = {}) {
  const projectRoot = path.resolve(rootDir ?? process.cwd());
  const targetReleaseDir = path.resolve(releaseDir ?? path.join(projectRoot, 'release'));
  const latestPath = path.join(targetReleaseDir, 'latest.yml');
  const startedAt = Date.now();

  if (!existsSync(latestPath)) {
    if (process.env.CQB_GATE_DIR_ONLY === '1') {
      return {
        id: 'update-manifest',
        status: 'SKIPPED',
        summary: 'No latest.yml in package:dir mode',
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      id: 'update-manifest',
      status: 'FAIL',
      summary: 'Update manifest verification failed',
      errors: [`latest.yml not found: ${latestPath}`],
      durationMs: Date.now() - startedAt,
    };
  }

  const errors = [];
  let parsed;
  let packageVersion;
  try {
    parsed = parseLatestYaml(await readFile(latestPath, 'utf8'));
    packageVersion = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8')).version;
  } catch (error) {
    return {
      id: 'update-manifest',
      status: 'FAIL',
      summary: 'Unable to read update manifest or package version',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
  }

  if (parsed.version !== packageVersion) {
    errors.push(`latest.yml version (${parsed.version ?? '<missing>'}) does not match package.json (${packageVersion})`);
  }

  const references = [];
  if (parsed.path) references.push({ label: 'path', value: parsed.path });
  for (const [index, file] of (Array.isArray(parsed.files) ? parsed.files : []).entries()) {
    if (file?.url) references.push({ label: `files[${index}].url`, value: file.url });
  }
  if (!parsed.path || !Array.isArray(parsed.files) || parsed.files.length === 0) {
    errors.push('latest.yml must define path and at least one files[] item');
  }
  if (!parsed.sha512) errors.push('latest.yml is missing its top-level SHA-512 digest');

  const resolvedFiles = [];
  for (const reference of references) {
    try {
      resolvedFiles.push({ ...reference, filePath: resolveInstallerPath(targetReleaseDir, reference.value) });
    } catch (error) {
      errors.push(`${reference.label}: ${error.message}`);
    }
  }

  for (const item of resolvedFiles) {
    try {
      const fileStat = await stat(item.filePath);
      if (!fileStat.isFile()) throw new Error('not a regular file');
      item.exists = true;
      item.actualSize = fileStat.size;
    } catch {
      item.exists = false;
      errors.push(`Referenced installer does not exist (${item.label})`);
    }
  }

  const sizeChecks = [];
  const fileEntries = Array.isArray(parsed.files) ? parsed.files : [];
  for (const [index, file] of fileEntries.entries()) {
    if (!file?.url || typeof file.size !== 'number') {
      errors.push('Every files[] item must define url and size');
      continue;
    }
    const resolved = resolvedFiles.find((item) => item.label === `files[${index}].url`);
    if (!resolved?.exists) continue;
    const sizeMatches = file.size === resolved.actualSize;
    sizeChecks.push({ url: file.url, expected: file.size, actual: resolved.actualSize, matches: sizeMatches });
    if (!sizeMatches) errors.push(`File size mismatch for files[] URL (${file.url})`);
  }

  const hashChecks = [];
  const uniqueResolved = new Map(resolvedFiles.filter((item) => item.exists).map((item) => [item.filePath, item]));
  const hashByFilePath = new Map();
  for (const item of uniqueResolved.values()) {
    try {
      const actualSha512 = await sha512File(item.filePath);
      item.actualSha512 = actualSha512;
      hashByFilePath.set(item.filePath, actualSha512);
    } catch (error) {
      errors.push(`Unable to hash installer (${item.label}): ${error.message}`);
    }
  }

  if (parsed.sha512 && parsed.path) {
    const installer = resolveInstallerPath(targetReleaseDir, parsed.path);
    const actualSha512 = hashByFilePath.get(installer);
    if (actualSha512) {
      const matches = actualSha512 === parsed.sha512;
      hashChecks.push({ label: 'path', matches });
      if (!matches) errors.push('SHA-512 mismatch for latest.yml path digest');
    }
  }

  for (const [index, file] of fileEntries.entries()) {
    if (!file?.url || !file.sha512) {
      if (file?.url) errors.push(`Missing SHA-512 in files[${index}]`);
      continue;
    }
    const resolved = resolvedFiles.find((item) => item.label === `files[${index}].url`);
    const actualSha512 = resolved ? hashByFilePath.get(resolved.filePath) : undefined;
    if (!actualSha512) continue;
    const matches = actualSha512 === file.sha512;
    hashChecks.push({ label: `files[${index}]`, matches });
    if (!matches) errors.push(`SHA-512 mismatch for files[${index}]`);
  }

  if (sizeChecks.length === 0) {
    errors.push('No verified installer sizes were collected');
  }
  if (hashChecks.length < 2) {
    errors.push('SHA-512 verification requires both path and files[0] digests');
  }

  const details = {
    latestYml: path.relative(projectRoot, latestPath),
    manifestVersion: parsed.version,
    packageVersion,
    references: resolvedFiles.map(({ label, value, filePath, exists, actualSize }) => ({
      label,
      value,
      filePath,
      exists,
      actualSize,
      sha512Verified: hashByFilePath.has(filePath),
    })),
    sizeChecks,
    hashCheckCount: hashChecks.length,
    hashChecksPassed: hashChecks.length > 0 && hashChecks.every((item) => item.matches),
  };

  if (errors.length > 0) {
    return {
      id: 'update-manifest',
      status: 'FAIL',
      summary: 'Update manifest verification failed',
      details,
      errors,
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    id: 'update-manifest',
    status: 'PASS',
    summary: `latest.yml version, installer presence, sizes, and SHA-512 digests are consistent (v${packageVersion})`,
    details,
    durationMs: Date.now() - startedAt,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const result = await runUpdateManifestCheck({ rootDir: projectRoot });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : result.status === 'SKIPPED' ? 0 : 1;
}
