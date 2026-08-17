import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const VoxelScene = React.lazy(() => import("../components/voxel-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <VoxelScene />
    </Suspense>
  );
}
