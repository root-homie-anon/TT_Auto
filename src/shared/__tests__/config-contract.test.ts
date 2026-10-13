import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import ts from 'typescript';

/**
 * `loadConfig` is a cast, not a validator, so a key config.json carries that
 * `AppConfig` never declares is indistinguishable from a correct one at compile
 * time and at runtime — it just reaches nothing. This file walks both artifacts
 * and compares them in each direction, so the next drift fails here instead of
 * sitting inert until something starts reading it (TD17).
 *
 * The config.test.ts beside this one mocks `fs` for the whole file; this one
 * reads the real artifacts, so it has to live apart from that mock.
 */

const PROJECT_ROOT = resolve(import.meta.dirname, '../../../');

/**
 * `pipeline.schedule` is operator-facing config that nothing reads — cron-run.sh
 * tells the operator to hand-copy it into StartCalendarInterval. Declaring it or
 * deleting it is a user call (TD17), so it is pinned rather than fixed:
 * resolving TD17 either way makes this list wrong and fails the test naming it.
 */
const UNDECLARED_BY_DESIGN = ['pipeline.schedule'];

interface DeclaredField {
  optional: boolean;
}

function parseAppConfig(sourceText: string): Map<string, DeclaredField> {
  const source = ts.createSourceFile('config.ts', sourceText, ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(
    (statement): statement is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(statement) && statement.name.text === 'AppConfig',
  );
  // Returning an empty map here would read as "config.json declares everything
  // AppConfig requires" — a silent pass in one direction. Fail loudly instead.
  if (!declaration) {
    throw new Error('AppConfig interface not found in the source given to the walker');
  }

  const fields = new Map<string, DeclaredField>();
  const walk = (members: ts.NodeArray<ts.TypeElement>, prefix: string): void => {
    for (const member of members) {
      if (!ts.isPropertySignature(member)) continue;
      const name = member.name.getText(source);
      const path = prefix ? `${prefix}.${name}` : name;
      fields.set(path, { optional: member.questionToken !== undefined });
      if (member.type && ts.isTypeLiteralNode(member.type)) {
        walk(member.type.members, path);
      }
    }
  };
  walk(declaration.members, '');
  return fields;
}

/** Dotted paths of the values config.json actually sets. Arrays are leaves. */
function configLeaves(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    configLeaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

/** Every path config.json sets, intermediate objects included. */
function configPaths(value: unknown, prefix = ''): Set<string> {
  const paths = new Set<string>(prefix ? [prefix] : []);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return paths;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    for (const path of configPaths(child, prefix ? `${prefix}.${key}` : key)) {
      paths.add(path);
    }
  }
  return paths;
}

function undeclaredLeaves(config: unknown, declared: Map<string, DeclaredField>): string[] {
  return configLeaves(config).filter((path) => !declared.has(path));
}

function missingRequired(config: unknown, declared: Map<string, DeclaredField>): string[] {
  const present = configPaths(config);
  return [...declared.entries()]
    .filter(([path, field]) => {
      if (field.optional) return false;
      const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '';
      // A missing required parent already reports itself; don't also report the
      // children it would have contained.
      if (parent && !present.has(parent)) return false;
      return !present.has(path);
    })
    .map(([path]) => path);
}

const REAL_CONFIG: unknown = JSON.parse(
  readFileSync(resolve(PROJECT_ROOT, 'config.json'), 'utf-8'),
);
const REAL_DECLARED = parseAppConfig(
  readFileSync(resolve(PROJECT_ROOT, 'src/shared/config.ts'), 'utf-8'),
);

const SYNTHETIC_SOURCE = `
export interface AppConfig {
  a: { b: string; c?: number };
  d: string[];
}
`;

describe('config.json / AppConfig contract', () => {
  it('declares every key config.json carries, except the one TD17 filed', () => {
    expect(undeclaredLeaves(REAL_CONFIG, REAL_DECLARED)).toEqual(UNDECLARED_BY_DESIGN);
  });

  it('carries every field AppConfig requires', () => {
    expect(missingRequired(REAL_CONFIG, REAL_DECLARED)).toEqual([]);
  });

  it('reads nested interface members out of the real config.ts', () => {
    expect(REAL_DECLARED.has('scoring.weights.salesVelocity')).toBe(true);
  });

  it('reads optionality off the real config.ts', () => {
    expect(REAL_DECLARED.get('video.abSampleRate')?.optional).toBe(true);
  });

  it('throws rather than reporting an empty contract when AppConfig is absent', () => {
    expect(() => parseAppConfig('export interface Other { a: string }')).toThrow(/AppConfig/);
  });

  it('flags a config key the interface does not declare', () => {
    const declared = parseAppConfig(SYNTHETIC_SOURCE);
    expect(undeclaredLeaves({ a: { b: 'x', z: 1 }, d: [] }, declared)).toEqual(['a.z']);
  });

  it('flags a required interface field the config omits', () => {
    const declared = parseAppConfig(SYNTHETIC_SOURCE);
    expect(missingRequired({ a: {}, d: [] }, declared)).toEqual(['a.b']);
  });

  it('does not flag an optional interface field the config omits', () => {
    const declared = parseAppConfig(SYNTHETIC_SOURCE);
    expect(missingRequired({ a: { b: 'x' }, d: [] }, declared)).toEqual([]);
  });

  it('treats an array value as a leaf rather than walking its indices', () => {
    expect(configLeaves({ d: ['x', 'y'] })).toEqual(['d']);
  });
});
