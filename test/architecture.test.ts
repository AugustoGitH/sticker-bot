import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

const source = resolve('src');
const modules = resolve(source, 'modules') + sep;

test('production code uses the public entry point of other capabilities', () => {
  const violations: string[] = [];
  for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const absolute = resolve(source, file);
    const owner = absolute.startsWith(modules) ? absolute.slice(modules.length).split(sep)[0] : undefined;
    const { importedFiles } = ts.preProcessFile(readFileSync(absolute, 'utf8'));
    for (const { fileName: specifier } of importedFiles) {
      if (specifier.startsWith('@sticker-bot/modules/')) {
        const target = specifier.slice('@sticker-bot/modules/'.length);
        if (target === owner || target.includes('/')) violations.push(`${file} imports ${specifier}`);
      } else if (specifier.startsWith('.')) {
        const target = resolve(dirname(absolute), specifier);
        if (target.startsWith(modules) && target.slice(modules.length).split(sep)[0] !== owner) {
          violations.push(`${file} imports ${specifier}`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('capabilities keep named types and declarative constants with their owner', () => {
  const violations: string[] = [];
  for (const file of readdirSync(modules, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
    const content = readFileSync(resolve(modules, file), 'utf8');
    const sourceFile = ts.createSourceFile(file, content, ts.ScriptTarget.Latest);
    for (const statement of sourceFile.statements) {
      if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
        if (!file.endsWith('/types.ts')) violations.push(`${file} declares ${statement.name.text}`);
      } else if (ts.isVariableStatement(statement) && !file.endsWith('/constants.ts')) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && /^[A-Z][A-Z0-9_]*$/.test(declaration.name.text)) {
            violations.push(`${file} declares ${declaration.name.text}`);
          }
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('capability and compound operation roots contain only entry points and declarations', () => {
  const allowed = new Set(['index.ts', 'main.ts', 'types.ts', 'constants.ts']);
  const roots = readdirSync(modules, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
  for (const file of readdirSync(modules, { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('/main.ts')) roots.push(dirname(file));
  }
  const misplaced: string[] = [];
  for (const root of new Set(roots)) {
    for (const entry of readdirSync(resolve(modules, root), { withFileTypes: true })) {
      if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name) && !allowed.has(entry.name)) {
        misplaced.push(`${root}/${entry.name}`);
      }
    }
  }
  assert.deepEqual(misplaced, []);
});

test('requests groups its implementations by responsibility', () => {
  const categories = new Set(['factories', 'stores', 'utils']);
  const uncategorized = readdirSync(resolve(modules, 'requests'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !categories.has(entry.name))
    .map(entry => entry.name);
  assert.deepEqual(uncategorized, []);
});

test('production consumers enter categories through their index', () => {
  const roles = new Set(['utils', 'libs', 'services', 'errors', 'providers', 'stores', 'factories']);
  const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
  const categories = new Set<string>();
  for (const file of files.filter(file => file.startsWith('modules' + sep))) {
    for (let dir = dirname(resolve(source, file)); dir.startsWith(modules); dir = dirname(dir)) {
      if (roles.has(dir.split(sep).at(-1)!)) categories.add(dir);
    }
  }
  const violations: string[] = [];
  for (const file of files) {
    const from = resolve(source, file);
    for (const { fileName } of ts.preProcessFile(readFileSync(from, 'utf8')).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = resolve(dirname(from), fileName);
      for (const category of categories) {
        if (!target.startsWith(category + sep)) continue;
        const inside = from.startsWith(category + sep);
        const isIndex = target === resolve(category, 'index.ts');
        if (inside === isIndex) violations.push(`${file} imports or reexports ${fileName}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('each main.ts contains imports and one exported implementation', () => {
  const violations: string[] = [];
  for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('/main.ts')) continue;
    const content = readFileSync(resolve(source, file), 'utf8');
    const statements = ts.createSourceFile(file, content, ts.ScriptTarget.Latest).statements
      .filter(statement => !ts.isImportDeclaration(statement));
    const [entry] = statements;
    if (statements.length !== 1 || !entry) {
      violations.push(file);
      continue;
    }
    const initializer = ts.isVariableStatement(entry) && entry.declarationList.declarations.length === 1
      ? entry.declarationList.declarations[0]?.initializer : undefined;
    const implementation = ts.isClassDeclaration(entry) || ts.isFunctionDeclaration(entry)
      || (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)));
    if (!implementation || !ts.canHaveModifiers(entry) || !ts.getModifiers(entry)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      violations.push(file);
    }
  }
  assert.deepEqual(violations, []);
});
