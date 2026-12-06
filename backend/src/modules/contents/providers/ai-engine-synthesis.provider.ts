import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isWavBuffer,
  parseWavInfo,
  type AudioSynthesisProvider,
  type SynthesisInput,
  type SynthesisResult,
} from './audio-synthesis.provider.js';
import { AiEngineClient, aiEngineTimeoutMs } from './ai-engine.client.js';
import { ProviderError } from './provider-errors.js';

/** Kokoro TTS adapter backed by the existing FastAPI AI Engine. */
@Injectable()
export class AiEngineAudioSynthesisProvider implements AudioSynthesisProvider {
  readonly provider: string;
  readonly model: string;
  private readonly client: AiEngineClient;

  constructor(config: ConfigService) {
    this.provider = config.get<string>(
      'CONTENT_SYNTHESIS_PROVIDER',
      'ai-engine',
    );
    this.model = config.get<string>('CONTENT_SYNTHESIS_MODEL', 'kokoro');
    this.client = new AiEngineClient(
      config.get<string>('AI_ENGINE_BASE_URL', 'http://localhost:8080'),
      aiEngineTimeoutMs(config.get<number>('AI_ENGINE_TIMEOUT', 30000)),
      config.get<string>('AI_ENGINE_API_KEY', ''),
    );
  }

  async synthesize(input: SynthesisInput): Promise<SynthesisResult> {
    const audio = await this.client.postBinary('/tts/generate', {
      text: input.text,
      voice: input.voice,
      speed: input.speed,
    });
    if (audio.length === 0 || !isWavBuffer(audio)) {
      throw new ProviderError('TTS provider returned non-WAV or empty audio', {
        code: 'PROVIDER_BAD_REQUEST',
      });
    }
    const info = parseWavInfo(audio);
    return {
      audio,
      mimeType: 'audio/wav',
      format: 'wav',
      durationSeconds: info.durationSeconds,
      sampleRate: info.sampleRate,
    };
  }
}
