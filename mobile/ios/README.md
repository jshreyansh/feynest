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
- Everything after pairing is sealed end to end (P-256 + HKDF + AES-GCM). The relay only passes sealed boxes, and keeps them for a week at most while a side is away.

## Install it

The app ships to TestFlight from GitHub Actions (`.github/workflows/ios-testflight.yml`), so nobody needs Xcode to use it. Once it's on TestFlight, install it and pair.

To build it yourself instead, you need a Mac with Xcode 26 and [XcodeGen](https://github.com/yonaskolb/XcodeGen):

```sh
cd mobile/ios
brew install xcodegen
xcodegen generate
open FeynestMobile.xcodeproj
```

Pick your team under Signing & Capabilities and run it on your iPhone (Face ID and the Secure Enclave need a real device; the simulator uses keychain keys instead).

## Pair

No account. On the Mac: Feynest Settings > Phone, turn on Phone access, then Pair a phone. It shows a QR code and a code like `ABCD-2345`, good once for five minutes. Scan the QR code with the iPhone camera (it opens Feynest) or with Scan in the app, check the code matches, and tap Pair.

The QR code is a `feynest://pair` link with the Mac's id, the pairing code, the Mac's room on the relay, a one-time invite into that room (10 minutes), and the relay's address. The code then proves both sides: the phone sends an HMAC of its keys with the code, and the Mac answers with an HMAC of its own key.

## The relay

The Feynest relay (`relay/`, on Cloudflare Workers and Durable Objects). Each Mac has a room, named by the hash of its relay key; the phone joins with the invite from the QR code and signs in with its own key after that. The relay keeps a short queue for whoever is away and wakes the phone with an Apple push whose words are fixed ("A manager needs your yes"), so no message text reaches Apple. The Mac's relay is in `electron/mobile-bridge/relay-config.ts`; `FEYNEST_RELAY_URL` points it elsewhere. The phone learns the relay from the QR code.
