/**
 * Proof-of-work solver for signed-out bug reports (§2.6).
 *
 * Computes SHA-256 over `${salt}:${installId}:${reportId}:${nonce}` until the
 * digest has at least `bits` leading zero bits. Runs off main's event loop via
 * `node:worker_threads`.
 */

import crypto from "node:crypto";
import { Worker } from "node:worker_threads";

export interface PowChallengeInput {
  salt: string;
  installId: string;
  reportId: string;
  bits: number;
}

export interface PowSolution {
  nonce: string;
  hash: string;
  iterations: number;
}

export function powPreimage(input: PowChallengeInput, nonce: string): string {
  return `${input.salt}:${input.installId}:${input.reportId}:${nonce}`;
}

export function hasLeadingZeroBits(digest: Uint8Array, bits: number): boolean {
  if (!Number.isInteger(bits) || bits < 0 || bits > digest.length * 8) return false;
  const fullBytes = Math.floor(bits / 8);
  for (let i = 0; i < fullBytes; i++) {
    if (digest[i] !== 0) return false;
  }
  const rem = bits % 8;
  if (rem > 0) {
    const mask = (0xff << (8 - rem)) & 0xff;
    if ((digest[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

export function verifyPow(input: PowChallengeInput & { nonce: string }): boolean {
  if (!Number.isInteger(input.bits) || input.bits < 0 || input.bits > 32) return false;
  const digest = crypto.createHash("sha256").update(powPreimage(input, input.nonce)).digest();
  return hasLeadingZeroBits(digest, input.bits);
}

function boundedIterations(value: number | undefined): number {
  const count = value ?? 20_000_000;
  if (!Number.isSafeInteger(count) || count < 1 || count > 20_000_000) {
    throw new Error("Invalid PoW iteration limit");
  }
  return count;
}

export function solvePowSync(
  input: PowChallengeInput & { maxIterations?: number },
): PowSolution {
  const { bits } = input;
  if (!Number.isInteger(bits) || bits < 0 || bits > 30) {
    throw new Error(`Invalid PoW difficulty: ${bits}`);
  }
  const maxIter = boundedIterations(input.maxIterations);
  const prefix = `${input.salt}:${input.installId}:${input.reportId}:`;
  for (let i = 0; i < maxIter; i++) {
    const nonce = i.toString(36);
    const digest = crypto.createHash("sha256").update(prefix + nonce).digest();
    if (hasLeadingZeroBits(digest, bits)) {
      return { nonce, hash: digest.toString("hex"), iterations: i + 1 };
    }
  }
  throw new Error(`PoW solver exceeded ${maxIter} iterations`);
}

const WORKER_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const crypto = require("node:crypto");

const { salt, installId, reportId, bits, maxIterations } = workerData;
const prefix = salt + ":" + installId + ":" + reportId + ":";
const fullBytes = Math.floor(bits / 8);
const rem = bits % 8;
const mask = rem > 0 ? ((0xff << (8 - rem)) & 0xff) : 0;

function matches(digest) {
  for (let i = 0; i < fullBytes; i++) {
    if (digest[i] !== 0) return false;
  }
  if (rem > 0 && (digest[fullBytes] & mask) !== 0) return false;
  return true;
}

for (let i = 0; i < maxIterations; i++) {
  const nonce = i.toString(36);
  const digest = crypto.createHash("sha256").update(prefix + nonce).digest();
  if (matches(digest)) {
    parentPort.postMessage({ ok: true, nonce, hash: digest.toString("hex"), iterations: i + 1 });
    process.exit(0);
  }
}
parentPort.postMessage({ ok: false, error: "PoW solver exceeded maxIterations" });
`;

/** Solves a PoW challenge off the main event loop in a worker thread. */
export function solvePow(
  input: PowChallengeInput & { maxIterations?: number; signal?: AbortSignal },
): Promise<PowSolution> {
  const { bits } = input;
  if (!Number.isInteger(bits) || bits < 0 || bits > 30) {
    return Promise.reject(new Error(`Invalid PoW difficulty: ${bits}`));
  }
  if (input.signal?.aborted) {
    return Promise.reject(new Error("PoW solver aborted"));
  }
  let maxIterations: number;
  try { maxIterations = boundedIterations(input.maxIterations); } catch (error) { return Promise.reject(error); }

  return new Promise<PowSolution>((resolve, reject) => {
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      workerData: {
        salt: input.salt,
        installId: input.installId,
        reportId: input.reportId,
        bits,
        maxIterations,
      },
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(new Error("PoW solver timed out"));
    }, 30_000);
    const cleanup = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(new Error("PoW solver aborted"));
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    worker.on("message", (msg: { ok: boolean; nonce?: string; hash?: string; iterations?: number; error?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (msg.ok && typeof msg.nonce === "string" && typeof msg.hash === "string") {
        resolve({ nonce: msg.nonce, hash: msg.hash, iterations: msg.iterations ?? 1 });
      } else {
        reject(new Error(msg.error ?? "PoW failed"));
      }
    });

    worker.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    worker.on("exit", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`PoW worker exited unexpectedly (${code})`));
    });
  });
}
