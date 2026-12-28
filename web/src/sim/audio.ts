// Sound with Web Audio. I2S speakers play the samples the firmware sent;
// for buzzers there is one square-wave oscillator per sounding buzzer.
// A passive buzzer plays the frequency the firmware drives it at; an active
// buzzer has its own oscillator (about 2.3 kHz) and only needs power.
import { useEffect, useRef } from "react";
import type { PlacedPart } from "../editor/model";
import type { VisualState } from "../parts/types";
import type { SoundFrame } from "./protocol";

const ACTIVE_HZ = 2300;
const VOLUME = 0.06;

let ctx: AudioContext | null = null;

/** Create/resume the audio context. Call from a user gesture (click). */
export function unlockAudio(): void {
  ctx ??= new AudioContext();
  void ctx.resume();
}

interface Voice {
  osc: OscillatorNode;
  gain: GainNode;
}

/** The sound toggle is on and the simulation runs. */
let sounding = false;
/** When each speaker's queue ends, in the audio context's time. */
const queued = new Map<string, number>();
/** Loudest a speaker gets (5.5 V on it). */
const SPEAKER = 0.6;

/**
 * Queue what the I2S speakers played in these frames. `speed` is simulated
 * over real time: a slow simulation sounds like a tape played slowly, so
 * that the sound has no holes.
 */
export function playSounds(sounds: SoundFrame[], speed: number): void {
  if (!sounding || !ctx) return;
  const rate = speed > 0.9 && speed < 1.1 ? 1 : Math.min(4, Math.max(0.05, speed));
  for (const s of sounds) {
    const bytes = Uint8Array.from(atob(s.pcm), (c) => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer);
    if (!pcm.length || s.rate < 8000 || s.rate > 96_000) continue;
    const now = ctx.currentTime;
    const end = queued.get(s.id) ?? 0;
    if (end > now + 0.5) continue; // too far ahead: leave some out
    // (Behind: start anew, with a margin for the frames' jitter.)
    const start = end < now ? now + 0.08 : end;
    const buffer = ctx.createBuffer(1, pcm.length, s.rate);
    buffer.copyToChannel(Float32Array.from(pcm, (v) => (v / 32768) * SPEAKER), 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(ctx.destination);
    source.start(start);
    queued.set(s.id, start + buffer.duration / rate);
  }
}

/** A short tick, as a relay's armature makes when it moves. */
function click(audio: AudioContext) {
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "square";
  osc.frequency.value = 1800;
  gain.gain.setValueAtTime(VOLUME * 1.5, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.015);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.03);
}

export function useCircuitAudio(visuals: Record<string, VisualState>, parts: PlacedPart[], enabled: boolean): void {
  const voices = useRef(new Map<string, Voice>());
  const relays = useRef(new Map<string, boolean>());

  useEffect(() => {
    sounding = enabled;
    return () => {
      sounding = false;
    };
  }, [enabled]);

  // Relays click when their contacts change over.
  useEffect(() => {
    for (const p of parts) {
      if (p.kind !== "relay") continue;
      const closed = !!visuals[p.id]?.closed;
      const was = relays.current.get(p.id);
      relays.current.set(p.id, closed);
      if (enabled && ctx && was !== undefined && was !== closed) click(ctx);
    }
  }, [visuals, parts, enabled]);

  useEffect(() => {
    const audio = ctx;
    const live = new Set<string>();
    if (enabled && audio) {
      for (const p of parts) {
        if (p.kind !== "buzzer-active" && p.kind !== "buzzer-passive") continue;
        const v = visuals[p.id];
        const on = (v?.on ?? 0) > 0.02;
        const hz = p.kind === "buzzer-active" ? ACTIVE_HZ : v?.freq;
        if (!on || !hz || hz < 20 || hz > 20_000) continue;
        live.add(p.id);
        let voice = voices.current.get(p.id);
        if (!voice) {
          const osc = audio.createOscillator();
          const gain = audio.createGain();
          osc.type = "square";
          gain.gain.value = 0;
          osc.connect(gain).connect(audio.destination);
          osc.start();
          voice = { osc, gain };
          voices.current.set(p.id, voice);
        }
        const t = audio.currentTime;
        voice.osc.frequency.setTargetAtTime(hz, t, 0.005);
        voice.gain.gain.setTargetAtTime(VOLUME * Math.min(1, (v?.on ?? 0) * 2), t, 0.01);
      }
    }
    for (const [id, voice] of voices.current) {
      if (live.has(id)) continue;
      const t = audio?.currentTime ?? 0;
      voice.gain.gain.setTargetAtTime(0, t, 0.01);
      voice.osc.stop(t + 0.1);
      voices.current.delete(id);
    }
  }, [visuals, parts, enabled]);

  // Silence everything when the component goes away.
  useEffect(() => {
    const map = voices.current;
    return () => {
      for (const v of map.values()) v.osc.stop();
      map.clear();
    };
  }, []);
}
