import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const DreiScene = React.lazy(() => import("../components/drei-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <DreiScene />
    </Suspense>
  );
}
