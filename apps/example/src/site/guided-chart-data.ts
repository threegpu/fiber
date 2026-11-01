export type ChartKind = "bar-chart" | "line-chart";
export type ChartSettings = {
  kind: ChartKind;
  count: number;
  variant: "baseline" | "alternate";
};
export function chartData(settings: ChartSettings) {
  return Array.from({ length: settings.count }, (_, i) => ({
    letter: String.fromCharCode(65 + i),
    frequency:
      settings.variant === "baseline"
        ? 0.025 + ((i * 7 + 3) % 11) / 90
        : 0.025 + ((i * 3 + 8) % 11) / 90,
    date: new Date(Date.UTC(2020, 0, i + 1)),
    close:
      15 +
      (settings.variant === "baseline" ? i : settings.count - i) * 1.8 +
      Math.sin(i * 1.4) * 4,
  }));
}
export const initialChartSettings = (kind: ChartKind): ChartSettings => ({
  kind,
  count: kind === "bar-chart" ? 4 : 7,
  variant: "baseline",
});
