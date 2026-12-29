/** Exporters often include a flat neutral curve for every unused parameter. */
export function motionTracks(
  data: {
    curves: { id: { getString(): string }; baseSegmentIndex: number; segmentCount: number }[];
    segments: { basePointIndex: number; segmentType: number }[];
    points: { value: number }[];
  },
  defaults: ReadonlyMap<string, number>,
): string[] {
  const active: string[] = [];
  for (const curve of data.curves) {
    const name = curve.id.getString();
    const neutral = defaults.get(name);
    const first = data.segments[curve.baseSegmentIndex];
    const last = data.segments[curve.baseSegmentIndex + curve.segmentCount - 1];
    if (neutral === undefined || !first || !last || !curve.segmentCount) {
      active.push(name);
      continue;
    }
    // Cubism Bezier segments have two control points before the endpoint.
    const end = last.basePointIndex + (last.segmentType === 1 ? 3 : 1);
    for (let i = first.basePointIndex; i <= end; i++) {
      const point = data.points[i];
      if (!point || Math.abs(point.value - neutral) > 0.0001) {
        active.push(name);
        break;
      }
    }
  }
  return active;
}

/** Use only the model's real parameters. Authored tracks take priority over ambient effects. */
export class FacialMotion {
  private readonly parameters: Map<string, number>;
  private motion = new Set<string>();
  private expression = new Set<string>();
  private targetX = 0;
  private targetY = 0;
  private x = 0;
  private y = 0;
  private horizontal?: number;
  private vertical?: number;
  private readonly eyeX: string;
  private readonly eyeY: string;
  blink = false;
  mouth: number[] = [];
  constructor(
    parameters: string[],
    private readonly eyes: string[],
    private readonly lips: string[],
  ) {
    this.parameters = new Map(parameters.map((name, index) => [name, index]));
    this.eyeX = this.parameters.has('ParamEyeBallX') ? 'ParamEyeBallX' : 'PARAM_EYE_BALL_X';
    this.eyeY = this.parameters.has('ParamEyeBallY') ? 'ParamEyeBallY' : 'PARAM_EYE_BALL_Y';
    this.tracks([], false);
  }
  tracks(names: string[], expression: boolean) {
    if (expression) this.expression = new Set(names);
    else {
      this.motion = new Set(names);
      this.expression.clear();
    }
    const free = (name: string) => !this.motion.has(name) && !this.expression.has(name);
    this.blink = this.eyes.length > 0 && free('EyeBlink') && this.eyes.every(free);
    this.mouth = free('LipSync')
      ? this.lips
          .filter(free)
          .map((id) => this.parameters.get(id))
          .filter((index): index is number => index !== undefined)
      : [];
    this.horizontal = free(this.eyeX) ? this.parameters.get(this.eyeX) : undefined;
    this.vertical = free(this.eyeY) ? this.parameters.get(this.eyeY) : undefined;
  }
  look(x: number, y: number) {
    this.targetX = Math.max(-1, Math.min(1, x)) * 0.36;
    this.targetY = Math.max(-1, Math.min(1, y)) * 0.25;
    return this.parameters.has(this.eyeX) || this.parameters.has(this.eyeY);
  }
  apply(
    model: { addParameterValueByIndex(index: number, value: number): void },
    delta: number,
    voice: number,
  ) {
    const blend = 1 - Math.exp(-delta / 0.09);
    this.x += (this.targetX - this.x) * blend;
    this.y += (this.targetY - this.y) * blend;
    if (this.horizontal !== undefined && Math.abs(this.x) > 0.001)
      model.addParameterValueByIndex(this.horizontal, this.x);
    if (this.vertical !== undefined && Math.abs(this.y) > 0.001)
      model.addParameterValueByIndex(this.vertical, this.y);
    if (voice > 0)
      for (const index of this.mouth) model.addParameterValueByIndex(index, voice * 0.8);
  }
}
