import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import type { ComponentProps } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "@/lib/session";
import { Button, Card, ErrorText, P, Screen, color } from "@/lib/ui";

const TABS: [string, "m_home" | "documents" | "m_requests" | "m_services" | "m_profile", ComponentProps<typeof Ionicons>["name"]][] = [
  ["index", "m_home", "home-outline"],
  ["documents", "documents", "document-text-outline"],
  ["requests", "m_requests", "chatbubbles-outline"],
  ["services", "m_services", "grid-outline"],
  ["profile", "m_profile", "person-outline"],
];

export default function TabLayout() {
  const { t, workspace, name, problem, retry, signOut } = useSession();
  const { bottom } = useSafeAreaInsets();
  // Signed in, but not (or not yet) as an employee.
  if (!workspace) {
    return (
      <Screen title="Saqrih One">
        {problem || name ? (
          <Card>
            {problem ? <ErrorText error={problem} /> : <P>{t("m_employeesOnly")}</P>}
            {problem ? <Button label={t("m_retry")} onPress={retry} /> : null}
            <Button secondary label={t("signOut")} onPress={signOut} />
          </Card>
        ) : (
          <P>{t("m_loading")}</P>
        )}
      </Screen>
    );
  }
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: color.forest,
        tabBarInactiveTintColor: color.sageStrong,
        tabBarStyle: { backgroundColor: color.surface, borderTopColor: color.border, height: 64 + bottom },
        tabBarLabelStyle: { fontSize: 12, lineHeight: 18 },
        sceneStyle: { backgroundColor: color.ground },
      }}
    >
      {TABS.map(([screen, key, icon]) => (
        <Tabs.Screen key={screen} name={screen} options={{ title: t(key), tabBarIcon: ({ focused }) => <Ionicons name={icon} size={24} color={focused ? color.forest : color.sageStrong} /> }} />
      ))}
    </Tabs>
  );
}
