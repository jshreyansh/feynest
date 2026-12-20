# Feynest for iPhone

Talk to every manager on your Mac from your phone, and later from Ray-Ban Meta glasses.
It's a native SwiftUI app: Apple's own lists, navigation, search, sheets and, on iOS 26, Liquid Glass. It works on iOS 17 and up, where the glass falls back to system materials.

## What it does

- **Managers:** every manager on every workdesk, grouped by workdesk, with the ones waiting on you on top. Search, pull to refresh, swipe right to talk, long press for more.
- **Chat:** replies read like ChatGPT and Claude, your messages in bubbles, permissions and questions as cards in the chat.
- **Voice in the chat:** tap the waveform. The composer turns into a voice bar, replies are read out, and it listens again. Apple speech for now (free); a live voice comes next.
- **Glasses:** pair the Ray-Ban Meta glasses with the iPhone over Bluetooth and voice mode uses their mic and speakers. Hey Meta and walk mode come next.

## Safety, as the Mac enforces it

The phone only asks; the Mac decides.

- Allow is once only. Always-allow can't be sent from the phone.
- By voice, the Mac sends the exact words to read out and a one-time token (90 seconds). Only the spoken word "confirm" allows it, and the Mac checks the transcript itself.
- Deletes, pushes to main, deploys, payments, messages and secrets need Face ID: a Secure Enclave key signs that one request, and the Mac checks the signature.
- Secret questions are answered on the Mac.
- There is no command for permission modes or settings.
- Everything after pairing is sealed end to end (P-256 + HKDF + AES-GCM). The Supabase relay only passes sealed boxes and stores nothing.

## Build it

You need a Mac with Xcode 26 and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
cd mobile/ios
cp Config/Secrets.example.xcconfig Config/Secrets.xcconfig   # fill in the Supabase URL and anon key
brew install xcodegen
xcodegen generate
open FeynestMobile.xcodeproj
```

Pick your team under Signing & Capabilities and run it on your iPhone (Face ID and the Secure Enclave need a real device; the simulator uses keychain keys instead).

## Set up once on the Supabase project

1. Apply `supabase/migrations/20261220090000_mobile_relay.sql`. Its policies are what let only your account join your Mac's private channel.
2. Add `feynest://auth/callback` to Auth > URL Configuration > Redirect URLs.

## Pair

1. On the Mac: Feynest Settings > Phone, turn it on, then Pair a phone. It shows a code like `ABCD-2345`, good once for five minutes.
2. On the phone: sign in with the same GitHub account, pick the Mac, type the code.

The code proves both sides: the phone sends an HMAC of its keys with the code, and the Mac answers with an HMAC of its own key.
