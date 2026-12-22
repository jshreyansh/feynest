# Glasses Mode — Product, Conversation UX & Technical Plan

> Status: **converged design, not built.** Supersedes the first draft of this file (same path).
> Hardware target: Ray-Ban Meta Gen 2 paired to Feynest for iPhone (`mobile/app/`). It works the same
> with AirPods or any Bluetooth headset: the glasses are a headset first.
> Verified against the codebase and public sources on **2026-12-22**. Every platform claim is tagged
> **✅ verified**, **⚠️ unverified / single source**, or **🧪 needs a hardware spike** (§9).
> Name: plain words only, "Glasses mode" in UI. No persona name.

---

## 0. The one principle

**Your own agent on your Mac is the brain. The phone and glasses are only ears and a mouth.**

- **Free tier (default, $0, no keys):** Apple on-device speech recognition + Apple on-device voice.
  Nothing leaves the sealed Mac↔iPhone link except fixed-text pushes the relay already sends.
- **Better voice (optional, your own key):** ElevenLabs (a better mouth) or Meta Muse Realtime Voice
  (a full-duplex conversational front end that *delegates every request to your Mac agent*). Neither
  replaces your agent.
- **Never:** a second assistant that answers on its own, guesses what you meant, or allows things.

---

## 1. What was verified or corrected from the first draft

### 1.1 Meta Wearables Device Access Toolkit (DAT, `meta-wearables-dat-ios`)

| Draft said | Reality | Tag |
|---|---|---|
| Modules `MWDATCore`, `MWDATCamera`, `MWDATInputs`, `MWDATSpeech` | Public modules are **`MWDATCore`** (discovery, registration, permissions, `DeviceSession`), **`MWDATCamera`** (stream + photo), **`MWDATDisplay`** (Ray-Ban Display only), **`MWDATMockDevice`** + `MWDATMockDeviceTestClient`. **No `MWDATInputs` or `MWDATSpeech` module is confirmed.** Some secondary summaries mention "Inputs / Speech / Audio Streaming" as *experimental features*, not shipped modules. | ✅ modules / ⚠️ experimental features |
| "12MP POV camera snap" | Photo capture exists (`capturePhoto(format: .jpeg / .heic)`), but Meta's docs **don't state photo resolution**. The stream tops out at **720×1280**, 2–30 fps, sent **over Wi-Fi** (BLE is control only). The SDK drops resolution, then frame rate, but never below 15 fps. | ✅ |
| "Temple double-tap via MWDATInputs" | The only documented touchpad behaviour: **a single tap pauses / resumes an active DAT stream, and the device owns it.** No third-party custom gesture is documented. | ✅ (absence) |
| Ship it via Native Build #12 | **App Store publishing of DAT apps is not supported yet** (Meta: "not currently supported, but we plan to"). You distribute to testers through Meta **release channels**, with **Developer Mode** on in the Meta AI app. The SDK's ExternalAccessory/MFi path can trigger App Store rejection. Requirements: **iOS 17.2+, Xcode 26.4+, Swift 6.3**. | ✅ |
| (implied) background camera | Not documented. Meta's sample **ends the session on `didEnterBackground`**. Plan for foreground-only camera. | ✅ (absence) |
| DAT gives us mic / speaker | **No.** Meta's docs describe no mic or speaker API. Voice goes through **standard iOS Bluetooth audio** (HFP for mic, A2DP for high-quality playback). That's good news: Phases 1–3 need **no Meta SDK at all**. | ✅ |
| "beamforming 5-mic, wearer-focused" | iOS receives **one processed mono stream over HFP** (wideband 16 kHz is typical). The glasses' beamforming happens on the device; we can't reach the array. | ⚠️ |

**Consequence:** DAT matters only for the camera ("look at this", Phase 4), and only for testers.
Everything voice-related is plain iOS audio.

### 1.2 Meta Muse Realtime Voice (`muse-realtime-voice-1.0`)

It's **real**: launched **2026-12-17** on the Meta Model API. Partners are LiveKit and Pipecat.

- **Transport:** one WebSocket per session, `wss://api.meta.ai/v1/voice/realtime`. Audio is **PCM16
  at 24 kHz**, base64 in JSON events. **No WebRTC, no SIP.** Every setting is fixed in the first
  "handshake" frame, which must arrive within 30 s. There's no `session.update`. ✅
- **Key handling:** the handshake carries the raw Model API key. Meta says **"Never put the key in a web
  page or an app"** and expects you to run a relay. ✅ *This conflicts with the draft's "BYOK key in iOS
  Keychain, connect from the phone."* See the decision in §6.3 and open question Q4.
- **Split architecture:** `session.delegation: {"type": "CLIENT"}`. The voice model emits
  `conversation.delegation.created` (with a `delegation_id`) and says a short "on it" line. **Your
  client** does the work and returns `conversation.item.create { type: "commentary", role:
  "delegation_output", delegation_id, input_text }` plus `response.create`. The model then speaks the
  result **in its own words**. ✅ This is exactly the "Mac agent is the brain" seam. The phone forwards
  the delegation over the existing **E2EE** link to the Mac agent and posts the agent's reply back.
- **Quiet context:** a developer `instruction` item without `response.create` adds context silently.
  With it, the model speaks. This is how we inject "Claude in Onboarding Audit finished" mid-session. ✅
- **Turn-taking:** server VAD (`native_vad`, endpointing 200–1000 ms), or `manual_endpointing`
  (push-to-talk with `input_audio_buffer.commit`). **Barge-in is automatic**: the server stops the
  reply and the client must flush buffered audio. ✅
- **Price:** **$0.02 per connected minute**, metered per second **including silence** (≈ $1.20 per
  connected hour). Reasoning or Responses calls cost extra (we won't make any: our brain is the Mac).
  60-minute session cap (socket closes with 1008, re-open with `preseeded_history`). ✅ A **~2-minute
  no-audio idle drop** is reported. ⚠️
- **Languages:** 11 verified (EN, FR, DE, ES, PT, IT, ZH, JA, KO, HI, MS). 200+ voices. ✅
- **Data retention, training use and regions:** **not stated** on the pages read. ⚠️ Blocker for a
  privacy claim. Must be read in the Model API terms before shipping.
- **Not stated anywhere:** any Ray-Ban Meta or DAT tie-in. Muse is a generic cloud voice API, not a way into the glasses. ✅

**Design consequences:**
1. **Never keep Muse connected in standby.** Silence is billed, and the idle drop kills the session anyway.
   Muse is a **Live conversation** engine, opened only when you're actually talking.
2. **Muse paraphrases.** It must never voice an approval read-back or hear the "confirm". See §7.

### 1.3 Meta AI built-in voice, "Hey Meta", and Connectors

- **"Hey Meta" and Meta's own voice:** closed to us. We can't speak through Meta AI or receive its
  hotword. ✅ (Connect 2026 coverage mentions launching *display web apps* via "Hey Meta". That's single
  source and about Ray-Ban Display, not Gen 2 phone apps. ⚠️)
- **Notification readout on the glasses:** limited to Meta's integrated messaging apps. ⚠️ (Not
  re-verified; consistent with all sources.)
- **Meta AI Connectors:** in **preview, admitted in waves to selected developers**. Connectors built in
  the preview aren't public. They route through Meta's cloud, so they sit **outside our E2EE**, and
  they're pull-only. ✅ **Parked**; not in any phase below.

### 1.4 iOS background and locked-phone reality (the part the draft got most wrong)

| Draft said | Reality | Tag |
|---|---|---|
| "Hey Siri, start Feynest Glasses Mode", no unlock | App Intents can run while locked, but **starting microphone capture from the background or Lock Screen is blocked or fragile**. `AudioRecordingIntent` must start a Live Activity and keep it alive. Developers report `AVAudioSession.setActive` failing on the Lock Screen and "Target is not foreground" errors, and recording generally has to be *started* in the foreground. | ✅ rule / ⚠️ forum reports |
| Lock phone, glasses sit in "low-power A2DP standby, mic off, 4–6 h" | `UIBackgroundModes: audio` keeps the app alive **only while it is actually playing or recording**. With the mic off and no playback, iOS **suspends the app**. It can't then speak an update or open the mic by itself. A **silent audio loop** to stay alive is the classic App Review rejection (2.5.4) and holds the BT link awake. The battery number was invented, so it's removed. | ✅ |
| Speak updates while locked via `expo-speech` | `AVSpeechSynthesizer` needs our app alive with an active session. Devs report it **pausing on lock even with a background session**. Speech recognition **started** in the background errors (1700). Server-based recognition has a ~1-minute per-task limit; on-device has no network dependency. | ⚠️ forum reports |
| Live Activity "Talk" button opens the mic | Interactive Live Activity buttons (`LiveActivityIntent`, iOS 17+) run code, but **they can't reliably start recording from the Lock Screen** (same restriction). | ⚠️ 🧪 |
| (not considered) | **CallKit + PushKit VoIP** is the *one* sanctioned way a suspended iOS app gets woken, rings the user, and owns a full-duplex mic+speaker audio session in the background. The rule: every VoIP push **must** report a call to CallKit. That isn't a hack if the thing really is a voice call. Glasses **answer calls with a touchpad tap** natively. | ✅ rule / 🧪 glasses tap |
| (not considered) | **Siri `INStartCallIntent`**: "Hey Siri, call Antigravity on Feynest" is the documented locked-phone way to *start* a voice session in a third-party app. | ✅ rule / 🧪 via glasses |

**The honest iOS conclusion:** there is no free "always listening in your pocket" on iOS. There are
three legitimate shapes, and the design uses all three:

1. **Foreground session** (phone unlocked / app open, e.g. at your desk): anything goes. *OTA-able today.*
2. **Pings** (app suspended): APNs alert with a **custom earcon sound**, which plays in the glasses because
   notification sounds route to the connected headset 🧪. Fixed text, sealed content. *Needs no new
   permission; the relay already sends fixed-text pushes.*
3. **Calls** (app suspended, needs you): **the agent calls you.** You tap your glasses to answer. Now the app
   legitimately owns a background mic+speaker session for as long as the call lasts. *Native build.*

### 1.5 Codebase facts the plan builds on

- `expo-speech` (~58.0.4) **is** in `mobile/app/package.json`, present since the first mobile commit
  (95f486a7), so it's in the current binary. It needs no config plugin. ✅ The draft's OTA claim holds for
  *foreground*.
- `expo-speech-recognition` defaults to `playAndRecord` + `allowBluetooth` (**HFP**), so the glasses' mic
  is already used when dictating with glasses on. It offers `requiresOnDeviceRecognition`,
  `contextualStrings`, `iosVoiceProcessingEnabled` (echo cancel) and `iosCategory`. ✅
- `useDictation.ts` uses `en-US`, `continuous: false`, and **doesn't force on-device recognition**, so
  Apple's servers may transcribe. **Glasses mode must force on-device** for its privacy claim. ✅
- The voice-allow path already exists end to end. `prepare_voice_approval` → `voice_approval { readBack
  (≤240 chars), voiceToken (90 s), expiresAt }` → `answer_approval { via: "voice", voiceToken, transcript
  }`. The protocol comment says the transcript is **"the speech recogniser's transcript … Never the
  model's words."** Refusals already have spoken-ready words (`voice_confirm_word_missing`,
  `voice_token_stale`, `risky_needs_face_id`…) in `src/link/words.ts`. ✅
- Risk kinds: `delete, push_main, deploy, payment, message, secret`. The draft missed **`message`**
  (messages other people). The Mac already refuses risky voice allows (`risky_needs_face_id`). ✅
- Question asks can hold **several questions**, `options: null` (free text), `multiSelect`, `allowOther`,
  a `recommended` option, and `secret` (Mac-only). The voice design has to cover all of these (§4.3). ✅
- Progress signals we already get: `activity { plan: PlanStep[], jobs[], tasks[] }`, `thread_live`,
  `reply_done { text }`, `turn_ended { outcome }`. These are enough to narrate milestones **without
  any extra AI**. ✅
- `app.json` → `UIBackgroundModes` lists `audio` and `remote-notification` **four times each**: a
  prebuild plugin appends on every run. Harmless, but dedupe it in the next native build. ✅
- The relay sends APNs `apns-push-type: alert` with fixed text and a collapse id. Adding a `voip` push type
  is a relay change, but **the relay still sees no content**. ✅

---

## 2. Biggest UX decisions (what changed and why)

1. **"The agent calls you" replaces "auto-listen 8 s".** An open mic for 8 s after a question, in a bar,
   picks up the next person who speaks, and any "one" in a sentence can match "option 1". It's also
   socially odd: you can't tell anyone you're listening to your glasses. **A call is the most socially
   legible audio act there is.** You hear a ring, you tap your glasses (or decline), and everyone around
   understands "they're on a call". **Answering is the consent to listen.** We delete the auto-listen
   setting.
2. **Three intensities, not one firehose:** *Ping* (earcon only) → *Brief* (spoken, only if a session is
   already open) → *Call* (needs you now). You choose which events earn a call. Defaults: questions and
   approvals call, finishes ping.
3. **Progress is pulled, not pushed.** No thinking-pulse loop and no per-tool narration. After you send:
   one short ack, then silence, then **at most one milestone line** taken from the agent's own plan
   steps. Ask "what's it doing?" any time. Past ~25 s in a call: *"This'll take a bit. I'll call you
   back."* Hang up, ring back when done. That's how a good human assistant behaves.
4. **Verdict first, details on demand.** Every spoken update leads with one of a small set of verdicts
   (*Done. / Blocked. / Needs you. / Failed.*), then ≤ 2 sentences, then *"More on your phone"* or
   "more". Long answers are never read whole.
5. **Approvals never pass through a generative voice.** Even in Muse mode, approval read-backs are spoken
   by the deterministic local voice from the Mac's exact `readBack`, and "confirm" is heard by on-device
   recognition only.
6. **Settings → Glasses is five rows.** Everything else is a default (§5.1).
7. **It works with AirPods identically.** The glasses are detected as an audio route, not a special
   integration, until Phase 4 (camera).

---

## 3. Modes and state machine

### 3.1 Modes (what the user sees)

| Mode | When | Mic | App state | Ships |
|---|---|---|---|---|
| **Off** | default | – | – | – |
| **Ready** | Glasses mode on, headset connected | off | may be suspended | P1 (foreground), P2 (locked) |
| **Desk** | Ready + Feynest open in front of you | tap-to-talk | foreground | P1 (OTA) |
| **Call** | an agent calls you, or you call it | open (in-call) | background OK (CallKit) | P2 |
| **Live** | a Call with a full-duplex voice (BYOK Muse) | open, barge-in | background OK | P3 |

### 3.2 State machine (`glassesSession`)

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> Ready: turn on (Settings or header pill)
    Ready --> Off: turn off / headset gone 10 min

    Ready --> Ringing: ask arrives & rule = Call
    Ready --> Ready: finish arrives → Ping earcon
    Ready --> Dialing: you start (Siri call intent, in-app Talk, pill)
    Ringing --> Ready: declined / 25 s no answer → stays on phone card
    Ringing --> InCall: answered (glasses tap / phone)
    Dialing --> InCall

    state InCall {
        [*] --> Speaking
        Speaking --> Listening: line ends → "in" tone
        Speaking --> Listening: you talk over it (barge-in keyword in free tier, VAD in Live)
        Listening --> Confirming: free-form text heard (read-back on)
        Listening --> Sending: option / confirm / reply matched
        Listening --> Speaking: nothing matched → "Didn't catch that."
        Confirming --> Sending: grace 2 s passes / "send"
        Confirming --> Listening: "cancel" / "no"
        Sending --> Waiting: ack spoken
        Waiting --> Speaking: milestone (≤1) / reply_done / next queued ask
        Waiting --> CallBack: > 25 s & nothing pending
    }
    InCall --> Ready: you hang up / "that's all" / 20 s idle after last line
    CallBack --> Ready: "I'll call you back." (hang up)
    Ready --> Ringing: the pending turn ends (call-back)
```

Invariants:
- **Exactly one open ask is "on the line" at a time**, the oldest first. Others are queued: *"One more after this."*
- **Echo guard:** recognizer results are ignored while our own voice is speaking, except the barge-in
  keywords ("stop", "wait", "hold on") in the free tier. Live tier: provider VAD plus `iosVoiceProcessingEnabled`.
- **Any match is local and deterministic** (§4.4). Unmatched speech is discarded, never sent.

---

## 4. Conversation choreography

### 4.1 Audio route and earcons

Opening the mic on Bluetooth switches the glasses from **A2DP** (stereo, music) to **HFP** (mono,
duplex). That switch takes a noticeable moment and **clips the first ~300 ms** of anything played
during it 🧪 H1. So:

1. Activate `playAndRecord` + `allowBluetooth` (+ `allowBluetoothA2DP` off in-call).
2. Wait for `routeChange` → input port is the headset (time out 1.2 s → speak *"Using your phone's mic."* and continue; that isn't silent).
3. Only then play the **in tone** and start recognition.

Earcons are designed as one family: soft, wooden or glass timbre, ≤ 250 ms, −18 LUFS, no cartoon SFX.

| Earcon | Meaning | Shape |
|---|---|---|
| **in** | I'm listening | two notes rising (G→D), 180 ms |
| **out** | got it, mic closed | two notes falling, 160 ms |
| **ping-finish** | something finished (notification sound) | one warm note, 300 ms |
| **ping-needs** | needs you (notification sound, or call ring prelude) | two notes, same pitch, 350 ms |
| **risky** | needs Face ID on phone | low single note + short rest + same note |
| **error** | didn't work | one muted low note |

Ring for agent calls: a custom CallKit ringtone (≤ 30 s file) built from ping-needs. It's not the phone ringtone, so people know it's work, not a person.

### 4.2 Flow A: agent needs you while you're out (the headline flow)

1. Claude in *Onboarding Audit* raises `ask_user`. The Mac → relay sends a **VoIP push with fixed text**
   (`"An agent needs you"`). The phone wakes and reports an incoming call: **"Claude · Onboarding Audit"**
   (from the sealed queue the phone now decrypts).
2. Your glasses ring. **Tap to answer** 🧪 H3 (or decline: the card waits on the phone as today).
3. Feynest, on HFP: *"Onboarding Audit. Claude asks: run the DB migration on staging first? Staging,
   recommended, or skip?"* → **in** tone.
4. You: *"Staging."* → **out** tone → `answer_question` → *"Told Claude: staging."*
5. Nothing else is pending → *"That's all."* → hang up. Total ~12 s.

If you said something unmatched (someone talked to you): *"Didn't catch an option. Say staging or
skip, or hang up and it'll wait on your phone."* Then listen once more, then stop (no loops).

### 4.3 Question variants (all real shapes from `MobileQuestionAsk`)

- **Several questions:** asked one at a time, *"First of two."* Answers are sent together at the end (same as the card).
- **Recommended option:** read first with "recommended". **"Yes" / "the recommended one" picks it.**
- **multiSelect:** *"Pick any: lint, tests, build."* → "lint and tests" → read-back *"Lint and tests. Send?"* (always confirm multiSelect).
- **Free text (`options: null`) or `allowOther`:** dictation, then **read-back with 2 s grace** (or "send"), "cancel" aborts.
- **Long option labels** (> 6 words): read only the label; descriptions are spoken only on "what's the difference?".
- **`secret: true`:** *"That one's a secret, so answer it on your Mac."* No mic.

### 4.4 Flow B: approvals

- **Normal** (`risk: null`, `allowVia` includes `"voice"`): the phone sends `prepare_voice_approval`, then
  the **local voice reads the Mac's exact `readBack`** + *"Say confirm to allow, or deny."* → on-device
  recognition → `answer_approval { via: "voice", voiceToken, transcript }`. The Mac checks for "confirm"
  (`VOICE_CONFIRM_WORD`). The refusal words in `words.ts` are spoken as-is. The 90 s token comfortably
  covers one retry.
- **Risky** (`risk` set: delete, push_main, deploy, payment, **message**, secret): **risky** earcon →
  *"Claude wants to push to main in Tacit dev. That needs Face ID on your phone."* **No mic.** The call
  ends, and the phone card opens straight to the Face ID allow when you unlock.
- **Never by voice:** "always allow" (doesn't exist on the phone at all), secrets.

Local grammar (`intentMatcher`), whole-utterance match after normalisation, built on `contextualStrings`:
`confirm | deny | cancel | yes | no | option <n> | <option label> | skip | more | repeat | stop | wait |
what's it doing | send | that's all | hang up | call me back`. Anything else is free text, and only
where free text is expected.

### 4.5 Flow C: you give work, hands-free

Start from: Siri (*"Call my manager on Feynest"*, `INStartCallIntent`, P2 🧪 H5 via glasses), the
in-app **Talk** (P1), or the header pill.

1. **in** → *"Check why the sidebar badge didn't update and draft a fix."*
2. Endpointing: **1.2 s** of silence for free-form (0.6 s for grammar answers). "Send" ends it immediately.
3. **Read-back + grace** (default): *"To Antigravity: check the sidebar badge and draft a fix."* + 2 s.
   The read-back is **compressed, not verbatim**: first 12 words + "…" when long. "Cancel" works during it.
4. **out** → *"Sent."*

### 4.6 The 45-second turn (dead air without nagging)

| t | What you hear | Source |
|---|---|---|
| 0 s | **out** + "Sent." | local |
| 0–10 s | silence | – |
| first plan step change after 8 s | one line: *"Reading WorkdeskDrawer."* (verb + basename) | `activity.plan` |
| any time | "what's it doing?" → latest step + elapsed: *"Running the tests, about a minute in."* | `activity` |
| 25 s, still running | *"This'll take a bit. I'll call you back."* → hang up | local |
| on `reply_done` | rings back → verdict + ≤ 2 sentences | `reply_done.text` |

In **Desk** mode there's no hang-up. The milestone line is the same, and the finish plays **ping-finish** + spoken summary.
In **Live** (Muse) the model fills the gap naturally ("on it"). We feed plan steps as quiet developer
instructions, so it answers "what's it doing?" itself, but it **never invents progress**.

Hard rules: never more than **one unprompted line per 20 s**, never narrate tool calls, never loop a tone.

### 4.7 Speaking long technical answers

**Phase 1–2 (no Mac changes): the local ear-formatter** turns `reply_done.text` into speech:
- Lead with a verdict derived from `turn_ended.outcome` + first sentence (`error` → "Failed.").
- Take the first paragraph before any code fence, heading or list. Cap at **2 sentences / ~35 words / ~12 s**.
- Code blocks → *"There's a code change in two files."* Paths → basename without extension. URLs → "a link".
  Inline code → plain words. Markdown is stripped. Numbers are kept.
- Lists → *"Three things. First, … Say more for the rest."*
- End: *"More's on your phone."* "More" reads the next paragraph; "repeat" repeats.

**Phase 2 (Mac-side, additive): the agent writes its own spoken line.** A Feynest MCP tool
`say({ text })` (≤ 240 chars, plain words) is exposed to agents **only while the phone is in Glasses
mode**, with a one-line instruction in their context. The Mac forwards it as a new `spoken { terminalId,
text }` event. Old phones ignore unknown events, and new phones fall back to the ear-formatter when it's
absent. That's better than the draft's `[hands-free: …]` prefix, which would have polluted every
transcript the user reads on the Mac and been parsed heuristically.

### 4.8 Voice tiers, honestly

| | Free: Apple | ElevenLabs (your key) | Muse Realtime (your key) | OpenAI Realtime |
|---|---|---|---|---|
| Ears | on-device STT | on-device STT | Muse (cloud) for chat; **on-device STT for approvals** | cloud |
| Mouth | AVSpeechSynthesizer, Premium/Enhanced voices (user downloads in iOS Settings) | Flash v2.5, ~75–200 ms first audio, ≈ $0.05/1K chars ⚠️ (≈ 1¢ per summary) | 200+ voices, speech-to-speech | speech-to-speech |
| Barge-in | keywords only | keywords only | real (server VAD) | real |
| Brain | Mac agent | Mac agent | Mac agent via **client delegation** ✅ | wants to be the brain; Mac only as a tool |
| Cost | $0 | per character | $0.02/connected min, silence billed | per audio token (≈ $32/M in, $64/M out ⚠️) |
| Leaves the E2EE link | nothing | spoken lines | your voice + spoken lines | your voice + spoken lines |
| Verdict | **default** | best "just a nicer voice" | **best for Live** | **skip**: model-first, pricier, and Muse is delegation-native |

---

## 5. iPhone UI (Quiet Surface, mobile tokens)

All colours come from the mobile theme (`c.text`, `c.textSecondary`, `c.textMuted`, `c.accent`,
`c.green`, `c.amber`, `c.borderSubtle`). No hex. Controls are the existing clear-glass `GlassSurface`
circles. Icon: lucide `Glasses` (present in `lucide-react-native`).

### 5.1 Settings → Glasses (five rows)

```
Glasses                                         
┌───────────────────────────────────────────────┐
│ Glasses mode                          [  ●  ] │
│ Ray-Ban Meta · connected                      │  ← live audio route; "No headset" muted
├───────────────────────────────────────────────┤
│ Talk to              Workdesk manager      ›  │  ← or a pinned thread
│ Call me for          Questions & approvals ›  │  ← + Finishes / Nothing (just ping)
│ Voice                Apple · Zoe (Premium) ›  │  ← ▶ sample in headset; "Better voice" subpage
│ Before sending       Read it back          ›  │  ← or Send right away
└───────────────────────────────────────────────┘
Risky permissions always need Face ID on your phone.
Everything you say is understood on this iPhone.        ← flips to provider wording when a key is set
```

"Better voice" subpage: ElevenLabs key / Muse key fields (Keychain, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`
so they're readable in a locked-phone call), a *Test* button, and one sentence on what leaves the phone.

Removed from the draft: auto-listen, "Everything" interrupt level, the separate "Ask Send?" choice
(it's read-back with "send"). Language follows the iOS language when STT supports it, else en-US.
Today it's hard-coded `en-US` in `useDictation`.

### 5.2 Chat header pill

A 28 px capsule right of the thread title, only when Glasses mode is on:
- **Ready:** `Glasses` icon + "Ready" (`textMuted`).
- **Listening:** icon + 3-bar level meter (`accent`, driven by `volumechange`).
- **On call:** `green` dot + "On call · 0:42".
- **Waiting on agent:** icon + "Working" (`textSecondary`), no animation loop.

Tap opens the voice sheet. Long-press turns Glasses mode off (with undo toast).

### 5.3 Voice sheet (not a full-screen takeover)

A bottom sheet at ~38% height over the chat, so the thread stays visible:
- **Top:** who you're talking to ("Antigravity · Tacit dev"), with call timer when in a call.
- **Middle:** live captions. Your words are in `text`, the agent's spoken line in `textSecondary`.
  Both land in the thread as normal messages (`via: "voice"`).
- **Bottom:** one 72 px clear-glass **mic / stop** circle, plus a "End" text button. Read-back shows
  as an inline chip "Sending in 2… · Cancel".
- **Ask on the line:** the existing ask card renders *in* the sheet, so tap still works mid-call.

### 5.4 Lock Screen / Dynamic Island

- **In a call:** CallKit owns the Lock Screen and Dynamic Island (green pill, "Feynest Audio"). We add
  nothing on top.
- **Ready, no call:** a Live Activity *only while the app is alive* (Desk, or within ~30 s after a call).
  Compact: `Glasses` glyph · "2 working". Expanded: workdesk name, "1 waiting on you", button **Open**.
  **No remote Live Activity pushes with content**, because APNs content-state is plaintext to Apple and the
  relay. Counts only, updated locally. Revisit after H7.

### 5.5 DevicesSheet

Under "This iPhone": a row **Glasses · Ray-Ban Meta** with route status and the Glasses mode switch.
It shows "AirPods Pro" etc. when that's the route. It's the same switch as Settings, not a second source of truth.

---

## 6. Architecture

### 6.1 Phone modules (`mobile/app/src/voice/`)

```
voice/
├── glassesConfig.ts    # the 5 settings + keys (SecureStore); useLink-safe selectors (no ?? [] in selectors)
├── glassesSession.ts   # the §3.2 state machine; single owner of mic + speaker; queue of asks
├── audioRoute.ts       # route + port name, HFP readiness wait, earcons (P1: JS via expo; P2: native module)
├── intentMatcher.ts    # §4.4 grammar, option/label fuzzy match, multiSelect, contextualStrings builder
├── earFormatter.ts     # §4.7 reply → spoken text; verdicts; "more" paging
├── narrator.ts         # §4.6 timing rules from activity / reply_done / turn_ended
├── speak.ts            # Mouth interface: apple (expo-speech) | elevenlabs
├── live/muse.ts        # P3: WebSocket client, CLIENT delegation ↔ macLink, quiet instructions
└── native/             # P2: CallKit/PushKit + Live Activity bridge (local Expo module)
```

`useDictation` stays the single recogniser. Glasses mode calls it with `requiresOnDeviceRecognition:
true`, `contextualStrings`, `iosVoiceProcessingEnabled: true`. If on-device isn't available for the
language, **say so and don't listen** (no silent cloud fallback).

### 6.2 Mac and relay changes (all additive, version-gated)

| Change | Where | Phase |
|---|---|---|
| `call` policy: which asks/finishes request a call vs ping | `electron/mobile-bridge` + phone setting synced as a new optional `glasses` field in hello/settings | P2 |
| VoIP push type, fixed text, separate token (`voip` topic) | `relay/src/apns.ts`, `core.ts` (`apns_voip` frame) | P2 |
| `say` MCP tool → `spoken` event | `feynest-bridge/src/mcp-server.ts`, `shared/mobile-protocol.ts` | P2 |
| `glasses_on` presence so the Mac knows to expose `say` | `shared/mobile-protocol.ts` (optional field) | P2 |

Old Macs: the phone sees no `spoken`, uses the ear-formatter, and sends alert pushes as today. Old phones ignore
new events. No existing field changes meaning.

### 6.3 Muse key placement (decision)

Meta says keys don't belong in apps. In BYOK the key is **the person's own**, on **their own phone**, in
Keychain, used only by them. That's the same threat model as a password manager, not a shipped secret.
**Recommendation:** phone-direct with the user's own key, with clear copy, *until* Meta's terms are
read for a prohibition. The alternative, the Mac holding the key and relaying 24 kHz PCM through our
relay, adds a hop of latency for no privacy gain (Meta hears the audio either way). → **Q4**.

### 6.4 Native build additions (P2)

- `UIBackgroundModes`: `audio`, `remote-notification`, **`voip`**, deduped. PushKit + CallKit entitlement.
- Local Expo module: `CXProvider` (incoming/outgoing), `PKPushRegistry`, the audio session handed to
  JS on `didActivate audioSession`, `INStartCallIntent` handling, Live Activity widget extension (`NSSupportsLiveActivities`).
- AVAudioSession route observer (port names), exposed as events.
- Store review note: real two-way voice sessions with the user's agent. Every VoIP push reports a call.

---

## 7. Privacy, E2EE and safety boundaries

1. **Free tier is fully local.** On-device STT, on-device TTS, sealed Mac↔phone link. Pushes carry fixed
   text only (unchanged). Call screen names come from the decrypted queue, never from the push.
2. **BYOK leaves one thing:** the audio you speak and the lines spoken to you go to *your* provider,
   under *your* key. The full reply, code, diffs and file contents never go to them. In Muse, the
   delegation result we return is the **spoken line** (`say` / ear-formatter output), not the transcript.
3. **Approvals are deterministic, always.** In any tier: exact `readBack` via the local voice; "confirm"
   via on-device recognition; the `voiceToken` never leaves the phone↔Mac link. During an approval, a Muse
   session's **mic stream is paused** (stop sending audio) and the model is told quietly "the user is
   answering a permission". It can't allow, deny, or paraphrase one.
4. **Risky = Face ID on the phone, by design.** Unchanged Mac enforcement (`risky_needs_face_id`), now
   including `message`.
5. **Bystanders:** unmatched speech is discarded on the spot. No audio is recorded to disk. Glasses mode
   never listens outside Desk-tap or an answered call.
6. **No self-triggering:** our own speech is never treated as input (echo guard). Agent text can't
   contain commands that the phone executes. Spoken output is output only.
7. **Secrets are never spoken** and never answerable by voice.

---

## 8. Roadmap

| Phase | Ships as | What you get | Main work |
|---|---|---|---|
| **0: spikes** | dev build, 1–2 days, real Gen 2 | answers to H1–H7 | §9 |
| **1: Desk** | **OTA** (JS only) | Glasses mode while Feynest is open: questions & normal approvals read aloud, tap-to-talk, read-back, ear-formatter, milestone line, header pill, voice sheet, Settings → Glasses (Voice/Talk to/Before sending) | `voice/*` minus native; on-device STT flags |
| **2: Calls** | **native build #11** + Mac + relay | the agent calls you while locked; Siri "call my manager"; ping earcons; call-back after long turns; `say` tool; Live Activity (local) | §6.2, §6.4 |
| **3: Better voice** | OTA (on #11) | ElevenLabs mouth; Muse Live with client delegation | `speak.ts`, `live/muse.ts` |
| **4: Look** | separate tester flavor (Meta release channel) | "Look at this": a DAT photo into the thread, foreground only | DAT Swift module; **not App Store** |
| parked | – | Meta AI Connectors, "Hey Meta" | closed / preview / outside E2EE |

Phase 1 is honest about its limit in the UI: *"Keep Feynest open. Calls when locked come in the next app update."*

---

## 9. Hardware spikes (do before Phase 2 design freeze)

| # | Question | Pass if |
|---|---|---|
| H1 | A2DP→HFP switch time and clipping on Gen 2 | we know the wait; first word never clipped |
| H2 | Glasses touchpad tap → `MPRemoteCommandCenter` toggle reaches Feynest while it holds Now Playing (Desk tap-to-talk without touching the phone) | reliable in 20/20 tries |
| H3 | CallKit incoming call answered by a glasses tap; audio on glasses mic/speakers | works locked, pocketed |
| H4 | On-device STT + AVSpeechSynthesizer inside a CallKit background session, 5-minute call | no 1700 errors, no pauses |
| H5 | Siri from the glasses → `INStartCallIntent` for Feynest | starts a call locked |
| H6 | Notification custom sound plays in the glasses while music plays, phone locked | audible, ducks music |
| H7 | Battery: 2 h Ready with 6 pings + 3 calls (phone and glasses) | no worse than one 20-min phone call |

---

## 10. Locked product decisions (confirmed 2026-12-22 — Zero-Mode "Mom-Test" Refinement)

- **Zero Modes — One Mental Model:** No "Desk mode / Ambient mode / Live mode" switches and **no thread-header Glasses icon**. Voice is **whole-app level** across all paired Macs, workdesks, managers, 15+ threads, asks, and tasks:
  1. **You want to talk:** Tap **one `Talk` button** inside the bottom-right `DevicesSheet` (or `"Hey Siri, call Feynest"` in Native Build #11). Locks safely in your pocket while active; hang up / `"that's all"` closes cleanly with zero idle battery drain or API spend.
  2. **An agent needs you while locked (Native Build #11):** **One toggle in Settings** — `Ring me when agents need me` (CallKit + PushKit VoIP for questions & approvals; quiet single chime for normal completions; hangs up and calls back after >25 s turns).
- **Whole-App Signal Pool + Chief-of-Staff Voice Front-End (Never Derails Busy Chats):**
  - **Primary 10/10 Voice Engine (Native Build #11):** **OpenAI Realtime (`gpt-realtime`)** BYOK key stored in iPhone Keychain (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`), wrapped behind a pluggable `RealtimeVoiceAdapter` so **Meta Muse Realtime (`$0.02/min`)** and **Gemini Live** plug right in alongside the **Free Apple on-device fallback**.
  - Reads a compact live **World Radar** (~400 tokens) of all Macs/workdesks/threads/asks/tasks from `MultiHostManager` + silent 1-line live updates mid-call.
  - **Read-Only tools** (`read_thread_summary`, `list_tasks`, `read_artifact`) never touch or wake busy threads.
  - **Action tools** (`answer_question`, `start_new_thread`, `create_task`, `message_thread` with **Busy-Thread Guard** warning before touching a running thread, `handle_approval` pausing the generative mic for deterministic local `readBack` + on-device `"confirm"`, and Face ID enforcement for risky actions).
- **Long-reply spoken summaries:** Local `earFormatter` immediately, plus Mac `say({ text })` MCP tool in Native Build #11.
- **Bundling & Phase 4:** Ship quick UI/Signal-Pool cleanup OTA first, then **Native Build #11** (OpenAI Realtime 24 kHz PCM `AVAudioEngine` + CallKit/PushKit VoIP + Siri `INStartCallIntent` + Mac `say` tool + Relay `apns_voip`), then **Native Build #12** (Phase 4 Meta DAT POV Camera via Meta release channel).

---

### Sources
- Meta DAT iOS: [AGENTS.md](https://github.com/facebook/meta-wearables-dat-ios/blob/main/AGENTS.md),
  [iOS integration guide](https://wearables.developer.meta.com/docs/build-integration-ios/),
  [Extentos vendor notes (third party)](https://extentos.com/docs/vendors/meta)
- Muse Realtime Voice: [Meta developer blog](https://dev.meta.ai/resources/blog/introducing-muse-realtime-voice),
  [Meta research blog](https://research.meta.ai/blog/muse-realtime-voice),
  [API guide](https://dev.meta.ai/docs/muse-realtime-voice),
  [TechTimes pricing detail](https://www.techtimes.com/articles/332736/20261218/meta-muse-realtime-voice-api-opens-developers-2-cents-per-minute-bills-silence-reasoning-extra.htm)
- Meta platform: [The XR Beat, Connect day two](https://thexrbeat.com/meta-connect-day-two/),
  [VR.org on Display SDK](https://vr.org/articles/meta-ray-ban-display-developer-sdk-2026)
- iOS: [AudioRecordingIntent](https://developer.apple.com/documentation/appintents/audiorecordingintent),
  [Lock Screen setActive failure](https://developer.apple.com/forums/thread/836958),
  [background AudioRecordingIntent](https://developer.apple.com/forums/thread/815725),
  [speech in background](https://developer.apple.com/forums/thread/684059),
  [AVSpeechSynthesizer pauses on lock](https://developer.apple.com/forums/thread/849627)
- Pricing (secondary, check before quoting): [OpenAI gpt-realtime](https://developers.openai.com/api/docs/models/gpt-realtime),
  [heise comparison](https://heise.de/-11170104), [ElevenLabs API pricing](https://elevenlabs.io/pricing/api)
