import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import ts from 'typescript';

import { buildGeneratorRegistry } from '../../video-producer/index.js';
import { selectGenerator } from '../../video-producer/provider.js';
import { isGenerationMethod } from '../types.js';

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
  /** The declared type, source text, whitespace collapsed. */
  type: string;
}

/** The JSON shapes a declared type admits. `object` is never a leaf here. */
type JsonKind = 'string' | 'number' | 'boolean' | 'array';

/**
 * Every leaf type `AppConfig` currently declares is one of four primitives, so
 * this mapping is total rather than best-effort. An unrecognised type throws
 * instead of being skipped: a walker that silently ignores what it cannot read
 * reports "no mismatches" for the half of the interface it never looked at,
 * which is the same silent-pass this file exists to prevent.
 */
function declaredKind(type: string): JsonKind {
  if (/\[\]$/.test(type) || /^Array</.test(type)) return 'array';
  if (type === 'string' || type === 'number' || type === 'boolean') return type;
  throw new Error(`declaredKind cannot read the declared type ${JSON.stringify(type)}`);
}

function jsonKind(value: unknown): JsonKind | 'null' | 'object' {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return kind;
  return 'object';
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
      fields.set(path, {
        optional: member.questionToken !== undefined,
        type: member.type ? member.type.getText(source).replace(/\s+/g, ' ') : '(none)',
      });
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

/**
 * Leaves whose value in config.json is not the shape `AppConfig` declares.
 *
 * `loadConfig` is a cast, so a string where a number is declared reaches
 * arithmetic as a string and compiles clean — TD17 names "undeclared **or
 * mis-typed**" as one failure class, and only the undeclared half was pinned.
 * Array *elements* are checked too: `['a', 1]` under a `string[]` is the same
 * lie one level down.
 */
function typeDisagreements(config: unknown, declared: Map<string, DeclaredField>): string[] {
  return configLeaves(config)
    .filter((path) => declared.has(path))
    .flatMap((path) => {
      const field = declared.get(path) as DeclaredField;
      const expected = declaredKind(field.type);
      const value = leafValue(config, path);
      if (jsonKind(value) !== expected) {
        return [`${path}: declared ${field.type}, config has ${jsonKind(value)}`];
      }
      if (expected !== 'array') return [];
      const element = field.type.replace(/\[\]$/, '');
      const offenders = (value as unknown[]).filter((item) => jsonKind(item) !== element);
      return offenders.length > 0 ? [`${path}: declared ${field.type}, element is not ${element}`] : [];
    });
}

/** The value config.json holds at a dotted path, or undefined. */
function leafValue(config: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node === null || typeof node !== 'object'
          ? undefined
          : (node as Record<string, unknown>)[key],
      config,
    );
}

/** Every non-test `.ts` file under src/, which is where a config read would be. */
function productionSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productionSources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/**
 * Files that read a dotted config path. This repo reads config by the literal
 * path — `config.pipeline.maxRunMinutes` in `shared/lock.ts` — so the dotted
 * substring is a precise probe rather than a word search. A bare search for the
 * last segment would not do: `schedule` matches `posting-schedule.ts`, which is
 * a different concept entirely.
 */
function readersOf(path: string): string[] {
  return productionSources(resolve(PROJECT_ROOT, 'src')).filter((file) =>
    readFileSync(file, 'utf-8').includes(path),
  );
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

/**
 * The other half of the failure class TD17 names. The cast that makes an
 * undeclared key invisible makes a mis-typed one invisible too, and only the
 * undeclared direction was pinned: a `"2"` where a number is declared reaches
 * arithmetic as a string, compiles clean, and runs.
 *
 * Measured when this was written: 42 config leaves against 56 declared fields,
 * 0 type disagreements. So this is a clean gate, not a baseline with entries.
 */
describe('config.json / AppConfig type agreement', () => {
  it('gives every key config.json carries the shape AppConfig declares', () => {
    expect(typeDisagreements(REAL_CONFIG, REAL_DECLARED)).toEqual([]);
  });

  it('reads the declared type off the real config.ts', () => {
    expect(REAL_DECLARED.get('pipeline.maxRunMinutes')?.type).toBe('number');
  });

  it('flags a string where a number is declared', () => {
    const declared = parseAppConfig(`export interface AppConfig { a: { b: number } }`);
    expect(typeDisagreements({ a: { b: '2' } }, declared)).toEqual([
      'a.b: declared number, config has string',
    ]);
  });

  it('flags a number where a string is declared', () => {
    const declared = parseAppConfig(`export interface AppConfig { a: { b: string } }`);
    expect(typeDisagreements({ a: { b: 2 } }, declared)).toEqual([
      'a.b: declared string, config has number',
    ]);
  });

  it('flags a scalar where an array is declared', () => {
    const declared = parseAppConfig(`export interface AppConfig { d: string[] }`);
    expect(typeDisagreements({ d: 'x' }, declared)).toEqual([
      'd: declared string[], config has string',
    ]);
  });

  it('flags an array element of the wrong type', () => {
    const declared = parseAppConfig(`export interface AppConfig { d: string[] }`);
    expect(typeDisagreements({ d: ['x', 1] }, declared)).toEqual([
      'd: declared string[], element is not string',
    ]);
  });

  it('accepts an empty array under an array declaration', () => {
    const declared = parseAppConfig(`export interface AppConfig { d: string[] }`);
    expect(typeDisagreements({ d: [] }, declared)).toEqual([]);
  });

  it('says nothing about a key the interface does not declare, which is the other test', () => {
    const declared = parseAppConfig(`export interface AppConfig { a: { b: number } }`);
    expect(typeDisagreements({ a: { b: 1, z: 'x' } }, declared)).toEqual([]);
  });

  /**
   * A walker that skipped what it could not read would report no mismatches for
   * the part of the interface it never looked at. Every leaf type AppConfig
   * declares today is one of four primitives, so this stays total by failing.
   */
  it('throws rather than skipping a declared type it cannot read', () => {
    const declared = parseAppConfig(`export interface AppConfig { a: { b: SomeNamedType } }`);
    expect(() => typeDisagreements({ a: { b: 1 } }, declared)).toThrow(/cannot read the declared type/);
  });
});

/**
 * `UNDECLARED_BY_DESIGN` exists so a gate can ship while TD17's resolution is
 * still a user call. The hazard of any such allowlist is that the next real
 * drift gets appended to it instead of fixed, and the test then passes having
 * absorbed the finding — asserting the list against itself cannot catch that,
 * because both sides move together.
 *
 * What is checkable is the *reason* each entry is on the list: nothing reads it.
 * An entry naming a path some production file actually reads is not
 * operator-facing dead config, and fails here.
 */
describe('the undeclared-by-design allowlist', () => {
  it.each(UNDECLARED_BY_DESIGN)('%s is read by no production source', (path) => {
    expect(readersOf(path)).toEqual([]);
  });

  it.each(UNDECLARED_BY_DESIGN)('%s is still a key config.json carries', (path) => {
    expect(configLeaves(REAL_CONFIG)).toContain(path);
  });

  it.each(UNDECLARED_BY_DESIGN)('%s is still undeclared, so the entry is not stale', (path) => {
    expect(REAL_DECLARED.has(path)).toBe(false);
  });

  // The predicate control: the scan above is only evidence if it can find a
  // reader at all. `pipeline.maxRunMinutes` is read by `shared/lock.ts`.
  it('finds the production reader of a path that has one', () => {
    expect(readersOf('pipeline.maxRunMinutes').length).toBeGreaterThan(0);
  });

  it('does not count a test file as a production reader', () => {
    expect(readersOf('pipeline.schedule')).toEqual([]);
  });
});

/**
 * The value half of the same contract, for the two keys where a wrong value is
 * not a type error.
 *
 * Every other check in this file compares *shapes*: does `config.json` carry a
 * key `AppConfig` declares, and of the declared kind. `video.primaryGenerator`
 * and `video.fallbackGenerator` pass that check with any string at all, because
 * `AppConfig` types them as `string` — no config field in this repo is
 * union-typed. The set of strings that actually work is the generator registry,
 * and until now nothing compared the two artifacts.
 *
 * That gap is how `config.json` came to advertise `"primaryGenerator": "kling"`
 * for an integration that does not exist — the incident `provider.ts` and
 * `docs/architecture/video-provider.md` both name. `selectGenerator` throws on
 * an unknown slug, so the lie surfaced at run time, mid-pipeline, on a machine
 * with no operator watching. It belongs here instead, before anything runs.
 *
 * `index.test.ts` looks like it already covers this — it asserts
 * `resolveGeneratorSelection().primary.name` — but that file mocks
 * `shared/config.js`, so it resolves a fixture against the registry and would
 * stay green with any value whatsoever in the shipped `config.json`. This file
 * reads the real artifacts, which is why the assertion goes here.
 */
describe('config.json generator slugs against the real registry', () => {
  const registry = buildGeneratorRegistry();
  const video = (REAL_CONFIG as { video: Record<string, unknown> }).video;

  it('resolves the shipped primaryGenerator', () => {
    expect(() =>
      selectGenerator(
        {
          primaryGenerator: video['primaryGenerator'] as string,
          fallbackGenerator: video['fallbackGenerator'] as string,
        },
        registry,
      ),
    ).not.toThrow();
  });

  it('resolves it to a generator the registry actually holds', () => {
    const selection = selectGenerator(
      {
        primaryGenerator: video['primaryGenerator'] as string,
        fallbackGenerator: video['fallbackGenerator'] as string,
      },
      registry,
    );

    expect(registry).toContain(selection.primary);
  });

  // The slug is also what lands in a manifest, so it has to be a value the
  // manifest type admits. The registry self-check in `resolveGeneratorSelection`
  // asserts this for registered generators; this asserts it for the one the
  // operator actually configured, which is the narrower and more useful claim.
  it('records the configured primary as a manifest-recordable method', () => {
    expect(isGenerationMethod(video['primaryGenerator'] as string)).toBe(true);
  });

  // The predicate control: the assertions above are only evidence if this
  // machinery can reject a bad slug. Without it, a `selectGenerator` that threw
  // for nothing would read as three passes.
  it('rejects a slug the registry does not hold', () => {
    expect(() =>
      selectGenerator({ primaryGenerator: 'kling', fallbackGenerator: '' }, registry),
    ).toThrow(/unknown generator "kling"/);
  });
});
