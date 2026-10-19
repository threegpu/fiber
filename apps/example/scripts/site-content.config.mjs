// This list selects site content. Drafts and vendor notes are not site pages.
export const DOCS = [
  {
    slug: "getting-started",
    title: "Get started",
    section: "Start here",
    description: "Run ThreeGPU and make your first point.",
    file: "docs/getting-started.md",
  },
  {
    slug: "d3-guide",
    title: "D3 on the GPU",
    section: "Guides",
    description: "From a D3 selection to a live, controllable chart.",
    file: "docs/d3-guide.mdx",
  },
  {
    slug: "d3-api",
    title: "D3 API reference",
    section: "Reference",
    description: "Supported marks, paint, text, transforms and limits.",
    file: "packages/d3/README.md",
  },
];
export const SOURCES = [
  {
    id: "updates",
    title: "Updates",
    file: "apps/example/src/site/scatter-chart.ts",
  },
  {
    id: "scene",
    title: "Scene",
    file: "apps/example/src/site/scatter-scene.tsx",
  },
  {
    id: "chart",
    title: "D3 chart",
    file: "apps/example/src/lib/d3-examples/scatterplot.ts",
  },
  {
    id: "data",
    title: "Demo data",
    file: "apps/example/src/site/scatter-data.ts",
  },
];
