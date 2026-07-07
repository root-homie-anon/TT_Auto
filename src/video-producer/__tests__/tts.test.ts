import { describe, it, expect, vi, beforeEach } from 'vitest';

const { execFileMock, existsSyncMock, loadConfigMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  existsSyncMock: vi.fn(),
  loadConfigMock: vi.fn(),
}));

vi.mock('child_process', () => ({ execFile: execFileMock }));
vi.mock('fs', () => ({ existsSync: existsSyncMock }));
vi.mock('../../shared/config.js', () => ({ loadConfig: loadConfigMock }));

import { generateVoiceover } from '../tts.js';

const VOICE_ID = 'en-US-TestNeural';

function fakeProc(): { on: ReturnType<typeof vi.fn> } {
  return { on: vi.fn() };
}

function execFileImpl(error: Error | null) {
  return (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null) => void) => {
    cb(error);
    return fakeProc();
  };
}

describe('generateVoiceover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadConfigMock.mockReturnValue({ tts: { provider: 'edge-tts', voiceId: VOICE_ID } });
    existsSyncMock.mockReturnValue(true);
    execFileMock.mockImplementation(execFileImpl(null));
  });

  it('returns false and never spawns edge-tts on empty text', async () => {
    const ok = await generateVoiceover('', 'out.mp3');
    expect(ok).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('returns false and never spawns edge-tts on whitespace-only text', async () => {
    const ok = await generateVoiceover('   \n\t ', 'out.mp3');
    expect(ok).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('invokes edge-tts with the configured voice, the text, and the output path', async () => {
    await generateVoiceover('hello world', 'out.mp3');
    const call = execFileMock.mock.calls[0];
    expect(call).toBeDefined();
    expect(call![0]).toBe('edge-tts');
    expect(call![1]).toEqual([
      '--voice',
      VOICE_ID,
      '--text',
      'hello world',
      '--write-media',
      'out.mp3',
    ]);
  });

  it('returns true when edge-tts succeeds and the output file exists', async () => {
    const ok = await generateVoiceover('some script', 'out.mp3');
    expect(ok).toBe(true);
  });

  it('returns false when edge-tts exits with an error', async () => {
    execFileMock.mockImplementation(execFileImpl(new Error('edge-tts boom')));
    const ok = await generateVoiceover('some script', 'out.mp3');
    expect(ok).toBe(false);
  });

  it('returns false when edge-tts completes but writes no output file', async () => {
    existsSyncMock.mockReturnValue(false);
    const ok = await generateVoiceover('some script', 'out.mp3');
    expect(ok).toBe(false);
  });
});
