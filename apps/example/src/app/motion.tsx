import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const MotionScene = React.lazy(() => import("../components/motion-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <MotionScene />
    </Suspense>
  );
}
