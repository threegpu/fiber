import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const EnvScene = React.lazy(() => import("../components/env-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <EnvScene />
    </Suspense>
  );
}
