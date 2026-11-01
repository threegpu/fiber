// This list selects site content. Drafts and vendor notes are not site pages.
export const DOCS = [
  {
    slug: "getting-started",
    title: "Get started",
    section: "Start here",
    description: "Choose your path: 3D and games, or charts and data.",
    file: "docs/getting-started.md",
  },
  {
    slug: "first-scene",
    title: "Your first scene",
    section: "3D & Games",
    description:
      "Build a lit mesh, connect controls and animate with React Three Fiber.",
    file: "docs/first-scene.mdx",
  },
  {
    slug: "fiber-api",
    title: "Core API",
    section: "3D & Games",
    description: "Canvas, models, lighting and the shared scene foundation.",
    file: "docs/fiber-api.md",
  },
  {
    slug: "anchoring-canvas",
    title: "Anchoring a canvas to HTML",
    section: "3D & Games",
    description:
      "Keep a scene aligned with scrolling HTML, draw past its box and pause it offscreen.",
    file: "docs/anchoring-canvas.md",
  },
  {
    slug: "models-animation",
    title: "Models, assets and animation",
    section: "3D & Games",
    description:
      "Load a glTF character, place it and play its animation clips.",
    file: "docs/models-animation.md",
  },
  {
    slug: "worlds",
    title: "Worlds, lighting and motion",
    section: "3D & Games",
    description: "Explore terrain, ocean, grass and sky in a shared Canvas.",
    file: "docs/worlds.md",
  },
  {
    slug: "d3-guide",
    title: "D3 on the GPU",
    section: "Charts & Data",
    description: "From a D3 selection to a live, controllable chart.",
    file: "docs/d3-guide.mdx",
  },
  {
    slug: "d3-api",
    title: "D3 API reference",
    section: "Charts & Data",
    description: "Supported marks, paint, text, transforms and limits.",
    file: "packages/d3/README.md",
  },
  {
    slug: "d3-charts",
    title: "Bar and line charts",
    section: "Charts & Data",
    description:
      "Use familiar scales, axes and shapes with controlled chart data.",
    file: "docs/d3-charts.mdx",
  },
  {
    slug: "platform",
    title: "Platform setup and support",
    section: "Platform",
    description:
      "Run web and native targets, configure assets and check your device.",
    file: "docs/platform.md",
  },
];
export const SOURCES = [
  ...["bar-chart", "line-chart"].flatMap((group) => [
    {
      group,
      id: `${group}-chart`,
      title: "D3 chart",
      file: `apps/example/src/lib/d3-examples/${group}.ts`,
    },
    {
      group,
      id: `${group}-scene`,
      title: "Scene",
      file: "apps/example/src/site/guided-chart-scene.tsx",
    },
    {
      group,
      id: `${group}-updates`,
      title: "Updates",
      file: "apps/example/src/site/guided-chart-draw.ts",
    },
    {
      group,
      id: `${group}-data`,
      title: "Data",
      file: "apps/example/src/site/guided-chart-data.ts",
    },
    {
      group,
      id: `${group}-controls`,
      title: "Controls",
      file: "apps/example/src/site/guided-chart-demo.tsx",
    },
  ]),
  {
    group: "first-scene",
    id: "first-model",
    title: "Scene",
    file: "apps/example/src/site/first-scene-model.tsx",
  },
  {
    group: "first-scene",
    id: "first-canvas",
    title: "Canvas",
    file: "apps/example/src/site/first-scene-canvas.tsx",
  },
  {
    group: "first-scene",
    id: "first-controls",
    title: "Controls",
    file: "apps/example/src/site/first-scene-demo.tsx",
  },
  {
    group: "scatterplot",
    id: "updates",
    title: "Updates",
    file: "apps/example/src/site/scatter-chart.ts",
  },
  {
    group: "scatterplot",
    id: "scene",
    title: "Scene",
    file: "apps/example/src/site/scatter-scene.tsx",
  },
  {
    group: "scatterplot",
    id: "chart",
    title: "D3 chart",
    file: "apps/example/src/lib/d3-examples/scatterplot.ts",
  },
  {
    group: "scatterplot",
    id: "data",
    title: "Demo data",
    file: "apps/example/src/site/scatter-data.ts",
  },
];
