// AST checks for BrowserWindow hardening and packaged-build renderer URL gating.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

function relativeFile(rootDir, file) {
  return path.relative(rootDir, file).replaceAll('\\', '/');
}

function location(rootDir, sourceFile, node) {
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${relativeFile(rootDir, sourceFile.fileName)}:${line + 1}`;
}

async function listTypeScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTypeScriptFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function propertyName(property) {
  const name = property.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) {
    return name.expression.text;
  }
  return null;
}

function getProperty(object, name) {
  if (!object || !ts.isObjectLiteralExpression(object)) return null;
  return object.properties.find(
    (property) => ts.isPropertyAssignment(property) && propertyName(property) === name,
  ) || null;
}

function isBooleanLiteral(node, value) {
  return !!node && ts.isBooleanLiteral(node) && node.kind === (value ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword);
}

function checkBrowserWindowCall(rootDir, sourceFile, call) {
  const errors = [];
  const at = location(rootDir, sourceFile, call);
  const firstArg = call.arguments[0];
  if (!firstArg || !ts.isObjectLiteralExpression(firstArg)) {
    errors.push(`${at}: BrowserWindow first argument must be an inline object literal`);
    return errors;
  }

  const webPreferencesProperty = getProperty(firstArg, 'webPreferences');
  if (!webPreferencesProperty) {
    errors.push(`${at}: BrowserWindow object literal must define webPreferences`);
    return errors;
  }
  const preferences = webPreferencesProperty.initializer;
  if (!ts.isObjectLiteralExpression(preferences)) {
    errors.push(`${at}: webPreferences must be an inline object literal`);
    return errors;
  }

  const contextIsolation = getProperty(preferences, 'contextIsolation');
  const nodeIntegration = getProperty(preferences, 'nodeIntegration');
  if (!contextIsolation || !isBooleanLiteral(contextIsolation.initializer, true)) {
    errors.push(`${at}: webPreferences.contextIsolation must be true`);
  }
  if (!nodeIntegration || !isBooleanLiteral(nodeIntegration.initializer, false)) {
    errors.push(`${at}: webPreferences.nodeIntegration must be false`);
  }

  const webSecurity = getProperty(preferences, 'webSecurity');
  const sandbox = getProperty(preferences, 'sandbox');
  if (webSecurity && isBooleanLiteral(webSecurity.initializer, false)) {
    errors.push(`${at}: webPreferences.webSecurity must not be false`);
  }
  if (sandbox && isBooleanLiteral(sandbox.initializer, false)) {
    errors.push(`${at}: webPreferences.sandbox must not be false`);
  }
  return errors;
}

function isPropertyChain(node, parts) {
  if (parts.length === 0) return true;
  if (ts.isIdentifier(node)) return parts.length === 1 && node.text === parts[0];
  if (!ts.isPropertyAccessExpression(node)) return false;
  const leaf = parts[parts.length - 1];
  if (node.name.text !== leaf) return false;
  return isPropertyChain(node.expression, parts.slice(0, -1));
}

function isRendererUrlReference(node) {
  if (!ts.isPropertyAccessExpression(node)) return false;
  if (node.name.text !== 'ELECTRON_RENDERER_URL') return false;
  if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'env') return false;
  return ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'process';
}

function isAppPackagedNegation(node) {
  if (!node) return false;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    return isPropertyChain(node.operand, ['app', 'isPackaged']);
  }
  return false;
}

function containsGuard(node) {
  if (!node) return false;
  if (isAppPackagedNegation(node)) return true;
  if (ts.isParenthesizedExpression(node)) return containsGuard(node.expression);
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return false;
    return containsGuard(node.left) || containsGuard(node.right);
  }
  return false;
}

function containsPosition(parent, child) {
  const start = child.getStart();
  const end = child.getEnd();
  return start >= parent.getStart() && end <= parent.getEnd();
}

function isGuardedRendererUrl(reference) {
  let current = reference.parent;
  while (current) {
    if (ts.isIfStatement(current)) {
      if (containsPosition(current.expression, reference)) {
        if (containsGuard(current.expression)) return true;
      } else if (current.thenStatement && containsPosition(current.thenStatement, reference)) {
        if (containsGuard(current.expression)) return true;
      }
    }
    current = current.parent;
  }
  return false;
}

function walk(node, visit) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

export async function runElectronSecurityCheck({ rootDir } = {}) {
  const startedAt = Date.now();
  const errors = [];
  let filesChecked = 0;
  let browserWindowCalls = 0;
  let rendererUrlReferences = 0;

  try {
    const directory = rootDir || process.cwd();
    const files = await listTypeScriptFiles(path.join(directory, 'src'));
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      filesChecked += 1;

      walk(sourceFile, (node) => {
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'BrowserWindow') {
          browserWindowCalls += 1;
          errors.push(...checkBrowserWindowCall(directory, sourceFile, node));
        }
        if (isRendererUrlReference(node)) {
          rendererUrlReferences += 1;
          if (!isGuardedRendererUrl(node)) {
            errors.push(`${location(directory, sourceFile, node)}: ELECTRON_RENDERER_URL is not guarded by !app.isPackaged`);
          }
        }
      });
    }

    return {
      id: 'electron-security',
      status: errors.length > 0 ? 'FAIL' : 'PASS',
      summary:
        errors.length > 0
          ? `${errors.length} Electron security violation${errors.length === 1 ? '' : 's'}`
          : `${filesChecked} TypeScript files passed (${browserWindowCalls} BrowserWindow calls, ${rendererUrlReferences} renderer URL references)`,
      details: {
        filesChecked,
        browserWindowCalls,
        rendererUrlReferences,
      },
      errors: errors.length > 0 ? errors : undefined,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      id: 'electron-security',
      status: 'FAIL',
      summary: 'Electron security analysis failed',
      errors: [error?.message || String(error)],
      durationMs: Date.now() - startedAt,
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runElectronSecurityCheck({ rootDir: process.cwd() });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}
