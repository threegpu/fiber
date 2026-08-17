import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const HeightfieldScene = React.lazy(() => import("../components/heightfield-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <HeightfieldScene />
    </Suspense>
  );
}
