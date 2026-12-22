/**
 * Zero-dependency Web Audio 16 kHz mono PCM-16 WAV recorder for Electron.
 * Produces clean WAV bytes directly consumable by scripts/voice_to_text.py.
 */

export class WavAudioRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 48000;

  async start(onLevel?: (level: number) => void): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is unavailable.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
      video: false,
    });

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    this.sampleRate = this.ctx.sampleRate;
    this.chunks = [];

    this.source = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessorNode is universally supported in Electron with zero external worker assets
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);

    this.processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(input));
      if (onLevel) {
        let sum = 0;
        for (let i = 0; i < input.length; i += 8) {
          sum += input[i] * input[i];
        }
        const rms = Math.sqrt(sum / Math.ceil(input.length / 8));
        onLevel(Math.min(1, rms * 5.5));
      }
    };

    this.source.connect(this.processor);
    this.processor.connect(this.ctx.destination);
  }

  async stop(): Promise<Uint8Array> {
    this.processor?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());

    const srcRate = this.sampleRate;
    if (this.ctx) {
      await this.ctx.close().catch(() => {});
    }

    this.processor = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;

    // Concatenate recorded chunks
    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const chunk of this.chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.chunks = [];

    // Downsample cleanly to 16 kHz mono PCM-16 WAV
    const targetRate = 16000;
    const ratio = srcRate / targetRate;
    const outLen = Math.max(1, Math.floor(merged.length / ratio));
    const downsampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(merged.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += merged[j];
        count++;
      }
      downsampled[i] = count > 0 ? sum / count : 0;
    }

    return encodePcm16Wav(downsampled, targetRate);
  }

  cancel(): void {
    this.processor?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
    this.chunks = [];
  }
}

function encodePcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
  const numBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + numBytes);
  const view = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, numBytes, true);

  let idx = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(idx, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    idx += 2;
  }

  return new Uint8Array(buf);
}
