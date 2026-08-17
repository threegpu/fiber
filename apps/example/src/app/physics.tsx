import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const PhysicsScene = React.lazy(() => import("../components/physics-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <PhysicsScene />
    </Suspense>
  );
}
