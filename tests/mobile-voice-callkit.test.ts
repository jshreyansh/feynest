import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { voiceCallEntitlements, voiceCallInfo } from "../mobile/app/plugins/withFeynestVoiceCall.js";
import * as voice from "../mobile/app/modules/feynest-voice/index.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

test("voice call plugin adds voip mode, Siri intent activity, and deduplicates idempotently", () => {
  const once = voiceCallInfo({
    UIBackgroundModes: ["audio", "remote-notification", "bluetooth-central"],
    NSUserActivityTypes: ["NSUserActivityTypeBrowsingWeb"],
  });
  const twice = voiceCallInfo(once);
  assert.deepEqual(twice, once);
  assert.ok(once.UIBackgroundModes.includes("voip"));
  assert.ok(once.UIBackgroundModes.includes("audio"));
  assert.ok(once.UIBackgroundModes.includes("bluetooth-central"));
  assert.equal(once.UIBackgroundModes.filter((m: string) => m === "voip").length, 1);
  assert.ok(once.NSUserActivityTypes.includes("INStartCallIntent"));
  assert.ok(once.NSUserActivityTypes.includes("NSUserActivityTypeBrowsingWeb"));
  assert.equal(typeof once.NSSiriUsageDescription, "string");
  assert.ok(once.NSSiriUsageDescription.length > 10);
});

test("voice call plugin preserves custom Siri usage description and adds Siri entitlement", () => {
  const info = voiceCallInfo({ NSSiriUsageDescription: "Custom Siri copy" });
  assert.equal(info.NSSiriUsageDescription, "Custom Siri copy");

  const ent = voiceCallEntitlements({ "com.apple.security.application-groups": ["group.com.feynest.mobile"] });
  assert.equal(ent["com.apple.developer.siri"], true);
  assert.deepEqual(ent["com.apple.security.application-groups"], ["group.com.feynest.mobile"]);
});

test("native module config registers FeynestVoiceAppDelegate and CallKit/PushKit/Intents frameworks", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "mobile/app/modules/feynest-voice/expo-module.config.json"), "utf8"));
  assert.deepEqual(cfg.apple.modules, ["FeynestVoiceModule"]);
  assert.deepEqual(cfg.apple.appDelegateSubscribers, ["FeynestVoiceAppDelegate"]);

  const podspec = fs.readFileSync(path.join(ROOT, "mobile/app/modules/feynest-voice/ios/FeynestVoice.podspec"), "utf8");
  for (const fw of ["AVFoundation", "CallKit", "PushKit", "Intents", "Network"]) {
    assert.ok(podspec.includes(fw), `FeynestVoice.podspec missing ${fw}`);
  }

  const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, "mobile/app/app.json"), "utf8"));
  assert.ok(appJson.expo.plugins.includes("./plugins/withFeynestVoiceCall"));

  const shortcuts = fs.readFileSync(path.join(ROOT, "mobile/app/modules/feynest-voice/app-intents/FeynestSiriShortcuts.swift"), "utf8");
  assert.ok(shortcuts.includes("AppShortcutsProvider"));
  assert.ok(shortcuts.includes("StartFeynestVoiceCallIntent"));
  assert.ok(shortcuts.includes("si.feynest.siri.startCall"));
  assert.ok(shortcuts.includes("Talk to \\(.applicationName)"));
  assert.ok(shortcuts.includes("Ask \\(.applicationName)"));
  assert.ok(shortcuts.includes("Wake \\(.applicationName)"));
  assert.ok(!shortcuts.includes("Call \\(.applicationName)"), "Avoid 'Call' phrase collision with Apple Phone");

  const bridge = fs.readFileSync(path.join(ROOT, "mobile/app/modules/feynest-voice/ios/CallKitBridge.swift"), "utf8");
  assert.ok(bridge.includes("si.feynest.siri.startCall"));
  assert.ok(bridge.includes("handleAppIntentStartCall"));
});

test("CallKit / VoIP / Siri JS wrappers degrade safely in Node without native module", async () => {
  assert.equal(voice.isCallKitAvailable(), false);
  assert.deepEqual(voice.getVoipToken(), { token: null, sandbox: false });
  assert.equal(await voice.startOutgoingCall("Alina"), null);
  await assert.doesNotReject(() => voice.endNativeCall("test-uuid"));
  await assert.doesNotReject(() => voice.setCallMuted(true));
  assert.doesNotThrow(() => voice.donateSiriCallShortcut("Alina"));
  assert.doesNotThrow(() => voice.playCue("looking", { loop: false, volume: 0.8 }));
  assert.doesNotThrow(() => voice.stopCue(60));

  for (const subscribe of [
    () => voice.onVoipToken(() => {}),
    () => voice.onIncomingCall(() => {}),
    () => voice.onCallAnswered(() => {}),
    () => voice.onCallEnded(() => {}),
    () => voice.onCallMuted(() => {}),
    () => voice.onSiriCallRequested(() => {}),
    () => voice.onNetworkPath(() => {}),
  ]) {
    const sub = subscribe();
    assert.equal(typeof sub.remove, "function");
    assert.doesNotThrow(() => sub.remove());
  }
});
