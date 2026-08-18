import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const ModelScene = React.lazy(() => import("../components/model-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <ModelScene />
    </Suspense>
  );
}
