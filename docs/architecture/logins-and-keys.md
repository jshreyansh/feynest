# Saved logins (Settings, under Browser): letting agents sign in without seeing the password

Status: **Direction agreed with the owner, 22-23 Dec 2026. Step 0 (Security & Sync Hardening) shipped in `v0.61.1`; Step 1 (Logins Store, Settings UI, offer-to-save/autofill, opt-in Chrome import, and agent blind `sign_in`) implemented and security-audited (ready to hand-test).**
Builds on [browser-agents.md](./browser-agents.md) and
[platform-boundary.md](./platform-boundary.md). It would reverse one line of
[browser-profile-adoption.md](./browser-profile-adoption.md) ("Saved passwords
and autofill: not built"). That was decided for a person browsing. Agents that
meet a login page in the middle of a task are a new reason.

## The idea in one line

**This extends Sync from Chrome; it doesn't replace it.** The synced session is
always tried first. Saved logins, cards and details fill in where a session
isn't enough, for the person as well as for agents.

An agent asks Feynest to sign in. Feynest's main process types the password into
the right site. The agent hears "signed in" or "failed", never the password.

## What others do (checked 22 Dec 2026)

| Product | Website logins for agents | API keys | Agent can see the value? |
|---|---|---|---|
| **Sikemux** | Yes, a Vault, in Nightly builds only. `vault_list`, `vault_request`, `vault_fill`; 2FA codes made on the Mac; `op://` links to 1Password | macOS Keychain for connectors; `op://` references | Not for Vault fills. Shell and `.env` values: yes |
| **T3 Code** | No password store. Copies cookies from another browser | 1Password references (settings page in preview); `request_secret` card in the chat | Not when a T3 tool uses it. For shell use, it's a private file agents can read for about 24 hours |
| **Conductor** | Nothing in the docs we read | Environment variables per repo, "saved securely on your Mac" (method not stated) | Yes, they're in the environment |
| **Herdr** | Nothing in its docs | `--env KEY=VALUE` when opening a pane | Yes |
| **Codex app** | The browser has a password manager for the person. Users report the agent can't use it ([#32081](https://github.com/openai/codex/issues/32081), open) | Not checked | n/a |
| **Claude desktop / Chrome** | A secure sign-in form, and 1Password for Claude (beta, Mac). Not available in Claude Code | Not checked | No |
| **1Password for Agents** | Approve each session; 1Password fills the page; no passkeys yet | Environments | No |

What to take from this:

1. **The pattern is settled**: the agent holds a name for the login, the app does
   the typing, and the person approves.
2. **Of the four closest tools, only Sikemux has it**, and not yet in its stable
   build. T3's card is the best way to ask for a missing secret.
3. **We can't plug into 1Password's own fill.** It accepts only partner apps on
   its allowlist. Its public SDK (MIT, still version 0) works for us, but one
   approval opens the person's *whole* 1Password account to Feynest until 10
   minutes of inactivity. So 1Password is a good second source, not the base.
4. **API keys are the weak spot everywhere.** A key given to a shell can be read
   by the agent using that shell. We should say so in the UI.

## What Feynest has today

- Signed-in sessions, through Sync from Chrome (`electron/browser-profile-sync.ts`):
  one Feynest profile per Chrome profile, synced from the button, at start, on
  wake, every 6 hours, and when Chrome gets a new login.
- It copies **cookies** (and Local Storage once, at import). It has never copied
  saved passwords, cards or addresses: the import reports them as not read.
- Agents are refused password fields everywhere (`electron/browser-service.ts`),
  and password values are hidden from page outlines. The fill goes exactly here.
- The ask card, site rules, the per-tile record, and proof of which terminal is
  calling. All reused.
- One encrypted store for model API keys (`electron/harness-profiles.ts`).

## Fix first: today's gaps

These exist now, vault or not. Adding passwords would raise the stakes.

1. **Any program on the Mac can run as Feynest.** The installed app's Electron
   switches `RunAsNode`, `NodeOptions` and `NodeCliInspect` are on. Another
   program, including a Full access agent, could start Feynest's signed binary
   with its own code and probably read what Feynest keeps in the Keychain with
   no prompt. (Read from the installed app; the attack itself wasn't tried.)
   On macOS, agents already use the native universal C connector
   (`feynest-bridge/native/feynest-mcp.c`), so `RunAsNode` can be turned off
   once packaging enforces `feynest-mcp` and the Node fallback no longer invokes
   the packaged Electron binary.
2. **Browser cookies aren't encrypted on disk.** The `CookieEncryption` switch is
   off. Those cookies are signed-in accounts. Turning it on is one-way, so test
   it on a copy of a real profile.
3. **`secure:decrypt` decrypts anything it's handed** and doesn't check who's
   calling (`electron/main.ts:6916`). Replace it with narrow calls. A vault
   value must never be readable through it.
4. The app also allows injected libraries (`disable-library-validation`,
   `allow-dyld-environment-variables`). Check whether both are still needed.

5. **Agents can read and type card numbers.** The page outline hides password
   fields only, so a card number the person typed into a normal field shows in
   `browser_snapshot` (`value()` in `shared/browser-page-script.ts`). The ask
   card already hides them. Hide card fields the same way everywhere.

## Keeping Sync from Chrome working

Sync is in daily use, so these are requirements, not hopes:

- **Nothing about it is removed**: the button, the automatic syncs, the watch for
  new Chrome logins, opening Google sign-in in the right Chrome profile, and
  one Feynest profile per Chrome profile all stay.
- **Order when a site wants a sign-in**: (1) use the session that's there; (2)
  sync that profile from Chrome once and look again; (3) use a saved login; (4)
  ask the person. Google and Microsoft stop at 2, then go to Chrome as today.
- **A sync must not undo a sign-in made in Feynest.** Today a sync writes each of
  Chrome's cookies over the same cookie in Feynest. If Chrome holds an older
  session, or another account, for that site, it replaces the one made here.
  That can already happen after a manual sign-in, and saved logins would make it
  common. So remember, per profile and site, "signed in here", and have
  automatic syncs skip that site until the person signs out or picks "Use
  Chrome's login".
- **Saved logins belong to a profile**, as sessions do, so a work login is never
  offered in a personal profile unless the person shares it.
- **Encrypting cookies (step 0)** is the one change that could sign the person
  out. Copy each profile first, prove it on a copied real profile, and keep a
  way back.

## Beyond logins: cards and personal details

| Kind | Holds | Person | Agent |
|---|---|---|---|
| Login | Site, username, password, later a 2FA code | Offered on matching sites | `sign_in`; asks, can be remembered |
| Card | Number, expiry, name, billing address. **Never the security code** | Pick a card, Touch ID | Asks every time with Touch ID; never remembered |
| Details | Name, email, phone, address, company | Offered in forms | Asks, can be remembered per site |
| Key | API keys and tokens | Settings | See "Keys for terminals" |

**Saving one.** After the person signs in to a site by hand, Feynest offers to
save it, as Chrome does. Settings has the full list, with add, edit and delete.

**Bringing them from Chrome.** Saved passwords: the person picks which sites. It
uses the Chrome key the cookie sync already asks macOS for, reads a copy, and
never runs by itself. Test it on a real profile first. Cards: typed in once, not
imported.

**How a card is filled.**

- The agent sees "Visa ending 4242" and nothing more.
- The ask names the site and the card. An amount read from the page is labelled
  as the page's own claim, because a page can lie about it.
- The person types the security code each time. Sikemux doesn't keep it either.
- Card fields often sit in a payment company's frame (Stripe and others). The
  approval is for the shop's address, and the card names the frame's address too.
- Filling the card and pressing Pay are two approvals unless they happen together
  on one unchanged page. Paying already asks at every level (29 Nov).
- Suggest a virtual card with a spending limit for agents.

**What others do with cards.** Sikemux stores them behind Touch ID (Nightly).
1Password for Claude covers logins and one-time codes only, not cards. We found
nothing on cards in T3 Code, Conductor or Herdr's docs.

**Not included:** passports, tax numbers and other identity documents.

## Design

### Signing in

1. The agent meets a login page and calls `sign_in` for that browser.
2. If a saved login matches the site, Feynest asks: "Codex wants to sign in to
   vercel.com as you@work.com", with Allow once, For this task, Always on this
   site, Don't allow.
3. If none matches, a card in the chat and on the tile offers: type it once,
   type and save it, pick from 1Password (later), or "I'll sign in myself".
4. Main fills the page, adds the 2FA code if it has one, and submits.
5. The agent gets `signed_in`, `needs_you` (captcha, push prompt, passkey),
   `failed` or `declined`. The record says who signed in where, as whom.

Tools: `list_logins` (site, username, label; only for the current site) and
`sign_in`. There is no tool that returns a value.

### Rules main enforces

- **The site must match.** Exact host by default, HTTPS only (localhost
  excepted), checked for the page and for the frame holding the field, again
  right before typing. This is the defence against a fake login page.
- **Agents are locked out of the tile while a password is on the page**: no read,
  screenshot or script until the page has moved on. If it fails, clear the
  field first.
- **No planted scripts.** If an agent ran a script on that page, reload it before
  filling; a script could be waiting to copy the field.
- **Values never reach** the renderer after saving, a transcript, a log, the
  record, memory, or an error message.
- **Creating accounts and changing passwords** keep asking every time.

### Who may use what

Each login has: its sites, which workdesks may use it, and how it asks. This is
the "identity and access" part, kept small on purpose:

| | Default |
|---|---|
| Ordinary site | Ask; the person can allow for the task or always |
| Bank or payment site (`isMoneySite`) | Ask every time, with Touch ID |
| Using a card, on any site | Ask every time, with Touch ID |
| Showing or copying a saved password or card | The person only, with Touch ID |

Suggest a separate account for agents where a site allows it. It limits damage
more than any vault does, and can be revoked alone.

### Where values live

One file in Feynest's folder, owner-only, encrypted with a key held in the
Keychain, behind a small `CredentialSource` interface in main. Sources: Feynest's
own store first, then 1Password. If secure storage is unavailable, refuse to save.

### Keys for terminals

Named keys per folder, given to a command with
`feynest run --with STRIPE_KEY -- <command>`, so they aren't in every terminal's
environment. Output is masked. **The agent running the command can still get the
key**, and the UI says so. Really hiding it needs a local proxy that adds the key
to outgoing requests (as Infisical's Agent Vault does); that's a later study.

## What this won't do

- **Google and Microsoft sign-in pages.** They open outside Feynest because Google
  refuses embedded browsers. Sync from Chrome stays the answer.
- **Passkeys**, at first. Existing iCloud or 1Password passkeys need a newer
  Electron than our 41.2.1 (the change is labelled for 45) and Apple's approval
  of a browser entitlement. An agent must never complete one.
- **Control what happens after sign-in.** The agent then has the account. The
  browser permission levels cover that part.
- **Stop a hostile program running as you.** It keeps passwords out of models,
  transcripts and fake pages. It isn't a wall against malware.

## Build order

| Step | What ships | Done when |
|---|---|---|
| 0. Harden | The five gaps above, and syncs that don't undo a sign-in made here | Fuses read back off in a signed build; tool server still works; every synced profile is still signed in after the update; a sync leaves a Feynest sign-in alone |
| 1. Logins | Store, Settings page, offer to save, filling for the person, `sign_in` for agents, chosen Chrome passwords, record | An agent signs in to a test site; the password is found nowhere in transcripts, logs, record or tool output; a look-alike site, a wrong frame and a planted script all get nothing |
| 2. Cards and details | Both kinds, for the person and agents | Same leak test, on a test shop with a payment frame; no security code on disk |
| 3. Reach | 2FA codes, 1Password, approve from the phone | Same leak test for each |
| 4. Keys | `feynest run --with`, move model keys into the same store | A key is absent from an ordinary terminal's environment |
| 5. Later | Passkeys, key proxy | Decided on evidence |

Apple's passkey entitlement can be requested during step 1, since the wait is
theirs.

## Decided by the owner, 22-23 Dec 2026

1. Feynest's own encrypted store comes first; 1Password is added after it.
2. On ordinary sites, signing in asks, and the answer can last: once, for this
   task, or always on this site. Banks and payment sites ask every time, with
   Touch ID. Password changes still always ask (decided 29 Nov).
3. Hardening (step 0) ships as its own release, before any password is stored.
4. Sync from Chrome stays and is extended, never replaced. The store also covers
   cards and logins for other websites, for the owner's own browsing too.
5. Card and personal-detail defaults confirmed (23 Dec 2026): Touch ID on every
   card use (never remembered), CVV/security code never stored, and opt-in
   per-site Chrome password import. Keep the initial implementation simple so it
   is easy to understand, adopt, and adjust in practice.

## Sources

- Sikemux: [Vault](https://docs.sikemux.com/browser/vault-and-automation),
  [1Password](https://docs.sikemux.com/agents/secrets),
  [repo](https://github.com/nodelike/sikemux) (MIT). Its README says fills need
  approval; its docs say only payment cards do.
- T3 Code at `14831ac2`: `docs/user/secrets.md`, `docs/user/browser-import.md`,
  [passkeys PR](https://github.com/pingdotgg/t3code/pull/16952)
- Conductor: [environment variables](https://www.conductor.build/docs/reference/environment-variables)
- Herdr: [full docs](https://herdr.dev/llms-full.txt)
- Codex: [#32081](https://github.com/openai/codex/issues/32081),
  [#38004](https://github.com/openai/codex/issues/38004)
- Claude: [using Claude in Chrome safely](https://support.claude.com/en/articles/12902428-using-claude-in-chrome-safely),
  [1Password for Claude](https://support.claude.com/en/articles/15936181)
- 1Password: [security model](https://support.1password.com/1password-claude-security/),
  [SDK sign-in](https://www.1password.dev/sdks/desktop-app-integrations.md),
  [SDK access scope](https://www.1password.dev/sdks/concepts.md)
- Electron: [fuses](https://www.electronjs.org/docs/latest/tutorial/fuses),
  [system passkeys PR](https://github.com/electron/electron/pull/51563)
- Infisical: [Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/how-it-works)
