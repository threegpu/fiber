import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const BarChartScene = React.lazy(() => import("../components/d3-bar-chart-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <BarChartScene />
    </Suspense>
  );
}

