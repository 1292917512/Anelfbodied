/** Smooth the voice amplitude using elapsed time, independently of the render rate. */
export function voiceLevel(samples: Float32Array, previous: number, seconds: number): number {
  let energy = 0;
  for (const value of samples) energy += value * value;
  const rms = Math.sqrt(energy / Math.max(1, samples.length));
  const target = Math.min(1, Math.max(0, rms - 0.008) * 5.5);
  const response = target > previous ? 0.035 : 0.085;
  const blend = 1 - Math.exp(-Math.max(0, seconds) / response);
  return previous + (target - previous) * blend;
}

interface Playback {
  node: AudioBufferSourceNode;
  meter?: AnalyserNode;
  samples?: Float32Array<ArrayBuffer>;
  detach(): void;
}

/** Owns one decoded voice track. Metering only reads this model's own playback. */
export class ModelAudio {
  private context?: AudioContext;
  private output?: GainNode;
  private volume = 1;
  private current?: Playback;
  private generation = 0;
  private level = 0;
  setVolume(volume: number) {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.output && this.context) {
      this.output.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.01);
    }
  }
  async play(url: string, signal: AbortSignal, meterVoice = false): Promise<void> {
    signal.throwIfAborted();
    this.stop();
    const generation = this.generation;
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error('模型语音读取失败');
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    if (generation !== this.generation) return;
    const context = (this.context ??= new AudioContext());
    const buffer = await context.decodeAudioData(bytes);
    signal.throwIfAborted();
    if (generation !== this.generation) return;
    await context.resume();
    signal.throwIfAborted();
    if (generation !== this.generation) return;
    const node = context.createBufferSource();
    node.buffer = buffer;
    const meter = meterVoice ? context.createAnalyser() : undefined;
    if (meter) meter.fftSize = 1024;
    const abort = () => {
      if (this.current?.node === node) this.stop();
    };
    const playback: Playback = {
      node,
      meter,
      samples: meter ? new Float32Array(meter.fftSize) : undefined,
      detach() {
        signal.removeEventListener('abort', abort);
        node.onended = null;
        node.disconnect();
        meter?.disconnect();
      },
    };
    this.current = playback;
    node.onended = () => {
      if (this.current !== playback) return;
      this.current = undefined;
      playback.detach();
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (!this.output) {
        const output = context.createGain();
        output.gain.value = this.volume;
        output.connect(context.destination);
        this.output = output;
      }
      node.connect(this.output);
      // Meter the source before the output gain so muting never changes lip motion.
      if (meter) node.connect(meter);
      node.start();
    } catch (error) {
      this.current = undefined;
      playback.detach();
      throw error;
    }
  }
  amplitude(seconds: number): number {
    const playback = this.current;
    if (playback?.meter && playback.samples) {
      playback.meter.getFloatTimeDomainData(playback.samples);
      this.level = voiceLevel(playback.samples, this.level, seconds);
    } else if (this.level) {
      this.level *= Math.exp(-seconds / 0.085);
      if (this.level < 0.001) this.level = 0;
    }
    return this.level;
  }
  stop(): void {
    this.generation++;
    this.level = 0;
    const playback = this.current;
    this.current = undefined;
    if (playback) {
      playback.detach();
      playback.node.stop();
    }
  }
  dispose(): void {
    this.stop();
    this.output?.disconnect();
    this.output = undefined;
    void this.context?.close();
    this.context = undefined;
  }
}
