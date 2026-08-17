import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const ReentrantScene = React.lazy(() => import("../components/reentrant-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <ReentrantScene />
    </Suspense>
  );
}
