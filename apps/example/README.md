# ThreeGPU example app and site

The library's capability scenes and the public site share this Expo app. Existing lab routes keep their URLs. Public pages live under `src/app/(site)` and `src/site`.

## Run locally

From the repository root:

```sh
pnpm install
pnpm --filter fiber-example start --web
```

The iOS and Android targets use the existing native development setup. The guided web pages have simple native counterparts that link to the capability scenes.

## Documentation and displayed source

`scripts/site-content.config.mjs` explicitly selects the documents and source files published by the site.

- Plain `.md` supports headings, tables, links and code. Raw HTML is escaped.
- Repository-authored `.mdx` can use the registered `Callout` and `Example` components in `src/site/documentation.tsx`. MDX is trusted application code.
- The D3 API page reads `packages/d3/README.md` directly.
- The source panel reads the same scene, chart, update and data files the example runs.

Metro builds these files at startup and during static export. After editing documentation or displayed source while Metro is running, rebuild the snapshots:

```sh
pnpm --filter fiber-example docs:build
```

`src/site/content/generated` and `public/docs-source` are generated directories. Do not edit them. The build removes files that are no longer selected. There is no documentation compiler in the browser.

## Targeted checks

From the repository root:

```sh
pnpm --filter fiber-example docs:check
node --import tsx apps/example/scripts/site-scatterplot.fixture.ts
node apps/example/scripts/d3-examples-diff.mjs
pnpm --filter fiber-example exec tsc --noEmit
```

Run `docs:build` before a standalone typecheck on a clean checkout. The app's `check` command does this automatically.

For the public browser journey, first export the web app. Then use the existing Chrome debugger on port 9222:

```sh
node apps/example/scripts/site-docs.browser.mjs <export-directory> <artifact-directory>
```

This checks the gallery, real GPU control changes, source/copy, Markdown and MDX pages, Back navigation, phone layouts, and no-WebGPU/reduced-motion states. It opens and closes its own test pages and uses an OS-assigned loopback port.

## Current limits

The examples gallery labels capability routes as lab scenes; only Scatterplot has the complete guided source/docs page so far. The canonical Scatterplot route keeps its four fixed points.

An embedded guide creates its canvas only when launched. Expo's shared JavaScript chunk still includes the renderer on text-only routes. That download boundary remains a separate bundle task; creating no canvas is not proof that Three.js stayed out of the download.
