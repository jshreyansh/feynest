import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PairInvite } from "../../../../shared/mobile-protocol";
import { macLink, useLink } from "../link/app";
import { readPairLink } from "../link/pairLink";
import { OnboardingFlow, type PairingStatus } from "../ui/onboarding/OnboardingFlow";

/**
 * First-launch onboarding & Mac pairing route:
 * - Unpaired users experience the six-stop Liquid Glass onboarding story ending in
 *   the calm Connect screen (Scan QR Code, Try Sample Workdesk, Paste pairing link).
 * - Already-paired users opening "Pair another Mac" land directly on Connect.
 * - Settings → Live Tour (`?tour=1`) starts at the first stop. With a Mac paired it
 *   leaves out Connect and ends on Done, back in the workdesk.
 * - Opening via a `feynest://pair?...` deep link pairs automatically.
 */
export default function PairScreen() {
  const params = useLocalSearchParams<Record<string, string>>();
  const isTour = params.tour === "1" || params.tour === "true";
  const demoMode = useLink((s) => !!s.demoMode);
  const existingCount = useLink((s) => (s.demoMode ? 0 : s.devices.length));
  const [status, setStatus] = useState<PairingStatus>({ kind: "idle" });
  const busy = useRef(false);

  /** Settings is under the tour: close both, back to the chat they were opened from. */
  const closeTour = useCallback(() => {
    if (router.canDismiss()) router.dismissAll();
    else router.replace("/");
  }, []);

  const openSampleWorkdesk = useCallback(() => {
    void Haptics.selectionAsync();
    // The tour can be opened from the Sample Workdesk itself.
    if (isTour && demoMode) return closeTour();
    macLink().enterDemoMode();
    router.replace("/");
  }, [isTour, demoMode, closeTour]);

  const start = useCallback(async (invite: PairInvite) => {
    if (busy.current) return;
    busy.current = true;
    void Haptics.selectionAsync();
    setStatus({ kind: "pairing", name: invite.macName });
    try {
      await macLink().pair(invite);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (isTour && router.canDismiss()) router.dismissAll();
      router.replace("/");
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setStatus({ kind: "failed", why: e instanceof Error ? e.message : "Pairing didn’t work." });
    } finally {
      busy.current = false;
    }
  }, [isTour]);

  // Opened from a feynest://pair deep link (e.g., iPhone camera or AirDrop).
  useEffect(() => {
    if (!params.m || !params.r) return;
    const query = Object.entries(params)
      .filter(([, v]) => typeof v === "string")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const invite = readPairLink(`feynest://pair?${query}`);
    if (invite) void start(invite);
    else setStatus({ kind: "failed", why: "That link isn’t a Feynest pairing link. Make a new code on your Mac." });
  }, [params.m, params.r, params, start]);

  return (
    <OnboardingFlow
      existingCount={existingCount}
      tour={isTour}
      canGoBack={router.canGoBack()}
      status={status}
      onClearError={() => setStatus({ kind: "idle" })}
      onPairInvite={(invite) => void start(invite)}
      onInvalidLink={(why) => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        setStatus({ kind: "failed", why });
      }}
      onTrySample={openSampleWorkdesk}
      onClose={isTour ? closeTour : () => router.back()}
    />
  );
}
