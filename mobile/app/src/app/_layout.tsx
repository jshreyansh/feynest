import * as Linking from "expo-linking";
import * as Notifications from "expo-notifications";
import { router, Stack, type Href } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { macLink, pushSandbox } from "../link/app";
import { buildDevPreviewState } from "../link/devPreview";
import { UpdateToast } from "../ui/UpdateToast";
import { DevicesSheet } from "../ui/workdesk/DevicesSheet";
import { GlassesHost } from "../ui/voice/GlassesHost";
import { useTheme } from "../ui/theme";
import { startUpdatesAutoCheck } from "../updates";
import { startWatchBridge } from "../watch";

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
});

/** Apple's push address for this phone, handed to the relay so the Mac can wake it. */
async function registerPush(): Promise<void> {
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") return;
    const token = await Notifications.getDevicePushTokenAsync();
    if (typeof token.data === "string") macLink().setPushToken(token.data, await pushSandbox());
  } catch {
    // No push on a simulator; the phone still works when it's open.
  }
}

export default function Root() {
  const { c, dark } = useTheme();
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void startWatchBridge(console.warn).then((cleanup) => {
      if (disposed) cleanup();
      else stop = cleanup;
    }).catch(console.warn);
    return () => { disposed = true; stop?.(); };
  }, []);
  useEffect(() => {
    const stopUpdates = startUpdatesAutoCheck();
    const link = macLink();
    link.connect();
    let registered = !!link.getState().paired;
    if (registered) void registerPush();
    const unsub = link.subscribe(() => {
      // Ask for push the first time the phone pairs.
      if (link.getState().paired && !registered) {
        registered = true;
        void registerPush();
      }
    });
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") link.refresh();
    });

    // Multi-device push tap routing: switch to the Mac matching `roomId` and jump straight to `terminalId`.
    const routeNotification = (response: Notifications.NotificationResponse | null) => {
      const data = response?.notification.request.content.data as Record<string, unknown> | undefined;
      const feynest = (data?.feynest ?? data) as { roomId?: unknown; terminalId?: unknown } | undefined;
      if (!feynest || typeof feynest !== "object") return;
      const roomId = typeof feynest.roomId === "string" ? feynest.roomId : null;
      const terminalId = typeof feynest.terminalId === "string" ? feynest.terminalId : null;
      if (roomId) {
        const dev = link.deviceForRoom(roomId);
        if (dev && dev.macId !== link.getState().activeDeviceId) {
          link.switchDevice(dev.macId);
        }
      }
      if (terminalId) {
        router.replace({ pathname: "/chat/[id]", params: { id: terminalId } });
      }
    };
    const notifSub = Notifications.addNotificationResponseReceivedListener(routeNotification);
    void Notifications.getLastNotificationResponseAsync().then(routeNotification).catch(() => {});
    const handleDevUrl = (url: string | null) => {
      if (!__DEV__ || !url) return;
      try {
        const parsed = new URL(url);
        const host = parsed.hostname || parsed.pathname.replace(/^\/+/, "");
        const screen = host === "dev-preview" ? parsed.searchParams.get("screen") : parsed.searchParams.get("devPreview");
        if (host !== "dev-preview" && !screen) return;
        link.loadDevState(buildDevPreviewState({ skeleton: screen === "skeleton" }));
        setTimeout(() => {
          if (screen === "chat") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy" } });
          else if (screen === "drawer") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", openDrawer: "1" } });
          else if (screen === "tasks") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", openHub: "tasks" } });
          else if (screen === "task-deck") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", openHub: "tasks", openTaskId: "t125" } });
          else if (screen === "artifacts") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", openHub: "artifacts" } });
          else if (screen === "skeleton") router.replace({ pathname: "/chat/[id]", params: { id: "dev-loading" } });
          else if (screen === "voice") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", voice: "1" } });
          else if (screen === "busy") router.replace({ pathname: "/chat/[id]", params: { id: "dev-live" } });
          else if (screen === "activity") router.replace({ pathname: "/chat/[id]", params: { id: "dev-heavy", openTray: "activity" } });
          else if (screen === "question") router.replace({ pathname: "/chat/[id]", params: { id: "dev-question", openTray: "ask" } });
          else if (screen === "review") router.replace({ pathname: "/chat/[id]", params: { id: "dev-review", openTray: "ask" } });
          else if (screen === "question-closed") router.replace({ pathname: "/chat/[id]", params: { id: "dev-question", openTray: "closed" } });
          else if (screen === "settings") router.push("/settings");
          else if (screen === "usage") router.push("/usage" as Href);
          else router.replace("/");
        }, 60);
      } catch {
        // ignore non-preview URLs
      }
    };
    const urlSub = __DEV__ ? Linking.addEventListener("url", (e) => handleDevUrl(e.url)) : null;
    if (__DEV__) void Linking.getInitialURL().then(handleDevUrl);
    return () => {
      stopUpdates();
      unsub();
      sub.remove();
      notifSub.remove();
      urlSub?.remove();
    };
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.bg }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <StatusBar style={dark ? "light" : "dark"} />
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: c.bg },
            }}
          >
            <Stack.Screen name="index" options={{ gestureEnabled: false }} />
            <Stack.Screen name="pair" options={{ presentation: "modal" }} />
            <Stack.Screen name="settings" options={{ presentation: "modal" }} />
            <Stack.Screen name="wallpaper" />
            <Stack.Screen name="usage" options={{ presentation: "modal" }} />
            <Stack.Screen name="concierge" options={{ presentation: "modal" }} />
            <Stack.Screen name="chat/[id]" options={{ gestureEnabled: false }} />
            <Stack.Screen name="past" />
          </Stack>
          <UpdateToast />
          <DevicesSheet />
          <GlassesHost />
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
