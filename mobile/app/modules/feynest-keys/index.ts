import { requireNativeModule } from "expo-modules-core";
import type { PhoneKeys } from "../../src/link/keys";

/** The Swift module (ios/FeynestKeysModule.swift). Private keys stay in it. */
interface NativeKeys {
  deviceId(): string;
  relayPublicKey(): string;
  relaySign(message: string): string;
  agreePublicKey(): string;
  faceIdPublicKey(): string;
  signWithFaceId(message: string, reason: string): Promise<string>;
  openSession(macId: string, macAgreeKey: string): boolean;
  closeSession(macId: string): void;
  seal(macId: string, plaintext: string): { iv: string; ct: string };
  open(macId: string, iv: string, ct: string): string | null;
  hmac(code: string, message: string): string;
  pairedMac(): string | null;
  setPairedMac(json: string): void;
  clearPairedMac(): void;
  nextSeq(macId: string): number;
  resetSeq(macId: string): void;
}

const native = requireNativeModule<NativeKeys>("FeynestKeys");

export const nativeKeys: PhoneKeys = {
  deviceId: () => native.deviceId(),
  relayPublicKey: () => native.relayPublicKey(),
  relaySign: (message) => native.relaySign(message),
  agreePublicKey: () => native.agreePublicKey(),
  faceIdPublicKey: () => native.faceIdPublicKey(),
  signWithFaceId: (message, reason) => native.signWithFaceId(message, reason),
  openSession: (macId, macAgreeKey) => native.openSession(macId, macAgreeKey),
  closeSession: (macId) => native.closeSession(macId),
  seal: (macId, plaintext) => native.seal(macId, plaintext),
  open: (macId, box) => native.open(macId, box.iv, box.ct),
  hmac: (code, message) => native.hmac(code, message),
  pairedMac: () => native.pairedMac(),
  setPairedMac: (json) => native.setPairedMac(json),
  clearPairedMac: () => native.clearPairedMac(),
  nextSeq: (macId) => native.nextSeq(macId),
  resetSeq: (macId) => native.resetSeq(macId),
};
