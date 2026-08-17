import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const TextScene = React.lazy(() => import("../components/text-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <TextScene />
    </Suspense>
  );
}
