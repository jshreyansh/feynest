# Feynest relay

The small cloud service that lets Feynest's phone, watch and TV apps reach
Feynest on your Mac from anywhere, without opening ports or setting up a VPN.

- One Cloudflare Worker, with one Durable Object (a "room") per Mac.
- The Mac and its paired devices hold a WebSocket to their room. The relay
  passes messages between them, keeps a short queue for whoever is away, and
  sends an Apple push when the Mac needs your answer.
- Everything it carries is sealed end to end between the Mac and each device.
  The relay can't read, forge or approve anything.
- Rooms use Cloudflare's WebSocket hibernation, so an idle room costs nothing.

The protocol lives in [`shared/relay-protocol.ts`](../shared/relay-protocol.ts).

## How a device gets in

1. The Mac has its own P-256 key for the relay. Its room id is the SHA-256 of
   that key, so only that Mac can open its room.
2. To pair, the Mac registers the hash of a one-time token with its room and
   shows the token in the pairing QR code.
3. The phone makes its own key and connects with a signed hello plus the
   token. The room adds it and the token stops working.
4. The Mac and phone then confirm the 8-character pairing code over the
   sealed channel, as before. If that fails, the Mac removes the device.

After that, a device connects with just its signed hello.

## Run it yourself

```sh
cd relay
npm install
npx wrangler dev                       # local, at http://127.0.0.1:8787
node scripts/smoke.mjs http://127.0.0.1:8787
npx wrangler deploy                    # to your Cloudflare account
```

Point a Mac at your relay with `FEYNEST_RELAY_URL=https://your-relay.example`.

Apple push needs three Worker secrets from an Apple developer account
(`wrangler secret put`): `APNS_KEY_P8` (the .p8 file's text), `APNS_KEY_ID`
and `APNS_TEAM_ID`. `APNS_TOPIC` is the app's bundle id, in `wrangler.toml`.
Without them the relay works and sends no pushes.

## Deploys

`.github/workflows/relay.yml` checks every change (typecheck, bundle, room
tests, a local end-to-end run) and deploys on pushes to `main`, using the
repo's `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. The token
needs the "Edit Cloudflare Workers" template's permissions.
