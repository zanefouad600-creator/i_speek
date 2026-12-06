import { createHash } from 'node:crypto';

export const AUDIO_SYNTHESIS_PROVIDER = Symbol('AUDIO_SYNTHESIS_PROVIDER');

export interface SynthesisInput {
  text: string;
  voice: string;
  speed: number;
  language: string;
}

export interface SynthesisResult {
  audio: Buffer;
  mimeType: string;
  format: string;
  durationSeconds?: number;
  sampleRate?: number;
}

/** Application-level text-to-speech contract. Adapters wrap external APIs. */
export interface AudioSynthesisProvider {
  readonly provider: string;
  readonly model: string;
  synthesize(input: SynthesisInput): Promise<SynthesisResult>;
}

export interface SynthesisFingerprintInput {
  text: string;
  provider: string;
  model: string;
  voice: string;
  language: string;
  format: string;
  speed: number;
}

/**
 * Deterministic identity of one logical synthesis result. The same page
 * text under the same provider settings always maps to the same fingerprint,
 * which makes repeated synthesis attempts idempotent.
 */
export function synthesisFingerprint(input: SynthesisFingerprintInput): string {
  const textHash = createHash('sha256').update(input.text).digest('hex');
  return createHash('sha256')
    .update(
      [
        textHash,
        input.provider,
        input.model,
        input.voice,
        input.language,
        input.format,
        String(input.speed),
      ].join('::'),
    )
    .digest('hex');
}

export interface WavInfo {
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  durationSeconds?: number;
}

/** Minimal RIFF/WAVE header parser used to validate and measure audio. */
export function parseWavInfo(buffer: Buffer): WavInfo {
  if (
    buffer.length < 44 ||
    buffer.toString('latin1', 0, 4) !== 'RIFF' ||
    buffer.toString('latin1', 8, 12) !== 'WAVE'
  ) {
    return {};
  }
  let sampleRate: number | undefined;
  let channels: number | undefined;
  let bitsPerSample: number | undefined;
  let dataBytes = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('latin1', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === 'fmt ' && chunkStart + 16 <= buffer.length) {
      channels = buffer.readUInt16LE(chunkStart + 2);
      sampleRate = buffer.readUInt32LE(chunkStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataBytes = chunkSize;
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  let durationSeconds: number | undefined;
  if (sampleRate && channels && bitsPerSample && dataBytes > 0) {
    const bytesPerSecond = (sampleRate * channels * bitsPerSample) / 8;
    if (bytesPerSecond > 0) {
      durationSeconds = dataBytes / bytesPerSecond;
    }
  }
  return { sampleRate, channels, bitsPerSample, durationSeconds };
}

export function isWavBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WAVE'
  );
}
