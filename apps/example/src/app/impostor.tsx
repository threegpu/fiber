import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const ImpostorScene = React.lazy(() => import("../components/impostor-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <ImpostorScene />
    </Suspense>
  );
}
