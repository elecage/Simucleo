// The phone as the motion sensor: from what its own sensors report to the
// values of the simulated MPU-6050. No browser here, so Node can test it.

/** How the phone is held (degrees), as a DeviceOrientationEvent has it. */
export interface Attitude {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
}

export interface Tilt {
  roll: number;
  pitch: number;
}

/** What the sensor is given: whole degrees, °/s, and g on top of gravity. */
export interface Motion extends Tilt {
  gx: number;
  gy: number;
  gz: number;
  ax: number;
  ay: number;
  az: number;
}

/** Shorter than this (ms) between two values, a rate is mostly noise. */
export const EVERY = 50;
/** A hand is never still: less than this counts as no turning (°/s), no shaking (g). */
const STILL = 6;
const CALM = 0.15;
/** Less than this (degrees) and the angle stays, or it would flicker between two. */
const SAME = 0.7;

const RAD = Math.PI / 180;
const clamp = (v: number, most: number) => Math.min(most, Math.max(-most, v)) || 0; // (no -0)

/**
 * The tilt of the screen as it is seen: right edge down is roll, lower edge
 * down is pitch, as when the board is dragged. `turned` is the angle of the
 * screen (screen.orientation.angle): the sensors know only the phone upright.
 * Null where the phone reports nothing.
 */
export function tiltOf({ beta, gamma }: Attitude, turned: number, last?: Tilt): Tilt | null {
  if (beta === null || gamma === null) return null;
  // Up, seen from the phone: x to its right, y to its top, z out of the glass.
  const x = -Math.cos(beta * RAD) * Math.sin(gamma * RAD);
  const y = Math.sin(beta * RAD);
  const z = Math.cos(beta * RAD) * Math.cos(gamma * RAD);
  const [c, s] = [Math.cos(turned * RAD), Math.sin(turned * RAD)];
  const right = x * c - y * s;
  const top = x * s + y * c;
  const pitch = Math.asin(clamp(top, 1)) / RAD;
  // Upright, a turn about the vertical says nothing of the roll: it stays.
  const roll = Math.hypot(right, z) < 0.15 ? (last?.roll ?? 0) : clamp(Math.atan2(-right, z) / RAD, 90);
  return { roll, pitch };
}

/** Follows the phone; `level` is the way it was held when told so. */
export class TiltFollower {
  private level: Tilt = { roll: 0, pitch: 0 };
  private raw: Tilt | null = null;
  private before: { t: number; roll: number; pitch: number; alpha: number | null } | null = null;
  private jolt: [number, number, number] = [0, 0, 0];
  private now: Motion = { roll: 0, pitch: 0, gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 0 };

  /** The way it is held now is level from here on. */
  setLevel() {
    if (this.raw) this.level = this.raw;
    this.before = null;
  }

  /** The phone's acceleration without gravity (m/s²). The hardest since the last value counts. */
  shaken(x: number | null, y: number | null, z: number | null, turned: number) {
    const [c, s] = [Math.cos(turned * RAD), Math.sin(turned * RAD)];
    const [px, py] = [x ?? 0, y ?? 0];
    // The sensor's X is down the screen and its Y to the right, as the shake is drawn.
    const g = [-(px * s + py * c), px * c - py * s, z ?? 0].map((v) => v / 9.81) as [number, number, number];
    if (Math.hypot(...g) > Math.hypot(...this.jolt)) this.jolt = g;
  }

  /** The values that changed, or null: too soon, nothing new, or nothing reported. */
  held(a: Attitude, turned: number, t: number): Partial<Motion> | null {
    if (this.before && t - this.before.t < EVERY) return null;
    const raw = tiltOf(a, turned, this.raw ?? undefined);
    if (!raw) return null;
    this.raw = raw;
    const { roll, pitch } = raw;
    const was = this.before;
    // After a pause (another app) the difference is no rate.
    const dt = was && t - was.t < 500 ? (t - was.t) / 1000 : 0;
    const rate = (d: number) => {
      const r = dt ? d / dt : 0;
      return Math.abs(r) < STILL ? 0 : clamp(Math.round(r), 500);
    };
    // The heading goes round (359° to 0°), and means little with the phone upright.
    const spun = was?.alpha != null && a.alpha !== null && Math.abs(pitch) < 60 ? ((a.alpha - was.alpha + 540) % 360) - 180 : 0;
    const g = Math.hypot(...this.jolt) < CALM ? [0, 0, 0] : this.jolt.map((v) => clamp(Math.round(v * 100) / 100, 4));
    this.jolt = [0, 0, 0];
    const angle = (v: number, old: number) => (Math.abs(v - old) < SAME ? old : clamp(Math.round(v), 90));
    const next: Motion = {
      roll: angle(roll - this.level.roll, this.now.roll),
      pitch: angle(pitch - this.level.pitch, this.now.pitch),
      gx: rate(was ? roll - was.roll : 0),
      gy: rate(was ? pitch - was.pitch : 0),
      gz: rate(spun),
      ax: g[0],
      ay: g[1],
      az: g[2],
    };
    // The first value goes out whole: the part may stand otherwise.
    const changed = Object.entries(next).filter(([k, v]) => !was || v !== this.now[k as keyof Motion]);
    this.before = { t, roll, pitch, alpha: a.alpha };
    this.now = next;
    return changed.length ? Object.fromEntries(changed) : null;
  }
}

/** Let go of: the tilt stays, nothing turns or shakes any more. */
export const AT_REST = { gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 0 };
