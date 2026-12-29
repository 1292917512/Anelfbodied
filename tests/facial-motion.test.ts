import { afterEach, describe, expect, it, vi } from 'vitest';
import { FacialMotion, motionTracks } from '../src/components/live2d/facial-motion';
import { ModelAudio, voiceLevel } from '../src/components/live2d/audio';

describe('live facial effects', () => {
  it('retains non-neutral static poses, authored motion and Bezier control points', () => {
    const make = (name: string, baseSegmentIndex: number) => ({
      id: { getString: () => name },
      baseSegmentIndex,
      segmentCount: 1,
    });
    const flat = {
      curves: [make('eye', 0), make('x', 1), make('mouth', 2), make('LipSync', 3)],
      segments: [
        { basePointIndex: 0, segmentType: 0 },
        { basePointIndex: 2, segmentType: 1 },
        { basePointIndex: 6, segmentType: 0 },
        { basePointIndex: 8, segmentType: 2 },
      ],
      points: [1, 1, 0, 0, 0.3, 0, 0.5, 0.5, 0, 0].map((value) => ({ value })),
    };
    expect(
      motionTracks(
        flat,
        new Map([
          ['eye', 1],
          ['x', 0],
          ['mouth', 0],
        ]),
      ),
    ).toEqual(['x', 'mouth', 'LipSync']);
  });
  it.each([
    ['ParamEyeBallX', 'ParamEyeBallY'],
    ['PARAM_EYE_BALL_X', 'PARAM_EYE_BALL_Y'],
  ])('follows with %s and yields to authored keys and expressions', (x, y) => {
    const face = new FacialMotion([x, y, 'mouth', 'eye'], ['eye'], ['mouth', 'missing']);
    expect(face.look(1, -1)).toBe(true);
    const addParameterValueByIndex = vi.fn();
    const model = { addParameterValueByIndex };
    face.apply(model, 0.05, 0.5);
    expect(face.blink).toBe(true);
    expect(face.mouth).toEqual([2]);
    expect(addParameterValueByIndex).toHaveBeenCalledTimes(3);
    expect(addParameterValueByIndex.mock.calls[0]![1]).toBeGreaterThan(0);
    expect(addParameterValueByIndex.mock.calls[0]![1]).toBeLessThan(0.36);
    expect(addParameterValueByIndex.mock.calls[1]![1]).toBeLessThan(0);
    expect(addParameterValueByIndex).toHaveBeenCalledWith(2, 0.4);
    addParameterValueByIndex.mockClear();
    face.tracks([x, 'eye', 'LipSync'], false);
    face.tracks([y], true);
    face.apply(model, 0.1, 0.9);
    expect(face.blink).toBe(false);
    expect(addParameterValueByIndex).not.toHaveBeenCalled();
    face.tracks(['mouth', 'EyeBlink'], false);
    expect(face.mouth).toEqual([]);
    expect(face.blink).toBe(false);
    face.look(0, 0);
    face.apply(model, 2, 0.7);
    expect(addParameterValueByIndex).not.toHaveBeenCalled();
  });
  it('never synthesizes ids on a model without the required parameters', () => {
    const face = new FacialMotion([], [], []);
    expect(face.blink).toBe(false);
    expect(face.look(1, 1)).toBe(false);
    const addParameterValueByIndex = vi.fn();
    face.apply({ addParameterValueByIndex }, 0.1, 1);
    expect(addParameterValueByIndex).not.toHaveBeenCalled();
  });
  it('gates quiet audio, clamps peaks and stays stable across different frame rates', () => {
    const quiet = new Float32Array(128).fill(0.004);
    const loud = new Float32Array(128).fill(0.8);
    expect(voiceLevel(quiet, 0, 0.01)).toBe(0);
    const start = voiceLevel(loud, 0, 0.01);
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(1);
    const sampled = Array.from({ length: 6 }).reduce<number>(
      (value) => voiceLevel(loud, value, 1 / 60),
      0,
    );
    expect(sampled).toBeCloseTo(voiceLevel(loud, 0, 0.1), 8);
    expect(voiceLevel(quiet, 1, 0.01)).toBeGreaterThan(1 - start);
    expect(voiceLevel(quiet, 1, 2)).toBeCloseTo(0);
  });
});

describe('model audio isolation', () => {
  afterEach(() => vi.unstubAllGlobals());
  function fixture() {
    const nodes: {
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      onended: (() => void) | null;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const disconnect = vi.fn();
    const analyser = vi.fn(() => ({
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(0.2),
      disconnect,
    }));
    const close = vi.fn();
    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(16)));
    vi.stubGlobal(
      'AudioContext',
      class {
        decodeAudioData = async () => ({});
        resume = async () => {};
        close = close;
        createAnalyser = analyser;
        currentTime = 12;
        createGain = () => output;
        createBufferSource() {
          const node = {
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            onended: null,
          };
          nodes.push(node);
          return node;
        }
      },
    );
    return { nodes, analyser, disconnect, close, output, audio: new ModelAudio() };
  }
  it('meters before the shared output gain and changes volume during playback', async () => {
    const { audio, nodes, output } = fixture();
    audio.setVolume(0);
    const signal = new AbortController().signal;
    await audio.play('muted', signal, true);
    expect(output.gain.value).toBe(0);
    expect(audio.amplitude(0.06)).toBeGreaterThan(0.4);
    audio.setVolume(0.35);
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.35, 12, 0.01);
    expect(nodes[0]!.stop).not.toHaveBeenCalled();
    await audio.play('two', signal);
    expect(output.connect).toHaveBeenCalledOnce();
    audio.dispose();
    expect(output.disconnect).toHaveBeenCalledOnce();
  });
  it('an obsolete abort or end event cannot stop the replacement sound', async () => {
    const { nodes, analyser, disconnect, close, audio } = fixture();
    const old = new AbortController(),
      current = new AbortController();
    await audio.play('one', old.signal);
    expect(analyser).not.toHaveBeenCalled();
    const stale = nodes[0]!.onended!;
    await audio.play('two', current.signal, true);
    old.abort();
    stale();
    expect(nodes[0]!.stop).toHaveBeenCalledTimes(1);
    expect(nodes[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(nodes[1]!.stop).not.toHaveBeenCalled();
    expect(audio.amplitude(0.05)).toBeGreaterThan(0.4);
    current.abort();
    expect(nodes[1]!.stop).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(audio.amplitude(0.05)).toBe(0);
    audio.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('releases smoothly on natural completion and rejects late fetches after disposal', async () => {
    const { audio, nodes } = fixture();
    await audio.play('one', new AbortController().signal, true);
    const peak = audio.amplitude(0.1);
    nodes[0]!.onended!();
    const falling = audio.amplitude(0.03);
    expect(falling).toBeLessThan(peak);
    expect(falling).toBeGreaterThan(0);
    expect(audio.amplitude(1)).toBe(0);
    const late = audio.play('late', new AbortController().signal);
    audio.dispose();
    await late;
    expect(nodes).toHaveLength(1);
  });
});
