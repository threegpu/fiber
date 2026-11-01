import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm, access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildContent,
  compileDocument,
  REPO,
  OUTPUT,
} from "./site-content.mjs";
import { DOCS, SOURCES } from "./site-content.config.mjs";

const require = createRequire(import.meta.url);
const temporary = await mkdtemp(join(tmpdir(), "threegpu-doc-test-"));
async function render(source, format, components = {}) {
  const { code, headings } = await compileDocument(source, {
    file: `fixture.${format}`,
    format,
  });
  const resolved = code.replaceAll(
    '"react/jsx-runtime"',
    JSON.stringify(pathToFileURL(require.resolve("react/jsx-runtime")).href),
  );
  const file = join(temporary, `${format}.mjs`);
  await writeFile(file, resolved);
  const { default: Content } = await import(pathToFileURL(file).href);
  return {
    html: renderToStaticMarkup(React.createElement(Content, { components })),
    headings,
  };
}
try {
  const plain = await render(
    "# Title\n\n## Safe heading\n\n<script>window.pwned = true</script>\n\n| A | B |\n| - | - |\n| 1 | 2 |",
    "md",
  );
  assert.ok(
    plain.html.includes("&lt;script&gt;"),
    "plain Markdown HTML must be escaped, not executed or silently discarded",
  );
  assert.ok(!plain.html.includes("<script>"));
  assert.ok(plain.html.includes('<h2 id="safe-heading">'));
  assert.ok(plain.html.includes("<table>"));
  const rich = await render(
    '# Title\n\n<Callout title="Supported">A real component</Callout>',
    "mdx",
    {
      Callout: ({ title, children }) =>
        React.createElement("aside", { "data-title": title }, children),
    },
  );
  assert.ok(
    rich.html.includes(
      '<aside data-title="Supported">A real component</aside>',
    ),
  );
  await buildContent();
  await writeFile(join(OUTPUT, "unlisted.mdx.js"), "unpublished sentinel");
  const staleSource = resolve(
    REPO,
    "apps/example/public/docs-source/unpublished.md",
  );
  await writeFile(staleSource, "unpublished sentinel");
  const result = await buildContent();
  await assert.rejects(access(join(OUTPUT, "unlisted.mdx.js")), {
    code: "ENOENT",
  });
  await assert.rejects(access(staleSource), { code: "ENOENT" });
  for (const doc of result.documents)
    assert.equal(
      await readFile(
        resolve(REPO, `apps/example/public${doc.sourceUrl}`),
        "utf8",
      ),
      doc.source,
    );
  assert.deepEqual(
    result.documents.map((doc) => doc.file),
    DOCS.map((doc) => doc.file),
  );
  assert.ok(
    !result.documents.some((doc) =>
      /architecture|vendor|friction|morph-points/.test(doc.file),
    ),
    "unpublished drafts must stay outside the manifest",
  );
  for (const source of result.sources)
    assert.equal(
      source.code,
      await readFile(resolve(REPO, source.file), "utf8"),
    );
  assert.equal(result.sources.length, SOURCES.length);
  const app = resolve(REPO, "apps/example/src/app");
  const routeFiles = await readdir(app, { recursive: true });
  const routes = new Set(routeFiles.filter(file => file.endsWith(".tsx") && !file.includes("[") && !file.includes("_layout"))
    .map(file => "/" + file.replace(/\([^/]+\)\//g, "").replace(/(?:\/)?index\.tsx$|\.tsx$/g, "")));
  routes.add("/docs");
  for (const doc of DOCS) routes.add(`/docs/${doc.slug}`);
  for (const doc of result.documents)
    for (const link of doc.links) {
      if (!link.startsWith("/") && !link.startsWith("#")) continue;
      const [url, anchor] = link.split("#");
      const path = url.split("?")[0];
      const target = path || `/docs/${doc.slug}`;
      assert.ok(routes.has(target), `unresolved internal route: ${link}`);
      if (anchor && target.startsWith("/docs/")) {
        const page = result.documents.find(
          (doc) => `/docs/${doc.slug}` === target,
        );
        assert.ok(
          page.headings.some((heading) => heading.id === anchor),
          `unresolved anchor: ${link}`,
        );
      }
    }
  console.log(
    "site content: escaped HTML, real MDX component, tables, headings, publication list, source equality and internal links passed",
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
