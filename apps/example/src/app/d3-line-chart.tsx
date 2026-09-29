import React, { Suspense } from "react";
import { ActivityIndicator } from "react-native";

const LineChartScene = React.lazy(() => import("../components/d3-line-chart-scene"));

export default function Page() {
  return (
    <Suspense fallback={<ActivityIndicator animating />}>
      <LineChartScene />
    </Suspense>
  );
}

