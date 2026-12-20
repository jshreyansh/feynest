/** Feynest on the phone, in Settings. */
export const phoneWords = {
  title: "Feynest on your phone",
  subtitle: "Talk to your workdesk managers from the Feynest iPhone app, with or without your glasses. Chats are encrypted between this Mac and your phone.",
  enable: "Phone access",
  enableDesc: "Lets the phones you pair here read and write your managers' chats and answer their questions. Off until you turn it on.",
  relay: {
    off: "Off",
    not_configured: "This build of Feynest has no phone relay set up yet",
    connecting: "Connecting",
    live: "Ready for your phone",
    error: "Couldn't reach the relay. It tries again when you turn Phone access off and on, or reopen Feynest.",
  } as Record<"off" | "not_configured" | "connecting" | "live" | "error", string>,
  pair: "Pair a phone",
  pairDesc: "Scan this with your iPhone camera, or with Scan in the Feynest app. No account needed.",
  qrAlt: "QR code to pair your iPhone",
  codeLabel: "The phone checks this code with your Mac:",
  pairExpires: (minutes: number) => `The code works for ${minutes} more minute${minutes === 1 ? "" : "s"}, once.`,
  cancel: "Cancel",
  devices: "Paired phones",
  noDevices: "No phones paired yet.",
  pairedOn: (date: string) => `Paired ${date}`,
  onlineNow: "connected now",
  lastSeen: (date: string) => `last seen ${date}`,
  remove: "Remove",
  removeConfirm: (name: string) => `Remove ${name}? It won't reach this Mac until you pair it again.`,
  rules: "From the phone, a permission is allowed once, never always. Deletes, pushes to main, deploys, payments, messages to other people and secrets need Face ID. Permission modes change only here.",
};

export type PhoneWords = typeof phoneWords;
