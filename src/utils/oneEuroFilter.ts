/**
 * One-Euro Filter (Casiez, Roussel, Vogel — CHI 2012)
 * Adaptive low-pass filter that strongly eliminates micro-jitter when stationary
 * while remaining ultra-responsive during fast intentional movements.
 */

class LowPassFilter {
  private y: number | null = null;
  private s: number | null = null;

  filter(value: number, alpha: number): number {
    if (this.y === null || this.s === null) {
      this.y = value;
      this.s = value;
      return value;
    }
    const clampedAlpha = Math.max(0.0001, Math.min(1, alpha));
    this.y = value;
    this.s = clampedAlpha * value + (1 - clampedAlpha) * this.s;
    return this.s;
  }

  lastRawValue(): number {
    return this.y ?? 0;
  }

  hasLast(): boolean {
    return this.y !== null;
  }

  reset(): void {
    this.y = null;
    this.s = null;
  }
}

export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTime: number | null = null;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1.0 / (2 * Math.PI * Math.max(cutoff, 0.001));
    return 1.0 / (1.0 + tau / Math.max(dt, 1e-4));
  }

  setParams(minCutoff: number, beta: number, dCutoff = 1.0): void {
    this.minCutoff = Math.max(0.05, minCutoff);
    this.beta = Math.max(0, beta);
    this.dCutoff = Math.max(0.1, dCutoff);
  }

  filter(value: number, timestampSec: number): number {
    if (this.lastTime === null) {
      this.lastTime = timestampSec;
      this.dxFilter.filter(0, 1);
      return this.xFilter.filter(value, 1);
    }

    const dt = Math.max(1 / 240, Math.min(0.25, timestampSec - this.lastTime));
    this.lastTime = timestampSec;

    const dValue = this.xFilter.hasLast() ? (value - this.xFilter.lastRawValue()) / dt : 0;
    const edValue = this.dxFilter.filter(dValue, this.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    return this.xFilter.filter(value, this.alpha(cutoff, dt));
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTime = null;
  }
}

export class OneEuroFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.fx = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fy = new OneEuroFilter(minCutoff, beta, dCutoff);
  }

  setParams(minCutoff: number, beta: number, dCutoff = 1.0): void {
    this.fx.setParams(minCutoff, beta, dCutoff);
    this.fy.setParams(minCutoff, beta, dCutoff);
  }

  filter(x: number, y: number, timestampSec: number): [number, number] {
    return [this.fx.filter(x, timestampSec), this.fy.filter(y, timestampSec)];
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }
}

export class OneEuroFilter3D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  private fz: OneEuroFilter;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.fx = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fy = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.fz = new OneEuroFilter(minCutoff, beta, dCutoff);
  }

  setParams(minCutoff: number, beta: number, dCutoff = 1.0): void {
    this.fx.setParams(minCutoff, beta, dCutoff);
    this.fy.setParams(minCutoff, beta, dCutoff);
    this.fz.setParams(minCutoff, beta, dCutoff);
  }

  filter(x: number, y: number, z: number, timestampSec: number): [number, number, number] {
    return [
      this.fx.filter(x, timestampSec),
      this.fy.filter(y, timestampSec),
      this.fz.filter(z, timestampSec),
    ];
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}
