/**
 * The Mac's identity on the Feynest relay: its own P-256 signing key, kept
 * apart from the key it shares with phones. The room id is the SHA-256 of the
 * public key, so only this Mac can open its room. See shared/relay-protocol.ts.
 */

import crypto from "node:crypto";
import { helloSigningString, type RelayRole } from "../../shared/relay-protocol";

export interface RelayKeyPair {
  /** PKCS#8 DER, base64. */
  privateKey: string;
  /** SPKI DER, base64url: what the relay sees. */
  publicKey: string;
}

export function newRelayKey(): RelayKeyPair {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  };
}

/** An id on the relay: base64url SHA-256 of the SPKI bytes. */
export function relayIdFor(publicKey: string): string {
  return crypto.createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64url");
}

export function signHello(key: RelayKeyPair, roomId: string, role: RelayRole, ts: number): string {
  const privateKey = crypto.createPrivateKey({ key: Buffer.from(key.privateKey, "base64"), format: "der", type: "pkcs8" });
  return crypto.sign("sha256", Buffer.from(helloSigningString({ roomId, role, ts }), "utf8"), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
}

/** A one-time token for the pairing QR code; the relay only ever gets its hash. */
export function newInviteToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function inviteHash(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("base64url");
}
