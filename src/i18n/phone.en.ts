/** Feynest on the phone, in Settings. */
export const phoneWords = {
  title: "Feynest on your phone",
  subtitle: "Talk to your workdesk managers from the Feynest iPhone app, with or without your glasses. Chats are encrypted between this Mac and your phone.",
  enable: "Phone access",
  enableDesc: "Lets the phones you pair here read and write your managers' chats and answer their questions. Off until you turn it on.",
  relay: {
    off: "Off",
    signed_out: "Sign in to Feynest to connect your phone",
    connecting: "Connecting",
    live: "Ready for your phone",
    error: "Couldn't reach the relay. It tries again when you sign in or reopen Feynest.",
  } as Record<"off" | "signed_out" | "connecting" | "live" | "error", string>,
  pair: "Pair a phone",
  pairDesc: "Open Feynest on your iPhone, sign in with the same account, and type this code.",
  pairExpires: (minutes: number) => `The code works for ${minutes} more minute${minutes === 1 ? "" : "s"}, once.`,
  cancel: "Cancel",
  devices: "Paired phones",
  noDevices: "No phones paired yet.",
  pairedOn: (date: string) => `Paired ${date}`,
  lastSeen: (date: string) => `last seen ${date}`,
  remove: "Remove",
  removeConfirm: (name: string) => `Remove ${name}? It won't reach this Mac until you pair it again.`,
  rules: "From the phone, a permission is allowed once, never always. Deletes, pushes to main, deploys, payments, messages to other people and secrets need Face ID. Permission modes change only here.",
};

export type PhoneWords = typeof phoneWords;
