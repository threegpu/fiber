import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const GlobeDisplacementScene = React.lazy(
  () => import("../components/globe-displacement-scene"),
);

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <GlobeDisplacementScene />
    </Suspense>
  );
}
