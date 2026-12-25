// The phone's microphone and camera as the circuit's sound and light sensors:
// from samples to dB and lux. No browser here, so Node can test it.

/** Between two values (ms). */
export const EVERY_SOUND = 50;
export const EVERY_LIGHT = 100;
/** Said again after this many values that were the same: the slider may have been moved since. */
const AGAIN = 10;

/** What the room is when nobody makes a sound: as the sound sensor starts. */
export const QUIET = 40;
const LOUDEST = 100;
/** A muted or filtered microphone is not endlessly quiet. */
const LEAST = 0.0008;
/** A sound dies away at this rate (dB a value), or a clap would be over before the firmware looks. */
const FALL = 8;
/** Less than this (dB) and the value stays. */
const SAME = 2;

/** The loudest block of the samples: a clap is shorter than they are. */
export function loudest(samples: ArrayLike<number>, block = 256): number {
  let most = 0;
  for (let from = 0; from < samples.length; from += block) {
    const to = Math.min(samples.length, from + block);
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] ** 2;
    most = Math.max(most, Math.sqrt(sum / (to - from)));
  }
  return most;
}

/**
 * How loud it is against the quiet of the room, which it learns: phones say
 * nothing of real sound pressure, and each has another gain.
 */
export class Loudness {
  private floor: number | null = null;
  private level = QUIET;
  private told: number | null = null;
  private same = 0;

  /** The new level (whole dB), or null while it is much the same (said again now and then). */
  hear(rms: number): number | null {
    const heard = Math.max(rms, LEAST);
    // Down at once, up only slowly: a noise that stays is still a noise.
    if (this.floor === null) this.floor = heard;
    else if (heard < this.floor) this.floor += (heard - this.floor) * 0.3;
    else this.floor *= 1.00003;
    const db = Math.min(LOUDEST, Math.max(30, QUIET + 20 * Math.log10(heard / this.floor)));
    this.level = Math.max(db, this.level - FALL);
    const now = Math.round(this.level);
    if (this.told !== null && Math.abs(now - this.told) < SAME && ++this.same < AGAIN) return null;
    this.same = 0;
    return (this.told = this.told !== null && Math.abs(now - this.told) < SAME ? this.told : now);
  }
}

/** Lux, roughly, of a picture's mean brightness (0–255): covered about 2, a lit room some hundred, a lamp 2000. */
export const luxOf = (luma: number): number => 10 ** (0.3 + 3 * Math.sqrt(Math.min(255, Math.max(0, luma)) / 255));

/** Mean brightness of RGBA pixels. */
export function lumaOf(rgba: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) sum += 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
  return rgba.length ? sum / (rgba.length / 4) : 0;
}

export class Brightness {
  private smooth: number | null = null;
  private told: number | null = null;
  private same = 0;

  /** Lux (two digits that count), or null while it is much the same. */
  see(luma: number): number | null {
    this.smooth = this.smooth === null ? luma : this.smooth + (luma - this.smooth) * 0.6;
    const lux = Math.max(1, Number(luxOf(this.smooth).toPrecision(2)));
    if (this.told !== null && Math.abs(Math.log10(lux / this.told)) < 0.04 && ++this.same < AGAIN) return null;
    this.same = 0;
    return (this.told = this.told !== null && Math.abs(Math.log10(lux / this.told)) < 0.04 ? this.told : lux);
  }
}
