# Feynest for iPhone (Expo)

The phone app for Feynest: your managers, their chats, and their questions
and permissions, over the Cloudflare relay to your Mac. It replaces the Swift
app in `mobile/ios` under the same bundle id (`com.feynest.mobile`), so it
keeps that app's keys and pairing.

- `src/link`: the link to the Mac. Pairing, the relay, sealed messages, Face ID
  approvals. Plain TypeScript, tested against the real Mac bridge in
  `tests/mobile-app-link.test.ts`.
- `src/chat/phoneThread.ts`: how a chat reads on the phone. The reply up front,
  what the agent did folded into one line, and a live line while it works.
- `src/ui`, `src/app`: the screens (Expo Router), drawn with assistant-ui.
- `modules/feynest-keys`: the Secure Enclave keys, in Swift.

## Run it

```sh
cd mobile/app
npm install
npx tsc --noEmit
npx expo run:ios            # a dev build on a plugged-in iPhone
```

`ios/` is generated (`npx expo prebuild`); don't edit it by hand.

## Builds and updates

First time only, on your Expo account:

```sh
npx eas-cli login
npx eas-cli init            # makes the Feynest project, adds its id to app.json
npx eas-cli update:configure
```

Then:

```sh
npx eas-cli build -p ios --profile production --auto-submit   # TestFlight
npx eas-cli update --channel production -m "What changed"     # over the air
```

An update reaches builds whose native code matches (the runtime version is a
fingerprint of it). A new native module or permission needs a new build.
