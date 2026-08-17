import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const WorldScene = React.lazy(() => import("../components/world-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <WorldScene />
    </Suspense>
  );
}
