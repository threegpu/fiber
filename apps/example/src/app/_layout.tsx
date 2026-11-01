import { Stack } from "expo-router";
import { silenceDeprecatedThreeWarnings } from "@threegpu/fiber";

// three r183 warns once per THREE.Clock, which R3F builds per Canvas. Filter
// that one benign line before the first root mounts.
silenceDeprecatedThreeWarnings();

export { ErrorBoundary } from "expo-router";

// iOS-only stack chrome; a no-op elsewhere. Untyped on purpose: the option type
// lives in @react-navigation/native-stack, which is a transitive dependency of
// expo-router. An example app should not import from a package it does not
// declare — that is the kind of thing people copy.
const DEFAULT_STACK_HEADER =
  process.env.EXPO_OS !== "ios"
    ? {}
    : {
        headerTransparent: true,
        headerShadowVisible: true,
        headerLargeTitleShadowVisible: false,
      };

export default function Layout() {
  return (
    <Stack screenOptions={DEFAULT_STACK_HEADER}>
      <Stack.Screen name="(site)" options={{ headerShown: false }} />
      <Stack.Screen name="lab" options={{ title: "@threegpu/fiber lab" }} />
    </Stack>
  );
}
