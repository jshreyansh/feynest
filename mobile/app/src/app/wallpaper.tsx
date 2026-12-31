import { router } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WallpaperSettings } from "../ui/WallpaperSettings";
import { useTheme } from "../ui/theme";
export default function WallpaperScreen() {
  const {
    c
  } = useTheme();
  const insets = useSafeAreaInsets();
  return <View style={{
    flex: 1,
    paddingTop: insets.top + 8,
    backgroundColor: c.bg
  }}>

    <View style={{
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 16,
      paddingBottom: 16
    }}>

      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        accessibilityLabel="Back to settings"
        style={{
          width: 44,
          height: 44,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 22,
          backgroundColor: c.accentSoft
        }}>
        <ChevronLeft size={21} color={c.text} />
      </Pressable>

      <Text style={{
        flex: 1,
        textAlign: "center",
        color: c.text,
        fontSize: 17,
        fontWeight: "600"
      }}>Chat wallpaper</Text>
      <View style={{
        width: 44
      }} />
    </View>

    <ScrollView contentContainerStyle={{
      paddingHorizontal: 16,
      paddingBottom: insets.bottom + 24
    }}>
      <WallpaperSettings />
    </ScrollView>
  </View>;
}
