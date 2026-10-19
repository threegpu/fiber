import { WebAnchor } from "./link";
import { Link } from "expo-router";
import { SiteShell } from "./shell";
import { ScatterDemo } from "./scatter-demo";
import { documents, documentComponents } from "./content/generated";
import type { ReactNode } from "react";

function Sidebar({ current }: { current?: string }) {
  return (
    <nav className="sg-doc-sidebar" aria-label="Documentation">
      {["Start here", "Guides", "Reference"].map((section) => (
        <div key={section}>
          <p>{section}</p>
          {documents
            .filter((doc) => doc.section === section)
            .map((doc) => (
              <Link key={doc.slug} href={`/docs/${doc.slug}`} asChild>
                <WebAnchor
                  aria-current={current === doc.slug ? "page" : undefined}
                >
                  {doc.title}
                </WebAnchor>
              </Link>
            ))}
        </div>
      ))}
      <Link href="/examples" asChild>
        <WebAnchor className="sg-doc-examples-link">
          Explore the examples ↗
        </WebAnchor>
      </Link>
    </nav>
  );
}
const components = {
  Callout: ({ title, children }: { title: string; children: ReactNode }) => (
    <aside className="sg-callout">
      <strong>{title}</strong>
      <div>{children}</div>
    </aside>
  ),
  Example: ({ id }: { id: string }) =>
    id === "scatterplot" ? <ScatterDemo autoload={false} /> : null,
};
export default function DocumentPage({ slug }: { slug: string }) {
  const doc = documents.find((doc) => doc.slug === slug);
  if (!doc)
    return (
      <SiteShell
        active="docs"
        title="Document unavailable"
        description="Browse the ThreeGPU documentation."
      >
        <h1>Document unavailable</h1>
        <Link href="/docs">Browse documentation</Link>
      </SiteShell>
    );
  const Content =
    documentComponents[doc.slug as keyof typeof documentComponents];
  const index = documents.indexOf(doc);
  return (
    <SiteShell active="docs" title={doc.title} description={doc.description}>
      <div className="sg-doc-layout">
        <Sidebar current={doc.slug} />
        <article className="sg-doc-article">
          <header className="sg-doc-heading">
            <p className="sg-kicker">{doc.section.toUpperCase()}</p>
            <h1>{doc.title}</h1>
            <p>{doc.description}</p>
          </header>
          <div className="sg-prose">
            <Content components={components} />
          </div>
          <div className="sg-doc-bottom">
            <a href={doc.sourceUrl} download>
              Download Markdown ↓
            </a>
            {documents[index + 1] && (
              <Link href={`/docs/${documents[index + 1].slug}`} asChild>
                <WebAnchor>Next: {documents[index + 1].title} →</WebAnchor>
              </Link>
            )}
          </div>
        </article>
        <nav className="sg-doc-toc" aria-label="On this page">
          <p>ON THIS PAGE</p>
          {doc.headings
            .filter((heading) => heading.depth === 2)
            .map((heading) => (
              <a key={heading.id} href={`#${heading.id}`}>
                {heading.text}
              </a>
            ))}
        </nav>
      </div>
    </SiteShell>
  );
}
export function DocumentationIndex() {
  return (
    <SiteShell
      active="docs"
      title="Documentation"
      description="Start with ThreeGPU, follow a guide and explore the supported API."
    >
      <div className="sg-doc-layout">
        <Sidebar />
        <article className="sg-doc-article">
          <header className="sg-doc-heading">
            <p className="sg-kicker">FROM YOUR FIRST POINT</p>
            <h1>
              Build something
              <br />
              <span>you can feel.</span>
            </h1>
            <p>Start with a working example. Follow the code into the API.</p>
          </header>
          <div className="sg-doc-cards">
            {documents.map((doc, index) => (
              <Link key={doc.slug} href={`/docs/${doc.slug}`} asChild>
                <WebAnchor>
                  <span>
                    0{index + 1} / {doc.section.toUpperCase()}
                  </span>
                  <h2>{doc.title} ↗</h2>
                  <p>{doc.description}</p>
                </WebAnchor>
              </Link>
            ))}
          </div>
          <aside className="sg-callout">
            <strong>One source of documentation</strong>
            <p>
              These pages are built from the repository’s Markdown and MDX
              files. The D3 API reference comes directly from the package
              README.
            </p>
          </aside>
        </article>
      </div>
    </SiteShell>
  );
}
