/**
 * The small sounds a live call makes when nobody is talking: that she's
 * looking, working, reconnecting, back, or about to stop listening. Each is
 * under a quarter of a second, quiet, and faded in and out so it never clicks.
 *
 * 24 kHz mono PCM16, as the native audio plays it. Pure, tested in
 * tests/mobile-glasses-voice.test.ts.
 */

export type CueName = "shutter" | "looking" | "working" | "reconnecting" | "heard" | "ready" | "warning";

export const CUE_RATE = 24_000;
export const CUE_MAX_MS = 250;

interface Note {
  /** Hz, or null for a breath of noise. */
  hz: number | null;
  at: number;
  ms: number;
  /** 0…1 of full scale. A voice reply peaks at about 0.5. */
  gain: number;
}

const NOTES: Record<CueName, readonly Note[]> = {
  // Two short ticks, like a camera across the room.
  shutter: [
    { hz: null, at: 0, ms: 14, gain: 0.1 },
    { hz: null, at: 52, ms: 20, gain: 0.07 },
  ],
  looking: [
    { hz: 660, at: 0, ms: 80, gain: 0.055 },
    { hz: 880, at: 95, ms: 95, gain: 0.045 },
  ],
  working: [
    { hz: 523, at: 0, ms: 80, gain: 0.045 },
    { hz: 587, at: 95, ms: 95, gain: 0.035 },
  ],
  // Lower, and falling: she's away for a moment.
  reconnecting: [
    { hz: 330, at: 0, ms: 95, gain: 0.06 },
    { hz: 262, at: 110, ms: 115, gain: 0.05 },
  ],
  heard: [{ hz: 988, at: 0, ms: 45, gain: 0.05 }],
  ready: [
    { hz: 523, at: 0, ms: 105, gain: 0.06 },
    { hz: 784, at: 100, ms: 140, gain: 0.06 },
  ],
  warning: [
    { hz: 659, at: 0, ms: 110, gain: 0.07 },
    { hz: 494, at: 115, ms: 130, gain: 0.06 },
  ],
};

const frames = (ms: number): number => Math.round((ms * CUE_RATE) / 1000);

export const cueMs = (name: CueName): number => Math.max(...NOTES[name].map((n) => n.at + n.ms));

/** The sound itself, as samples. The same every time. */
export function cueSamples(name: CueName): Int16Array {
  const out = new Float32Array(frames(cueMs(name)));
  let seed = 7;
  for (const n of NOTES[name]) {
    const from = frames(n.at);
    const count = frames(n.ms);
    let last = 0;
    for (let i = 0; i < count && from + i < out.length; i++) {
      // A raised cosine: silent at both ends, whatever the length.
      const fade = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, count - 1));
      let v: number;
      if (n.hz === null) {
        seed = (seed * 16_807) % 2_147_483_647;
        // Softened, so it's a tick and not a hiss.
        last = last * 0.55 + ((seed / 2_147_483_647) * 2 - 1) * 0.45;
        v = last;
      } else {
        const t = (2 * Math.PI * n.hz * i) / CUE_RATE;
        v = Math.sin(t) * 0.88 + Math.sin(2 * t) * 0.12;
      }
      out[from + i] += v * fade * n.gain;
    }
  }
  return Int16Array.from(out, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32_767));
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  samples.forEach((v, i) => {
    bytes[i * 2] = v & 0xff;
    bytes[i * 2 + 1] = (v >> 8) & 0xff;
  });
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return out;
}

const made = new Map<CueName, string>();

/** Ready to play. Made the first time it's needed. */
export function cuePcm(name: CueName): string {
  const was = made.get(name);
  if (was) return was;
  const pcm = base64(cueSamples(name));
  made.set(name, pcm);
  return pcm;
}
