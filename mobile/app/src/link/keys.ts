/**
 * What the phone's keys can do. The real ones live in the Secure Enclave and
 * the keychain (modules/feynest-keys, Swift); tests use node:crypto ones with
 * the same maths. Private keys and the session key never reach JavaScript.
 */
export interface PhoneKeys {
  /** base64url SHA-256 of the relay key: how the relay and the Mac name this phone. */
  deviceId(): string;
  /** base64url SPKI DER of the key that signs the relay hello. */
  relayPublicKey(): string;
  /** base64url raw r||s P-256 signature over the message, with the relay key. */
  relaySign(message: string): string;
  /** base64 X9.63 key-agreement public key. */
  agreePublicKey(): string;
  /** base64 X9.63 public key of the signing key that needs Face ID. */
  faceIdPublicKey(): string;
  /** base64 DER signature with the Face ID key. Rejects if Face ID fails or is cancelled. */
  signWithFaceId(message: string, reason: string): Promise<string>;
  /** Derives and holds the sealing key for this Mac. False if its key is bad. */
  openSession(macId: string, macAgreeKey: string): boolean;
  closeSession(macId: string): void;
  seal(macId: string, plaintext: string): { iv: string; ct: string };
  open(macId: string, box: { iv: string; ct: string }): string | null;
  /** base64 HMAC-SHA256 keyed by the pairing code. */
  hmac(code: string, message: string): string;
  /** The paired Mac as JSON, kept in the keychain. */
  pairedMac(): string | null;
  setPairedMac(json: string): void;
  clearPairedMac(): void;
  /** The next command number for this Mac; kept across launches. */
  nextSeq(macId: string): number;
  resetSeq(macId: string): void;
}
