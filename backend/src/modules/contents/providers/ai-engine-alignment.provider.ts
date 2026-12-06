import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import {
  normalizeAlignment,
  type AlignmentInput,
  type AlignmentProvider,
  type AlignmentResult,
} from './alignment.provider.js';
import { AiEngineClient, aiEngineTimeoutMs } from './ai-engine.client.js';
import { ProviderError } from './provider-errors.js';
import { parseWavInfo } from './audio-synthesis.provider.js';

interface AlignResponse {
  words?: unknown;
  duration?: unknown;
  sample_rate?: unknown;
  audio_sha256?: unknown;
}

/**
 * Exact-bytes alignment adapter.
 *
 * Sends the stored AudioAsset WAV bytes to the engine's `/tts/align`
 * endpoint (no re-synthesis) and fences the result on the SHA-256 echo:
 * the engine returns the hash of the exact bytes it aligned, and anything
 * other than the hash of the bytes we sent is rejected as a non-retryable
 * INVALID_ALIGNMENT failure. This guarantees persisted timestamps were
 * calculated against the exact stored asset.
 */
@Injectable()
export class AiEngineAlignmentProvider implements AlignmentProvider {
  readonly provider = 'ai-engine';
  private readonly logger = new Logger(AiEngineAlignmentProvider.name);
  private readonly client: AiEngineClient;

  constructor(config: ConfigService) {
    this.client = new AiEngineClient(
      config.get<string>('AI_ENGINE_BASE_URL', 'http://localhost:8080'),
      aiEngineTimeoutMs(config.get<number>('AI_ENGINE_TIMEOUT', 30000)),
      config.get<string>('AI_ENGINE_API_KEY', ''),
    );
  }

  async align(input: AlignmentInput): Promise<AlignmentResult> {
    const expectedSha256 = createHash('sha256')
      .update(input.audio)
      .digest('hex');

    const response = await this.client.postMultipart<AlignResponse>(
      '/tts/align',
      { text: input.text },
      {
        fieldName: 'audio',
        filename: 'audio.wav',
        contentType: input.mimeType || 'audio/wav',
        data: input.audio,
      },
    );

    if (typeof response.audio_sha256 !== 'string') {
      throw new ProviderError(
        'Alignment provider response is missing audio_sha256',
        { code: 'INVALID_ALIGNMENT' },
      );
    }
    if (response.audio_sha256.toLowerCase() !== expectedSha256) {
      throw new ProviderError(
        `Alignment source hash mismatch: provider aligned ${response.audio_sha256}, expected stored asset ${expectedSha256}`,
        { code: 'INVALID_ALIGNMENT' },
      );
    }

    const storedInfo = parseWavInfo(input.audio);
    const providerDuration =
      typeof response.duration === 'number' ? response.duration : undefined;
    const duration = storedInfo.durationSeconds ?? providerDuration;
    const normalized = normalizeAlignment(response.words, duration);
    this.logger.debug(
      `Alignment produced ${normalized.words.length} words for ${input.audio.length} stored audio bytes (hash verified)`,
    );
    return { words: normalized.words, durationSeconds: duration };
  }
}
