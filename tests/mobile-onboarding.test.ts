import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { readPairLink } from "../mobile/app/src/link/pairLink";
import { BEATS, BEAT_COUNT, clampStop, CONNECT_EXISTING_COPY, initialOnboardingPage, LAST_BEAT, storyBeats } from "../mobile/app/src/ui/onboarding/story";

const onboardingRoot = new URL("../mobile/app/src/ui/onboarding/", import.meta.url);
function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
    return entry.isDirectory() ? sourceFiles(url) : /\.[jt]sx?$/.test(entry.name) ? [url] : [];
  });
}
const ONBOARDING_FILES = [...sourceFiles(onboardingRoot), new URL("../mobile/app/src/app/pair.tsx", import.meta.url)];

test("onboarding UI guardrails: theme-only colors, no Sparkles, no faded GlassSurface", () => {
  assert.ok(ONBOARDING_FILES.some((file) => file.pathname.includes("/showcase/")));
  for (const file of ONBOARDING_FILES) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /(?<!&)#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/, `no hex colors in ${file.pathname}`);
    assert.doesNotMatch(src, /\bSparkles?(Icon)?\b|lucide-react-native\/.*sparkle/, `no Sparkles in ${file.pathname}`);
    assert.doesNotMatch(src, /createAnimatedComponent\s*\(\s*GlassSurface/, `no animated GlassSurface in ${file.pathname}`);
    assert.doesNotMatch(src, /<GlassSurface[^>]*\bopacity\b/, `no opacity on GlassSurface in ${file.pathname}`);
    assert.doesNotMatch(src, /StyleSheet\.absoluteFillObject/, `RN 0.88 styles in ${file.pathname}`);
  }
});

test("onboarding story has six ordered beats and returns paired users to Connect", () => {
  assert.deepEqual(BEATS.map((beat) => beat.key), ["workdesk", "chat", "chief", "decide", "devices", "connect"]);
  assert.equal(BEAT_COUNT, 6);
  assert.equal(LAST_BEAT, 5);
  assert.equal(initialOnboardingPage(0), 0);
  assert.equal(initialOnboardingPage(1), 5);
  assert.equal(initialOnboardingPage(3), 5);
  for (const beat of [...BEATS, CONNECT_EXISTING_COPY]) assert.match(beat.kicker, /^[A-Z& ]+$/, `${beat.key}: a plain label, no number or dot`);
});

test("the companion is the Chief of Staff, whatever one user calls theirs", () => {
  assert.equal(BEATS[2].kicker, "CHIEF OF STAFF");
  for (const file of ONBOARDING_FILES) {
    // The picture's file name is the only place the word may be.
    assert.doesNotMatch(readFileSync(file, "utf8").replaceAll("alina-watch-hero.jpg", ""), /alina/i, file.pathname);
  }
});

test("the Live Tour starts at the first stop and has no Connect once a Mac is paired", () => {
  const keys = (count: number, tour?: boolean) => storyBeats(count, tour).map((beat) => beat.key);
  const all = BEATS.map((beat) => beat.key);
  assert.deepEqual(keys(1, true), ["workdesk", "chat", "chief", "decide", "devices"]);
  assert.deepEqual(keys(0, true), all);
  assert.deepEqual(keys(0), all);
  assert.deepEqual(keys(2), all);
  assert.equal(initialOnboardingPage(2, true), 0);
  assert.equal(initialOnboardingPage(0, true), 0);
  assert.equal(clampStop(10, storyBeats(1, true).length - 1), 4);

  const flow = read("OnboardingFlow.tsx");
  assert.match(flow, /tour = false/);
  assert.match(flow, /const skipIntro = hasMac && !tour;/);
  assert.match(flow, /const finish = hasMac && tour;/);
  assert.match(flow, /onDone=\{onClose\}/);
  const dock = read("OnboardingDock.tsx");
  assert.match(dock, /finish \? "Done" : "Scan QR Code"/);
  assert.match(dock, /finish \? Check : QrCode/);
  assert.match(dock, /\{!finish && \(/);

  const pair = readFileSync(new URL("../mobile/app/src/app/pair.tsx", import.meta.url), "utf8");
  assert.match(pair, /params\.tour === "1" \|\| params\.tour === "true"/);
  assert.match(pair, /tour=\{isTour\}/);
  assert.match(pair, /onClose=\{isTour \? closeTour : \(\) => router\.back\(\)\}/);
  const settings = readFileSync(new URL("../mobile/app/src/app/settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /router\.push\("\/pair\?tour=1" as Href\)/);
  assert.match(settings, /label="Live tour"/);
});

test("the pager only ever heads for a real stop", () => {
  assert.equal(clampStop(-1), 0);
  assert.equal(clampStop(1.4), 1);
  assert.equal(clampStop(1.6), 2);
  assert.equal(clampStop(10), LAST_BEAT);
});

const read = (path: string) => readFileSync(new URL(path, onboardingRoot), "utf8");
const words = (s: string) => s.replace(/\s+/g, " ");

test("the story pages with a native scroll view, and its copy never scrolls", () => {
  const flow = read("OnboardingFlow.tsx");
  assert.match(flow, /<Animated\.ScrollView[^>]*\bhorizontal\b[^>]*\bpagingEnabled\b/);
  assert.match(read("useStoryPager.ts"), /useAnimatedScrollHandler/);
  // Adding a Mac opens on the last stop: it has to be scrolled to once the pages exist.
  assert.match(flow, /onContentSizeChange=\{onContentSizeChange\}/);
  for (const file of sourceFiles(onboardingRoot)) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /Gesture\.Pan|GestureDetector/, `no hand-made paging in ${file.pathname}`);
    assert.doesNotMatch(src, /<ScrollView/, `no vertical scrolling in ${file.pathname}`);
    assert.doesNotMatch(src, /contentHeight - \d+/, `no guessed heights in ${file.pathname}`);
  }
  for (const beat of BEATS) {
    assert.ok((beat.title + beat.titleMore).length <= 42, `${beat.key}: headline fits two lines`);
    assert.ok(beat.body.length <= 92, `${beat.key}: body fits two lines`);
  }
});

test("the showcases are the app's own components, not drawings of them", () => {
  const uses: Record<string, RegExp[]> = {
    WorkdeskShowcase: [/<WorkdeskCard\b/, /<ThreadRow\b/, /<GlassSurface\b/],
    ChatShowcase: [/<ManagerMark\b/, /<AgentOrbit\b/, /<CompanionPortrait\b/, /<GlassSurface\b/],
    DecisionShowcase: [/<AgentLogo\b/, /<GlassSurface\b/, /ScanFace/, /onReset\(\)/],
    ChiefShowcase: [/<Image\b/, /<GlassSurface\b/, /Tap for next/],
    DevicesShowcase: [/<GlassSurface\b/, /"Personal"/, /"Work"/, /"Cloud VM"/, /"Laptops & PCs"/, /"iPhone"/, /"Apple Watch"/, /"Meta Glasses"/, /\bBeta\b/, /<Plus\b[^>]*>\s*<Text[^>]*>\s*Pair\s*</],
    ConnectShowcase: [/<GlassSurface\b/, /LockKeyhole/, /feynest-mark\.png/],
  };
  const flow = read("OnboardingFlow.tsx");
  for (const [name, needs] of Object.entries(uses)) {
    const src = read(`showcase/${name}.tsx`);
    for (const need of needs) assert.match(src, need, name);
    assert.ok(flow.includes(`<${name} `), `the flow shows ${name}`);
  }
});

test("the Chief of Staff is the whole picture at full width, with the watch pill beside it", () => {
  const src = read("showcase/ChiefShowcase.tsx");
  assert.ok(src.includes('require("../../../../assets/onboarding/alina-watch-hero.jpg")'));
  assert.ok(existsSync(new URL("../../../assets/onboarding/alina-watch-hero.jpg", onboardingRoot)));
  assert.doesNotMatch(src, /feynest-avatar|FeynestAvatarView|glassesSession/, "no 3D here, so nothing swaps in over the picture");
  assert.match(src, /hero: \{ width: "100%", overflow: "hidden"/);
  assert.match(src, /contentFit="contain"/, "neither the hair nor the watch is cropped");
  assert.match(src, /const tall = height \/ \(1 \+ BREATHE\);/, "nor when it has grown");
  assert.match(src, /useReducedMotion/);
  assert.doesNotMatch(src, /\bopacity\b/, "it moves by transform only");
  assert.match(src, /<Portrait [^>]*\/>\s*<SideLight \/>\s*<GlassSurface [^>]*scheme="dark"[^>]*>\s*<PhoneIncoming\b[\s\S]*Calls you[\s\S]*<GlassSurface [^>]*scheme="dark"[^>]*>\s*<Watch\b[\s\S]*Watch & Glasses/);
  assert.ok(!existsSync(new URL("showcase/Artwork.tsx", onboardingRoot)));
});

test("the connected surfaces are two rows of two, with Beta in line", () => {
  const src = read("showcase/DevicesShowcase.tsx");
  assert.match(words(src), /\[ \{ name: "Laptops & PCs"[^\]]*"iPhone"[^\]]*\], \[ \{ name: "Apple Watch"[^\]]*"Meta Glasses"[^\]]*beta: true \}, \]/);
  assert.doesNotMatch(src, /position: "absolute"|adjustsFontSizeToFit/);
});

test("+ Pair leads to Connect, or straight to the scanner on a paired tour", () => {
  assert.match(read("OnboardingFlow.tsx"), /onPairPress=\{finish \? openScanner : \(\) => goTo\(lastStop\)\}/);
});

test("the manifesto stop and its art are gone", () => {
  assert.ok(!existsSync(new URL("showcase/ManifestoShowcase.tsx", onboardingRoot)));
  assert.ok(!existsSync(new URL("../../../assets/onboarding/manifesto-studio.jpg", onboardingRoot)));
  for (const file of ONBOARDING_FILES) assert.doesNotMatch(readFileSync(file, "utf8"), /manifesto/i, file.pathname);
});

test("the light behind the glass has a value for every stop", () => {
  const glow = read("AmbientGlow.tsx");
  for (const name of ["STOPS", "COOL", "WARM"]) {
    assert.equal(glow.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))?.[1].split(",").length, BEAT_COUNT, name);
  }
});

test("the demo approval never asks iOS for Face ID or reaches a Mac", () => {
  for (const file of sourceFiles(new URL("showcase/", onboardingRoot))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /expo-local-authentication|macLink|useLink\b/, file.pathname);
  }
});

test("no view that holds glass is faded", () => {
  // The dock and the pages move by transform. The only fades are on the dots, the button's label and the light behind.
  const flow = words(read("OnboardingFlow.tsx"));
  const page = flow.slice(flow.indexOf("function StoryPage"), flow.indexOf("export function OnboardingFlow"));
  assert.doesNotMatch(page, /opacity/);
  const fit = read("showcase/Fit.tsx");
  assert.doesNotMatch(fit, /opacity/);
  const dock = words(read("OnboardingDock.tsx"));
  for (const name of ["rise", "tuck"]) {
    const body = dock.match(new RegExp(`const ${name} = useAnimatedStyle\\((.*?)\\); const`))?.[1];
    assert.ok(body, `${name} is an animated style`);
    assert.doesNotMatch(body, /opacity/);
  }
});

test("onboarding flow keeps gated camera, Sample Workdesk, paste and link validation", () => {
  const flow = readFileSync(new URL("../mobile/app/src/ui/onboarding/OnboardingFlow.tsx", import.meta.url), "utf8");
  assert.match(flow, /Paste pairing link/);
  const dock = read("OnboardingDock.tsx");
  assert.match(dock, /Scan QR Code/);
  assert.match(dock, /Try Sample Workdesk/);
  assert.match(dock, /Paste pairing link/);
  assert.match(dock, /accessibilityRole="adjustable"/);
  // Camera only mounts when scannerOpen modal is visible (not auto-mounted on initial landing).
  assert.match(flow, /visible=\{scannerOpen\}/);
  assert.match(flow, /scannerOpen && permission\?\.granted/);
  assert.match(flow, /readPairLink\(data\)/);
  assert.match(flow, /readPairLink\(pasteDraft\)/);
});

test("readPairLink accepts pasted feynest://pair links and rejects garbage", () => {
  const room = "a".repeat(43);
  const invite = readPairLink(
    `  feynest://pair?m=mac-1&n=Studio+Mac&c=ABCD-2345&r=${room}&t=1234567890abcdef&u=https%3A%2F%2Ffeynest-relay.jshreyansh34.workers.dev  `,
  );
  assert.ok(invite);
  assert.equal(invite.macId, "mac-1");
  assert.equal(invite.macName, "Studio Mac");
  assert.equal(invite.code, "ABCD-2345");
  assert.equal(readPairLink("not a link"), null);
  assert.equal(readPairLink("ABCD-2345"), null);
});

test("worklet safety: colors are worked out before an animated style, never in one", () => {
  const themeSrc = readFileSync(new URL("../mobile/app/src/ui/theme.ts", import.meta.url), "utf8");
  assert.match(themeSrc, /export function alpha\([^)]*\): string \{\s*"worklet";/);
  assert.match(read("OnboardingDock.tsx"), /export function dockLift\([^)]*\): number \{\s*"worklet";/);
  for (const file of sourceFiles(onboardingRoot)) {
    for (const [block] of readFileSync(file, "utf8").matchAll(/useAnimated(?:Style|Props)\(\(\) => [^\n]*(?:\n {4}[^\n]*)*/g)) {
      assert.doesNotMatch(block, /alpha\(|interpolateColor\(/, file.pathname);
    }
  }
});
