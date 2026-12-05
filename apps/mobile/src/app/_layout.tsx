import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SessionProvider, useSession } from "@/lib/session";
import { color } from "@/lib/ui";

function Screens() {
  const { ready, signedIn, lang } = useSession();
  const dir = lang === "ar" ? "rtl" : "ltr";
  // Every screen is laid out in the chosen language's direction, with no restart of the app.
  const ground = { flex: 1, backgroundColor: color.ground, ...(Platform.OS === "web" ? {} : ({ direction: dir } as const)) };
  useEffect(() => {
    if (Platform.OS === "web") Object.assign(document.documentElement, { lang, dir });
  }, [lang, dir]);
  return (
    <View style={ground}>
      <StatusBar style="dark" />
      {ready ? (
        <Stack screenOptions={{ headerShown: false, title: "Saqrih One", contentStyle: ground }}>
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="document/[id]" />
            <Stack.Screen name="request/[id]" />
            <Stack.Screen name="request/new" />
            <Stack.Screen name="leave" />
            <Stack.Screen name="payslips" />
            <Stack.Screen name="notifications" />
          </Stack.Protected>
          <Stack.Protected guard={!signedIn}>
            <Stack.Screen name="sign-in" />
          </Stack.Protected>
          <Stack.Screen name="tools/index" />
          <Stack.Screen name="tools/[id]" />
          <Stack.Screen name="signed-in" />
        </Stack>
      ) : null}
    </View>
  );
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <Screens />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
