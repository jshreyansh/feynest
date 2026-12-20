/**
 * The cryptography between the Mac and a paired phone, in the shapes Apple's
 * CryptoKit uses, so the Swift side is a few lines:
 *
 * - keys are P-256, public keys as X9.63 (0x04 ‖ X ‖ Y), base64;
 * - the shared key is HKDF-SHA256 over the ECDH secret (CryptoKit's
 *   sharedSecretFromKeyAgreement + hkdfDerivedSymmetricKey);
 * - messages are AES-256-GCM, a fresh 12-byte nonce each, tag appended;
 * - the Face ID key signs ECDSA-SHA256, DER (derRepresentation).
 */

import crypto from "node:crypto";
import type { SealedBox } from "../../shared/mobile-protocol";

export interface MacKeyPair {
  /** PKCS#8 DER, base64. */
  privateKey: string;
  /** X9.63, base64. */
  publicKey: string;
}

export function x963FromKey(key: crypto.KeyObject): string {
  const jwk = key.export({ format: "jwk" }) as { x?: string; y?: string };
  if (!jwk.x || !jwk.y) throw new Error("Not an EC public key");
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  return Buffer.concat([Buffer.from([4]), x, y]).toString("base64");
}

export function keyFromX963(b64: string): crypto.KeyObject {
  const raw = Buffer.from(b64, "base64");
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("Not an X9.63 P-256 public key");
  return crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") },
    format: "jwk",
  });
}

export function newMacKeyPair(): MacKeyPair {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: x963FromKey(publicKey),
  };
}

function privateFrom(pair: MacKeyPair): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.from(pair.privateKey, "base64"), format: "der", type: "pkcs8" });
}

/** The key one phone and this Mac share. Salt and info tie it to both. */
export function sharedKey(mac: MacKeyPair, phoneAgreeKey: string, macId: string, deviceId: string): Buffer {
  const secret = crypto.diffieHellman({ privateKey: privateFrom(mac), publicKey: keyFromX963(phoneAgreeKey) });
  const salt = Buffer.from(`${macId}\n${deviceId}`, "utf8");
  const info = Buffer.from("feynest-mobile-v1", "utf8");
  return Buffer.from(crypto.hkdfSync("sha256", secret, salt, info, 32));
}

export function seal(key: Buffer, plaintext: string): SealedBox {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString("base64"), ct: ct.toString("base64") };
}

/** The plaintext, or null when the box wasn't sealed with this key or was changed. */
export function open(key: Buffer, box: SealedBox): string | null {
  try {
    const iv = Buffer.from(box.iv, "base64");
    const all = Buffer.from(box.ct, "base64");
    if (iv.length !== 12 || all.length < 16) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(all.subarray(all.length - 16));
    return Buffer.concat([decipher.update(all.subarray(0, all.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function hmac(secret: string, message: string): string {
  return crypto.createHmac("sha256", Buffer.from(secret, "utf8")).update(message, "utf8").digest("base64");
}

export function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a, "base64");
  const y = Buffer.from(b, "base64");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Whether the phone's Face ID key signed this message. */
export function verifyFaceId(faceIdKey: string, message: string, derSignature: string): boolean {
  try {
    return crypto.verify("sha256", Buffer.from(message, "utf8"), keyFromX963(faceIdKey), Buffer.from(derSignature, "base64"));
  } catch {
    return false;
  }
}

/** A pairing code a person can read off a screen and type: 8 letters and digits, no look-alikes. */
export function newPairingCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalisePairingCode(code: string): string {
  const flat = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return flat.length === 8 ? `${flat.slice(0, 4)}-${flat.slice(4)}` : flat;
}

export function newToken(): string {
  return crypto.randomBytes(16).toString("base64url");
}
