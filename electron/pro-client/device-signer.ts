/**
 * This Mac's identity to the Feynest cloud: the P-256 key it already has for
 * the phone relay, so its account device id is its relay id. Only reads the
 * key; pairing works the same with or without an account.
 */

import crypto from "node:crypto";
import { relayIdFor, type RelayKeyPair } from "../mobile-bridge/relay-identity";

export interface DeviceSigner {
  deviceId: string;
  /** SPKI DER, base64url. */
  publicKey: string;
  sign: (text: string) => string;
}

export function deviceSigner(key: RelayKeyPair): DeviceSigner {
  const privateKey = crypto.createPrivateKey({ key: Buffer.from(key.privateKey, "base64"), format: "der", type: "pkcs8" });
  return {
    deviceId: relayIdFor(key.publicKey),
    publicKey: key.publicKey,
    sign: (text) => crypto.sign("sha256", Buffer.from(text, "utf8"), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"),
  };
}
