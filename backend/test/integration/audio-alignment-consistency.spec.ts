/**
 * Audio/alignment source-consistency probe (post-fix contract).
 *
 * Contract under test: word timestamps persisted against an AudioAsset must
 * have been calculated against that asset's exact WAV bytes. The AI Engine
 * exposes this via `POST /tts/align`, which aligns caller-supplied bytes
 * (no re-synthesis) and echoes their SHA-256; the backend adapter fences
 * on that hash before persisting anything.
 *
 * History: before the fix, alignment came from `/tts/generate-and-align`,
 * which re-synthesizes internally — its audio never matched the stored
 * asset (see CONTENT_ALIGNMENT_INVESTIGATION.md). Those two failing probes
 * are now expressed as per-input fidelity assertions that pass with the
 * exact-bytes endpoint.
 *
 * Requires a reachable AI Engine at AI_ENGINE_BASE_URL (default
 * http://localhost:8080). When unreachable the tests log a warning and
 * return, keeping CI without an engine green.
 */
import { createHash } from 'node:crypto';
import { AiEngineAlignmentProvider } from '../../src/modules/contents/providers/ai-engine-alignment.provider.js';
import type { ConfigService } from '@nestjs/config';

const BASE_URL = process.env.AI_ENGINE_BASE_URL ?? 'http://localhost:8080';
const TEXT =
  'Hello brave new world. Learning English is fun and rewarding every single day.';
const VOICE = 'af_heart';
const SPEED = 1.0;

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function wavDurationSeconds(buffer: Buffer): number {
  const sampleRate = buffer.readUInt32LE(24);
  const channels = buffer.readUInt16LE(22);
  const bits = buffer.readUInt16LE(34);
  let offset = 12;
  let dataBytes = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataBytes = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  return dataBytes / ((sampleRate * channels * bits) / 8 || 1);
}

async function engineIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${BASE_URL}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function generateStoredAudio(): Promise<Buffer> {
  const response = await fetch(`${BASE_URL}/tts/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: TEXT, voice: VOICE, speed: SPEED }),
  });
  if (!response.ok) {
    throw new Error(`TTS generate failed: ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function alignViaEndpoint(audio: Buffer) {
  const form = new FormData();
  form.append('text', TEXT);
  form.append(
    'audio',
    new Blob([Uint8Array.from(audio)], { type: 'audio/wav' }),
    'page.wav',
  );
  const response = await fetch(`${BASE_URL}/tts/align`, {
    method: 'POST',
    body: form,
  });
  return response;
}

describe('AudioAsset / alignment source consistency (requires AI Engine)', () => {
  let engineUp = false;
  let storedAudio: Buffer;
  let storedHash: string;
  let storedDuration: number;

  beforeAll(async () => {
    engineUp = await engineIsUp();
    if (!engineUp) {
      console.warn(
        `[alignment-consistency] AI Engine unreachable at ${BASE_URL}; source-consistency assertions skipped`,
      );
      return;
    }
    storedAudio = await generateStoredAudio();
    storedHash = sha256(storedAudio);
    storedDuration = wavDurationSeconds(storedAudio);
  }, 120000);

  it('backend provider aligns the exact stored bytes (hash-fenced)', async () => {
    if (!engineUp) return;
    const provider = new AiEngineAlignmentProvider({
      get: (key: string, fallback?: unknown) =>
        key === 'AI_ENGINE_BASE_URL' ? BASE_URL : fallback,
    } as unknown as ConfigService);

    const result = await provider.align({
      text: TEXT,
      audio: storedAudio,
      mimeType: 'audio/wav',
      voice: VOICE,
      speed: SPEED,
    });

    expect(result.words.length).toBeGreaterThan(3);
    for (const word of result.words) {
      expect(word.start).toBeGreaterThanOrEqual(0);
      expect(word.end).toBeGreaterThanOrEqual(word.start);
      expect(word.end).toBeLessThanOrEqual(storedDuration + 0.5);
    }
  }, 180000);

  it('/tts/align returns the SHA-256 of the exact bytes it aligned', async () => {
    if (!engineUp) return;
    const response = await alignViaEndpoint(storedAudio);
    expect(response.ok).toBe(true);
    const json = (await response.json()) as {
      audio_sha256: string;
      words: Array<{ word: string; start: number; end: number }>;
    };

    expect(json.audio_sha256).toBe(storedHash);
    expect(json.words.length).toBeGreaterThan(3);
  }, 180000);

  it('source fidelity holds per-input even when synthesis realizations differ', async () => {
    if (!engineUp) return;
    const secondRealization = await generateStoredAudio();
    const secondHash = sha256(secondRealization);
    // Synthesis is nondeterministic in this deployment (documented in the
    // investigation): realizations differ, durations match. Alignment must
    // follow whichever bytes are submitted, input by input.
    console.warn(
      `[alignment-consistency] realization hashes differ: ${storedHash.slice(0, 12)} vs ${secondHash.slice(0, 12)} (equal=${storedHash === secondHash})`,
    );

    const first = (await (await alignViaEndpoint(storedAudio)).json()) as {
      audio_sha256: string;
    };
    const second = (await (
      await alignViaEndpoint(secondRealization)
    ).json()) as {
      audio_sha256: string;
    };
    expect(first.audio_sha256).toBe(storedHash);
    expect(second.audio_sha256).toBe(secondHash);
  }, 240000);
});
