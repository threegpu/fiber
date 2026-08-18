import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const SkyScene = React.lazy(() => import("../components/sky-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <SkyScene />
    </Suspense>
  );
}
