import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolve } from 'path';

const {
  mockReadFileSync,
  mockWriteFileSync,
  mockExistsSync,
  mockMkdirSync,
  mockRenameSync,
  mockUnlinkSync,
} = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockMkdirSync: vi.fn(),
  mockRenameSync: vi.fn(),
  mockUnlinkSync: vi.fn(),
}));

vi.mock('fs', () => ({
  readFileSync: mockReadFileSync,
  writeFileSync: mockWriteFileSync,
  existsSync: mockExistsSync,
  mkdirSync: mockMkdirSync,
  renameSync: mockRenameSync,
  unlinkSync: mockUnlinkSync,
}));

vi.mock('../config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-test',
}));

import {
  ApprovalSchema,
  ApprovedVideoSchema,
  APPROVAL_WINDOW_HOURS,
  APPROVAL_FILE,
  ARCHIVE_DIR,
  EXPIRED_ARCHIVE_DIR,
  computeExpiry,
  isExpired,
  writeApproval,
  readApproval,
  approvalExists,
  archiveApproval,
  cancelApproval,
  type Approval,
  type ApprovedVideo,
} from '../approval.js';

const ROOT = '/tmp/tt-auto-test';
const GATE = resolve(ROOT, 'state', APPROVAL_FILE);

function sampleVideo(over: Partial<ApprovedVideo> = {}): ApprovedVideo {
  return { videoId: 'abc123', productSlug: 'magnesium-glycinate', title: 'A title', ...over };
}

function sampleApproval(over: Partial<Approval> = {}): Approval {
  return {
    runId: '2026-04-30-001',
    approvedAt: '2026-04-30T15:00:00.000Z',
    approvedVideos: [sampleVideo()],
    expiresAt: '2026-04-30T23:00:00.000Z',
    source: 'dashboard',
    ...over,
  };
}

beforeEach(() => {
  mockExistsSync.mockReturnValue(true);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('ApprovalSchema', () => {
  it('accepts a well-formed approval record', () => {
    expect(ApprovalSchema.safeParse(sampleApproval()).success).toBe(true);
  });

  it('rejects a blank runId', () => {
    expect(ApprovalSchema.safeParse(sampleApproval({ runId: '' })).success).toBe(false);
  });

  it('rejects a non-ISO approvedAt', () => {
    expect(ApprovalSchema.safeParse(sampleApproval({ approvedAt: 'yesterday' })).success).toBe(false);
  });

  it('rejects an unknown source', () => {
    const bad = { ...sampleApproval(), source: 'email' };
    expect(ApprovalSchema.safeParse(bad).success).toBe(false);
  });

  it('accepts an empty approvedVideos array', () => {
    expect(ApprovalSchema.safeParse(sampleApproval({ approvedVideos: [] })).success).toBe(true);
  });
});

describe('ApprovedVideoSchema', () => {
  it('rejects a blank videoId', () => {
    expect(ApprovedVideoSchema.safeParse(sampleVideo({ videoId: '' })).success).toBe(false);
  });

  it('allows an empty title', () => {
    expect(ApprovedVideoSchema.safeParse(sampleVideo({ title: '' })).success).toBe(true);
  });
});

describe('computeExpiry', () => {
  it('adds the default 8-hour window', () => {
    expect(computeExpiry(new Date('2026-04-30T15:00:00Z'))).toBe('2026-04-30T23:00:00.000Z');
  });

  it('honors a custom window', () => {
    expect(computeExpiry(new Date('2026-04-30T15:00:00Z'), 2)).toBe('2026-04-30T17:00:00.000Z');
  });
});

describe('isExpired', () => {
  it('is false before the expiry instant', () => {
    expect(isExpired(sampleApproval(), new Date('2026-04-30T22:59:59Z'))).toBe(false);
  });

  it('is true at the exact expiry instant', () => {
    expect(isExpired(sampleApproval(), new Date('2026-04-30T23:00:00Z'))).toBe(true);
  });

  it('is true after the expiry instant', () => {
    expect(isExpired(sampleApproval(), new Date('2026-05-01T00:00:00Z'))).toBe(true);
  });
});

describe('writeApproval', () => {
  it('computes approvedAt + expiresAt and returns the record', () => {
    const result = writeApproval({
      runId: '2026-04-30-001',
      approvedVideos: [sampleVideo()],
      source: 'cli',
      approvedAt: new Date('2026-04-30T15:00:00Z'),
    });
    expect(result.approvedAt).toBe('2026-04-30T15:00:00.000Z');
    expect(result.expiresAt).toBe('2026-04-30T23:00:00.000Z');
    expect(result.source).toBe('cli');
  });

  it('writes to a temp file then renames it into place (atomic)', () => {
    writeApproval({
      runId: '2026-04-30-001',
      approvedVideos: [sampleVideo()],
      source: 'dashboard',
      approvedAt: new Date('2026-04-30T15:00:00Z'),
    });
    expect(mockWriteFileSync.mock.calls[0]?.[0]).toBe(`${GATE}.tmp`);
    expect(mockRenameSync).toHaveBeenCalledWith(`${GATE}.tmp`, GATE);
  });

  it('writes the temp file before renaming', () => {
    writeApproval({ runId: 'r1', approvedVideos: [sampleVideo()], source: 'cli' });
    const writeOrder = mockWriteFileSync.mock.invocationCallOrder[0] ?? Infinity;
    const renameOrder = mockRenameSync.mock.invocationCallOrder[0] ?? -Infinity;
    expect(writeOrder).toBeLessThan(renameOrder);
  });

  it('allows approving nothing (empty array is legal)', () => {
    const result = writeApproval({ runId: 'r1', approvedVideos: [], source: 'cli' });
    expect(result.approvedVideos).toEqual([]);
  });

  it('throws when the constructed record is invalid', () => {
    expect(() =>
      writeApproval({ runId: '', approvedVideos: [sampleVideo()], source: 'cli' }),
    ).toThrow();
  });
});

describe('readApproval', () => {
  it('returns null when the gate file is absent', () => {
    mockExistsSync.mockReturnValue(false);
    expect(readApproval()).toBeNull();
  });

  it('returns the parsed approval when present and valid', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify(sampleApproval()));
    expect(readApproval()).toEqual(sampleApproval());
  });

  it('returns null on malformed JSON', () => {
    mockReadFileSync.mockReturnValue('not json{');
    expect(readApproval()).toBeNull();
  });

  it('returns null on schema-invalid JSON', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ runId: '', source: 'nope' }));
    expect(readApproval()).toBeNull();
  });
});

describe('approvalExists', () => {
  it('is true when a gate file is present', () => {
    mockExistsSync.mockReturnValue(true);
    expect(approvalExists()).toBe(true);
  });

  it('is false when no gate file is present', () => {
    mockExistsSync.mockReturnValue(false);
    expect(approvalExists()).toBe(false);
  });
});

describe('archiveApproval', () => {
  it('moves the gate file to the success archive keyed by runId', () => {
    const dest = archiveApproval(sampleApproval(), 'success');
    const expected = resolve(ROOT, 'state', ARCHIVE_DIR, '2026-04-30-001.json');
    expect(dest).toBe(expected);
    expect(mockRenameSync).toHaveBeenCalledWith(GATE, expected);
  });

  it('moves the gate file to the expired archive keyed by runId', () => {
    const dest = archiveApproval(sampleApproval(), 'expired');
    const expected = resolve(ROOT, 'state', EXPIRED_ARCHIVE_DIR, '2026-04-30-001.json');
    expect(dest).toBe(expected);
    expect(mockRenameSync).toHaveBeenCalledWith(GATE, expected);
  });

  it('falls back to writing the record when the live gate file is gone', () => {
    mockExistsSync.mockImplementation((p: unknown) => !String(p).endsWith(APPROVAL_FILE));
    const dest = archiveApproval(sampleApproval(), 'success');
    expect(mockRenameSync).not.toHaveBeenCalled();
    expect(mockWriteFileSync.mock.calls[0]?.[0]).toBe(dest);
  });
});

describe('cancelApproval', () => {
  it('unlinks the gate file and returns true when present', () => {
    mockExistsSync.mockReturnValue(true);
    expect(cancelApproval()).toBe(true);
    expect(mockUnlinkSync).toHaveBeenCalledWith(GATE);
  });

  it('returns false and unlinks nothing when absent (idempotent)', () => {
    mockExistsSync.mockReturnValue(false);
    expect(cancelApproval()).toBe(false);
    expect(mockUnlinkSync).not.toHaveBeenCalled();
  });
});

describe('constants', () => {
  it('pins the 8-hour approval window', () => {
    expect(APPROVAL_WINDOW_HOURS).toBe(8);
  });

  it('pins the gate-file and archive paths', () => {
    expect(APPROVAL_FILE).toBe('approved-to-post.json');
    expect(ARCHIVE_DIR).toBe('posted-archive');
    expect(EXPIRED_ARCHIVE_DIR).toBe('posted-archive/expired');
  });
});
