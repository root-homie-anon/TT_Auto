import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config/load.js';
import { run } from '../src/proc/run.js';
import {
  claim,
  complete,
  enqueue,
  fail,
  heartbeat,
  release,
  sweepExpired,
} from '../src/queue/queue.js';
import { tempDb, type TempDb } from './helpers/temp-db.js';

const T0 = new Date('2026-01-01T00:00:00Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const defaults = { maxAttempts: 3 };

let t: TempDb;
beforeEach(async () => {
  t = await tempDb();
});
afterEach(async () => {
  await t.cleanup();
});

describe('enqueue / claim / complete', () => {
  it('claims the oldest runnable job and completes it', async () => {
    const a = await enqueue(
      t.db,
      { kind: 'test.noop', lane: 'cpu', payload: { n: 1 } },
      defaults,
      T0,
    );
    await enqueue(t.db, { kind: 'test.noop', lane: 'cpu', payload: { n: 2 } }, defaults, at(1));
    const job = await claim(t.db, 'cpu', 'w1', 60_000, at(10));
    expect(job?.id).toBe(a);
    expect(job?.payload).toEqual({ n: 1 });
    expect(job?.attempts).toBe(1);
    expect(await complete(t.db, a, 'w1', at(20))).toBe(true);
    expect((await t.db.job.findUniqueOrThrow({ where: { id: a } })).status).toBe('succeeded');
  });

  it('respects lanes and runAfter', async () => {
    await enqueue(
      t.db,
      { kind: 'test.noop', lane: 'net', payload: {}, delayMs: 5000 },
      defaults,
      T0,
    );
    expect(await claim(t.db, 'cpu', 'w1', 60_000, at(10_000))).toBeNull();
    expect(await claim(t.db, 'net', 'w1', 60_000, at(4_999))).toBeNull();
    expect(await claim(t.db, 'net', 'w1', 60_000, at(5_000))).not.toBeNull();
  });

  it('never hands the same job to two claimers in one process', async () => {
    await enqueue(t.db, { kind: 'test.noop', lane: 'cpu', payload: {} }, defaults, T0);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => claim(t.db, 'cpu', `w${i}`, 60_000, at(1))),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it('never hands the same job to two processes', async () => {
    const N = 60;
    for (let i = 0; i < N; i++) {
      await enqueue(t.db, { kind: 'test.noop', lane: 'cpu', payload: { i } }, defaults);
    }
    const tsx = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const worker = path.join(REPO_ROOT, 'tests', 'fixtures', 'claim-worker.ts');
    const outs = await Promise.all(
      ['p1', 'p2', 'p3', 'p4'].map((owner) =>
        run(process.execPath, [tsx, worker, t.file, owner], { timeoutMs: 60_000 }),
      ),
    );
    const perProcess = outs.map((o) => JSON.parse(o.stdout) as number[]);
    const ids = perProcess.flat();
    expect(ids).toHaveLength(N);
    expect(new Set(ids).size).toBe(N);
    // Contention actually happened: the work was split, not drained by one early starter.
    expect(perProcess.filter((p) => p.length > 0).length).toBeGreaterThan(1);
  });
});

describe('dedupe / debounce', () => {
  it('pushes runAfter of a queued job with the same key instead of inserting', async () => {
    const req = {
      kind: 'test.noop',
      lane: 'cpu',
      payload: { v: 1 },
      dedupeKey: 'render:v1',
      delayMs: 10_000,
    } as const;
    const a = await enqueue(t.db, req, defaults, T0);
    const b = await enqueue(t.db, { ...req, payload: { v: 2 } }, defaults, at(8_000));
    expect(b).toBe(a);
    const job = await t.db.job.findUniqueOrThrow({ where: { id: a } });
    expect(job.runAfter.getTime()).toBe(at(18_000).getTime());
    expect(job.payload).toEqual({ v: 2 });
    expect(await t.db.job.count()).toBe(1);
  });

  it('creates a follow-up when the keyed job is already running', async () => {
    const req = { kind: 'test.noop', lane: 'cpu', payload: {}, dedupeKey: 'render:v1' } as const;
    const a = await enqueue(t.db, req, defaults, T0);
    await claim(t.db, 'cpu', 'w1', 60_000, at(1));
    const b = await enqueue(t.db, req, defaults, at(2));
    expect(b).not.toBe(a);
  });
});

describe('retry / park', () => {
  it('backs off exponentially, then parks', async () => {
    const id = await enqueue(
      t.db,
      { kind: 'test.fail', lane: 'cpu', payload: {}, maxAttempts: 2 },
      defaults,
      T0,
    );
    const backoff = { backoffBaseMs: 30_000 };

    await claim(t.db, 'cpu', 'w1', 60_000, at(0));
    expect(await fail(t.db, id, 'w1', 'boom 1', backoff, at(100))).toBe('retry');
    let job = await t.db.job.findUniqueOrThrow({ where: { id } });
    expect(job.status).toBe('queued');
    expect(job.runAfter.getTime()).toBe(at(30_100).getTime());
    expect(await claim(t.db, 'cpu', 'w1', 60_000, at(30_099))).toBeNull();

    await claim(t.db, 'cpu', 'w1', 60_000, at(30_100));
    expect(await fail(t.db, id, 'w1', 'boom 2', backoff, at(30_200))).toBe('parked');
    job = await t.db.job.findUniqueOrThrow({ where: { id } });
    expect(job.status).toBe('parked');
    expect(job.lastError).toBe('boom 2');
  });

  it('parks a permanent failure on the first attempt', async () => {
    const id = await enqueue(
      t.db,
      { kind: 'test.fail', lane: 'cpu', payload: {}, maxAttempts: 3 },
      defaults,
      T0,
    );
    await claim(t.db, 'cpu', 'w1', 60_000, at(0));
    expect(await fail(t.db, id, 'w1', 'gone', { backoffBaseMs: 30_000 }, at(1), true)).toBe(
      'parked',
    );
    expect((await t.db.job.findUniqueOrThrow({ where: { id } })).attempts).toBe(1);
  });

  it('ignores a failure report from an owner that lost the lease', async () => {
    const id = await enqueue(t.db, { kind: 'test.fail', lane: 'cpu', payload: {} }, defaults, T0);
    await claim(t.db, 'cpu', 'w1', 60_000, at(0));
    expect(await fail(t.db, id, 'someone-else', 'x', { backoffBaseMs: 0 }, at(1))).toBe('lost');
  });
});

describe('leases', () => {
  it('re-queues a job whose lease expired, and the old owner loses it', async () => {
    const id = await enqueue(t.db, { kind: 'test.sleep', lane: 'cpu', payload: {} }, defaults, T0);
    await claim(t.db, 'cpu', 'crashed', 1_000, at(0));
    expect((await sweepExpired(t.db, at(999))).requeued).toBe(0);
    expect((await sweepExpired(t.db, at(1_001))).requeued).toBe(1);
    expect(await heartbeat(t.db, id, 'crashed', 1_000, at(1_002))).toBe(false);
    const again = await claim(t.db, 'cpu', 'w2', 1_000, at(1_003));
    expect(again?.id).toBe(id);
    expect(again?.attempts).toBe(2);
  });

  it('parks when the lease expires on the final attempt', async () => {
    const id = await enqueue(
      t.db,
      { kind: 'test.sleep', lane: 'cpu', payload: {}, maxAttempts: 1 },
      defaults,
      T0,
    );
    await claim(t.db, 'cpu', 'crashed', 1_000, at(0));
    const r = await sweepExpired(t.db, at(5_000));
    expect(r.parkedIds).toEqual([id]);
    expect((await t.db.job.findUniqueOrThrow({ where: { id } })).status).toBe('parked');
  });

  it('heartbeat extends the lease so the sweeper leaves it alone', async () => {
    const id = await enqueue(t.db, { kind: 'test.sleep', lane: 'cpu', payload: {} }, defaults, T0);
    await claim(t.db, 'cpu', 'w1', 1_000, at(0));
    expect(await heartbeat(t.db, id, 'w1', 1_000, at(900))).toBe(true);
    expect((await sweepExpired(t.db, at(1_500))).requeued).toBe(0);
  });

  it('release on graceful shutdown does not burn an attempt', async () => {
    const id = await enqueue(t.db, { kind: 'test.sleep', lane: 'cpu', payload: {} }, defaults, T0);
    await claim(t.db, 'cpu', 'w1', 60_000, at(0));
    expect(await release(t.db, 'w1')).toBe(1);
    const job = await t.db.job.findUniqueOrThrow({ where: { id } });
    expect(job.status).toBe('queued');
    expect(job.attempts).toBe(0);
  });
});
