import * as Notifications from "expo-notifications";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { macLink, pushSandbox } from "../link/app";
import { useTheme } from "../ui/theme";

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
    return () => {
      unsub();
      sub.remove();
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
            <Stack.Screen name="index" />
            <Stack.Screen name="pair" options={{ presentation: "modal" }} />
            <Stack.Screen name="settings" options={{ presentation: "modal" }} />
            <Stack.Screen name="chat/[id]" />
          </Stack>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
