import { lazy, Suspense, type ComponentProps, type ComponentType } from "react";
import { ActivityIndicator } from "react-native";
import { Stack } from "expo-router";
import { ClientOnly } from "./client-only";

type SceneRouteOptions = { screenOptions?: ComponentProps<typeof Stack.Screen>["options"] };

/** Create each lazy scene once, outside render, and defer it until the web client mounts. */
export function sceneRoute(load: () => Promise<{ default: ComponentType }>, options: SceneRouteOptions = {}) {
  const Scene = lazy(load);
  const fallback = <ActivityIndicator animating />;
  return function SceneRoute() {
    return (
      <>
        {options.screenOptions && <Stack.Screen options={options.screenOptions} />}
        <ClientOnly fallback={fallback}>
          <Suspense fallback={fallback}>
            <Scene />
          </Suspense>
        </ClientOnly>
      </>
    );
  };
}
