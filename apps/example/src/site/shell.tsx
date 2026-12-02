import { WebAnchor } from "./link";
import type { ReactNode } from "react";
import { ScrollView } from "react-native";
import { Link } from "expo-router";
import Head from "expo-router/head";
import "./site.css";

type Section = "home" | "examples" | "docs";
export function SiteHeader({ active }: { active: Section }) {
  return (
    <header className="sg-header">
      <Link href="/" asChild>
        <WebAnchor className="sg-brand" aria-label="ThreeGPU home">
          <img src="/threegpu-mark.svg" width="25" height="25" alt="" />
          <span>
            Three<span>GPU</span>
          </span>
        </WebAnchor>
      </Link>
      <nav aria-label="Main navigation">
        {active === "home" && (
          <a className="sg-experience-link" href="#experience">
            The experience
          </a>
        )}
        <Link href="/examples" asChild>
          <WebAnchor aria-current={active === "examples" ? "page" : undefined}>
            Examples
          </WebAnchor>
        </Link>
        <Link href="/docs" asChild>
          <WebAnchor aria-current={active === "docs" ? "page" : undefined}>
            Docs
          </WebAnchor>
        </Link>
        <a
          className="sg-github"
          href="https://github.com/threegpu/fiber"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub <span aria-hidden="true">↗</span>
        </a>
      </nav>
    </header>
  );
}

export function SiteShell({
  children,
  active,
  title,
  description,
}: {
  children: ReactNode;
  active: Section;
  title: string;
  description: string;
}) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: "#080b12" }}
      contentContainerStyle={{ flexGrow: 1 }}
    >
      <div className="sg-page">
        <Head>
          <title>{title} · ThreeGPU</title>
          <meta name="description" content={description} />
        </Head>
        <a className="sg-skip" href="#page-content">
          Skip to content
        </a>
        <SiteHeader active={active} />
        <main id="page-content" className="sg-main">
          {children}
        </main>
        <footer className="sg-footer">
          <span>
            ThreeGPU <b>·</b> Scalable Technology, Inc. <b>·</b> MIT, provided
            as-is
          </span>
          <div>
            <Link href="/docs" asChild>
              <WebAnchor>Documentation</WebAnchor>
            </Link>
            <Link href="/lab" asChild>
              <WebAnchor>Lab</WebAnchor>
            </Link>
            <a href="https://github.com/threegpu/fiber/blob/main/SUPPORT.md">
              Support ↗
            </a>
            <a href="https://github.com/threegpu/fiber">Source ↗</a>
          </div>
        </footer>
      </div>
    </ScrollView>
  );
}
