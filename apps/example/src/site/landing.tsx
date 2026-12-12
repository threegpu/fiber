import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Head from "expo-router/head";
import { SiteHeader } from "./shell";
import { CHART_HEIGHT, CHART_WIDTH, DATA, xScale, yScale } from "./chart";
import type { JourneyControl } from "./experience-scene";
import { readingVeilOpacity, sceneShade } from "./page-readability";
import { browserWorldClock, evaluateWorld } from "./world-state";
import "./landing.css";

const ExperienceScene = lazy(() => import("./experience-scene"));
const GITHUB = "https://github.com/threegpu/fiber";
type Status = "loading" | "live" | "unsupported" | "paused" | "failed";

class StageBoundary extends Component<
  { children: ReactNode; onError: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Arrow({ diagonal = false }: { diagonal?: boolean }) {
  return <span aria-hidden="true">{diagonal ? "↗" : "→"}</span>;
}

function Stage() {
  const visit = useRef<ReturnType<typeof browserWorldClock> | null>(null);
  const control = useRef<JourneyControl>({
    target: 0,
    progress: 0,
    highlight: -1,
    pointer: { x: 0, y: 0 },
    scroll: 0,
  });
  const container = useRef<HTMLDivElement>(null);
  const allowed = useRef(false);
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<Status>("loading");
  const [mode, setMode] = useState<"mark" | "chart" | "globe" | "transition">(
    "mark",
  );
  const [active, setActive] = useState(true);
  const [selected, setSelected] = useState(-1);
  const ready = useCallback(() => {
    if (allowed.current) {
      performance.mark("threegpu:scene-ready");
      setStatus("live");
    }
  }, []);
  const failed = useCallback(() => {
    allowed.current = false;
    setEnabled(false);
    setStatus("failed");
  }, []);
  const settled = useCallback(
    (next: "mark" | "chart" | "globe") => setMode(next),
    [],
  );

  useEffect(() => {
    visit.current ??= browserWorldClock();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const start = () => {
      allowed.current = false;
      cancelAnimationFrame(frame);
      if (motion.matches) {
        setEnabled(false);
        setStatus("paused");
        return;
      }
      if (!(navigator as Navigator & { gpu?: unknown }).gpu) {
        setEnabled(false);
        setStatus("unsupported");
        return;
      }
      allowed.current = true;
      control.current.eventSource = container.current ?? undefined;
      control.current.progress = 0;
      control.current.target = 0;
      setMode("mark");
      setStatus("loading");
      // Leave the first browser paint to the HTML and static mark.
      frame = requestAnimationFrame(() => setEnabled(true));
    };
    start();
    motion.addEventListener("change", start);
    return () => {
      allowed.current = false;
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", start);
    };
  }, [failed]);

  useEffect(() => {
    const update = () => setActive(!document.hidden);
    const measure = () => {
      const page = container.current?.closest(".tg-page");
      if (page) {
        // Read both positions before writing a style, so a scroll costs one layout.
        const box = page.getBoundingClientRect();
        const heroEnd = page.querySelector(".tg-foundation")?.getBoundingClientRect().top;
        (page as HTMLElement).style.setProperty("--tg-reading-veil", String(readingVeilOpacity(-box.top, innerHeight)));
        if (heroEnd !== undefined) (page as HTMLElement).style.setProperty("--tg-reading-top", `${Math.round(heroEnd)}px`);
        control.current.scroll = Math.max(
          0,
          Math.min(1, -box.top / Math.max(1, box.height - innerHeight)),
        );
      }
    };
    const pointer = (event: PointerEvent) => {
      control.current.pointer.x = (event.clientX / innerWidth) * 2 - 1;
      control.current.pointer.y = 1 - (event.clientY / innerHeight) * 2;
    };
    const observer = new ResizeObserver(measure);
    if (container.current) observer.observe(container.current);
    measure();
    update();
    document.addEventListener("scroll", measure, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", measure, { passive: true });
    document.addEventListener("pointermove", pointer, { passive: true });
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      document.removeEventListener("pointermove", pointer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  // Shade the hero only as much as the scene needs: none over the nebula or
  // the still opening, all of it once a sun or daylight is behind the text.
  useEffect(() => {
    const page = container.current?.closest<HTMLElement>(".tg-page");
    if (!page) return;
    const shade = () => {
      const clock = status === "live" ? visit.current : null;
      page.style.setProperty("--tg-scene-shade", clock ? sceneShade(evaluateWorld(clock.seed, clock.age())).toFixed(3) : "0");
    };
    shade();
    const timer = setInterval(shade, 1000);
    return () => clearInterval(timer);
  }, [status]);

  const go = (target: 0 | 1 | 2) => {
    if (status !== "live") return;
    control.current.target = target;
    control.current.highlight = -1;
    setSelected(-1);
    setMode(
      control.current.progress === target
        ? target === 2
          ? "globe"
          : target === 1
            ? "chart"
            : "mark"
        : "transition",
    );
  };
  const note =
    status === "paused"
      ? "Motion paused. Your reduced-motion preference is on."
      : status === "unsupported"
        ? "A WebGPU browser brings this scene to life. Explore the library below."
        : status === "failed"
          ? "The live scene is unavailable on this device. The library is still yours to explore."
          : status === "live"
            ? mode === "chart"
              ? "Synthetic demo data. Hover, or focus the chart and use the arrow keys."
              : mode === "globe"
                ? "A world in motion. Coastlines from Natural Earth."
                : mode === "transition"
                  ? "Geometry, data, a world. One canvas, all the way through."
                  : "Drag sideways to reveal the illusion. Release to make it whole."
            : "Preparing your GPU. The impossible is on its way.";

  return (
    <section
      className="tg-experience"
      id="experience"
      aria-label="Interactive ThreeGPU demonstration"
    >
      <div
        className="tg-stage"
        ref={container}
        data-status={status}
        data-scene-state={mode}
        role="group"
        tabIndex={status === "live" && mode === "chart" ? 0 : -1}
        aria-label="Live geometry and D3 demonstration. In chart mode, use left and right arrow keys to inspect data."
        onKeyDown={(event) => {
          if (
            mode !== "chart" ||
            !["ArrowLeft", "ArrowRight"].includes(event.key)
          )
            return;
          event.preventDefault();
          const index =
            (selected + (event.key === "ArrowLeft" ? -1 : 1) + DATA.length) %
            DATA.length;
          control.current.highlight = index;
          setSelected(index);
        }}
        onPointerMove={(event) => {
          if (mode !== "chart") return;
          const rect = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH;
          const y = ((event.clientY - rect.top) / rect.height) * CHART_HEIGHT;
          let closest = -1;
          let distance = 14 * 14;
          DATA.forEach((point, i) => {
            const d = (xScale(point.x) - x) ** 2 + (yScale(point.y) - y) ** 2;
            if (d < distance) {
              distance = d;
              closest = i;
            }
          });
          control.current.highlight = closest;
          if (selected !== closest) setSelected(closest);
        }}
        onPointerLeave={() => {
          control.current.highlight = -1;
          setSelected(-1);
        }}
      >
        <div
          className={`tg-poster ${status === "live" ? "tg-poster-hidden" : ""}`}
          data-testid="hero-poster"
        >
          <img
            src="/threegpu-mark.svg"
            alt="The ThreeGPU impossible triangle in cyan, violet and green"
            fetchPriority="high"
          />
        </div>
        <div
          className={`tg-canvases ${status === "live" ? "tg-canvases-ready" : ""}`}
          aria-hidden="true"
        >
          {enabled && (
            <StageBoundary onError={failed}>
              <Suspense fallback={null}>
                <ExperienceScene
                  visit={visit.current!}
                  control={control.current}
                  active={active}
                  onReady={ready}
                  onSettled={settled}
                  onFailed={failed}
                />
              </Suspense>
            </StageBoundary>
          )}
        </div>
        <div className="tg-stage-label">
          <span
            className={status === "live" ? "tg-live-dot" : "tg-quiet-dot"}
          />
          {status === "live" ? "LIVE ON YOUR GPU" : "RENDER THE IMPOSSIBLE"}
        </div>
        <div className="tg-stage-coordinate" aria-hidden="true">
          {mode === "globe"
            ? "03 / WORLD"
            : mode === "chart"
              ? "02 / DATA"
              : "01 / GEOMETRY"}
        </div>
        <div className="tg-glass-panels" data-visible={mode === "mark"}>
          <button
            type="button"
            className="tg-glass-panel tg-data-panel"
            onClick={() => go(1)}
            disabled={status !== "live"}
          >
            <span className="tg-panel-kicker">
              D3 ON THE GPU <Arrow diagonal />
            </span>
            <strong>
              From shape
              <br />
              to possibility.
            </strong>
            <span className="tg-panel-caption">
              Turn the mark into live data.
            </span>
            <span className="tg-panel-colors" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </button>
          <div className="tg-glass-panel tg-platform-panel">
            <span className="tg-panel-kicker">ONE REACT NATIVE CODEBASE</span>
            <span className="tg-platform-list">
              Web <b>·</b> iOS <b>·</b> Android <b>·</b> macOS
            </span>
          </div>
        </div>
        {selected >= 0 && (
          <output className="tg-tooltip">
            Point {selected + 1} · x {DATA[selected].x.toFixed(1)} · y{" "}
            {DATA[selected].y.toFixed(1)}
          </output>
        )}
      </div>
      <div className="tg-stage-toolbar">
        <div
          className="tg-modes"
          role="group"
          aria-label="Choose the live scene"
        >
          <button
            type="button"
            aria-pressed={control.current.target === 0}
            disabled={status !== "live"}
            onClick={() => go(0)}
            data-testid="show-mark"
          >
            <span>01</span> Impossible mark
          </button>
          <button
            type="button"
            aria-pressed={control.current.target === 1}
            disabled={status !== "live"}
            onClick={() => go(1)}
            data-testid="show-chart"
          >
            <span>02</span> Make it data
          </button>
          <button
            type="button"
            aria-pressed={control.current.target === 2}
            disabled={status !== "live"}
            onClick={() => go(2)}
            data-testid="show-globe"
          >
            <span>03</span> A whole world
          </button>
        </div>
        <p className="tg-stage-hint" aria-live="polite">
          {note}
        </p>
      </div>
    </section>
  );
}

function CapabilityArt({
  kind,
}: {
  kind: "terrain" | "chart" | "platform" | "world";
}) {
  if (kind === "chart")
    return (
      <svg viewBox="0 0 300 130" aria-hidden="true" className="tg-card-art">
        <defs>
          <linearGradient id="tg-bars" x2="0" y2="1">
            <stop stopColor="#af6cff" />
            <stop offset="1" stopColor="#392867" />
          </linearGradient>
        </defs>
        {[32, 48, 42, 66, 60, 82, 95, 112, 106, 124].map((v, i) => (
          <rect
            key={i}
            x={28 + i * 25}
            y={130 - v}
            width="14"
            height={v}
            rx="2"
            fill="url(#tg-bars)"
            opacity={0.5 + i * 0.05}
          />
        ))}
        <path
          d="M25 112 L52 94 L78 100 L103 78 L128 83 L153 61 L178 46 L203 31 L228 34 L253 9"
          fill="none"
          stroke="#8ef0ff"
          strokeWidth="1.5"
        />
      </svg>
    );
  if (kind === "platform")
    return (
      <div className="tg-platform-art" aria-hidden="true">
        <div className="tg-desktop">
          <img src="/threegpu-mark.svg" alt="" />
        </div>
        <div className="tg-phone">
          <img src="/threegpu-mark.svg" alt="" />
        </div>
      </div>
    );
  if (kind === "world")
    return (
      <svg
        viewBox="0 0 300 130"
        aria-hidden="true"
        className="tg-card-art tg-globe-art"
      >
        <defs>
          <radialGradient id="tg-earth">
            <stop stopColor="#113f56" />
            <stop offset="1" stopColor="#071b2e" />
          </radialGradient>
        </defs>
        <circle
          cx="150"
          cy="78"
          r="66"
          fill="url(#tg-earth)"
          stroke="#45c4d0"
          strokeOpacity="0.55"
        />
        {[22, 44, 63].map((r) => (
          <ellipse
            key={r}
            cx="150"
            cy="78"
            rx={r}
            ry="66"
            fill="none"
            stroke="#35cdb9"
            strokeOpacity="0.24"
          />
        ))}
        {[45, 78, 111].map((y) => (
          <ellipse
            key={y}
            cx="150"
            cy={y}
            rx={y === 78 ? 66 : 56}
            ry="13"
            fill="none"
            stroke="#35cdb9"
            strokeOpacity="0.24"
          />
        ))}
        <path
          d="M95 90 Q145 -20 205 62 M113 39 Q200 5 197 108 M90 70 Q140 20 210 98"
          fill="none"
          stroke="#b983ff"
          strokeWidth="1.4"
        />
        {[
          [95, 90],
          [205, 62],
          [113, 39],
          [197, 108],
          [90, 70],
          [210, 98],
        ].map(([x, y]) => (
          <circle key={`${x}:${y}`} cx={x} cy={y} r="2.5" fill="#8fffe1" />
        ))}
      </svg>
    );
  return (
    <svg viewBox="0 0 300 130" aria-hidden="true" className="tg-card-art">
      <defs>
        <linearGradient id="tg-rock">
          <stop stopColor="#164958" />
          <stop offset="0.5" stopColor="#6c5a9a" />
          <stop offset="1" stopColor="#13333d" />
        </linearGradient>
      </defs>
      <path
        d="M0 123 L35 93 L58 100 L89 29 L108 72 L129 56 L157 98 L179 66 L202 77 L228 18 L252 77 L274 61 L300 105 L300 130 L0 130Z"
        fill="url(#tg-rock)"
      />
      <path
        d="M0 123 L35 93 L58 100 L89 29 L108 72 L129 56 L157 98 L179 66 L202 77 L228 18 L252 77 L274 61 L300 105 M58 100L89 29L82 118 M108 72L82 118L157 98 M202 77L228 18L231 127L252 77"
        fill="none"
        stroke="#8de8f1"
        strokeOpacity="0.55"
        strokeWidth="0.7"
      />
    </svg>
  );
}

const capabilities = [
  {
    kind: "terrain" as const,
    number: "01",
    title: "Build worlds.",
    text: "Terrain, water, light. Three.js scenes that feel alive.",
    link: "/examples?path=3d",
    label: "3D graphics",
  },
  {
    kind: "chart" as const,
    number: "02",
    title: "Give data dimension.",
    text: "The D3 you know, drawn on the device GPU.",
    link: "/examples?path=data",
    label: "Data visualization",
  },
  {
    kind: "platform" as const,
    number: "03",
    title: "Take it everywhere.",
    text: "Web, iOS, Android, macOS. One React Native codebase.",
    link: "/docs/platform",
    label: "Cross platform",
  },
  {
    kind: "world" as const,
    number: "04",
    title: "See what’s possible.",
    text: "Open the examples. Explore the techniques. Make them yours.",
    link: "/examples",
    label: "Real examples",
  },
];

export default function Landing() {
  return (
    <div className="tg-page">
      <Head>
        <title>ThreeGPU: Render the Impossible</title>
        <meta
          name="description"
          content="Touch the impossible. Turn geometry into live D3 data. Three.js, WebGPU and React Native, together across web, iOS, Android and macOS."
        />
        <meta property="og:title" content="ThreeGPU — Render the Impossible" />
        <meta
          property="og:description"
          content="One codebase. A new dimension of possibility. Explore Three.js and D3 running on WebGPU."
        />
        <meta name="theme-color" content="#06080e" />
        <link rel="preload" as="image" href="/world-opening.png" fetchPriority="high" />
      </Head>
      <div className="tg-world-still" aria-hidden="true" />
      <div className="tg-reading-veil" aria-hidden="true" />
      <a className="tg-skip" href="#main">
        Skip to content
      </a>
      <SiteHeader active="home" />
      <main id="main">
        <div className="tg-hero-main">
          <div className="tg-hero-heading">
            <p className="tg-eyebrow">
              <span /> THREE.JS · WEBGPU · REACT NATIVE · D3
            </p>
            <div className="tg-headline-row">
              <h1>
                Render the
                <br />
                <span>Impossible.</span>
              </h1>
              <div className="tg-hero-copy">
                <p>
                  Graphics that move you.
                  <br />
                  Data you can step into.
                  <br />
                  One codebase, every platform.
                </p>
                <a href="#experience" className="tg-try">
                  Touch what’s possible <Arrow />
                </a>
              </div>
            </div>
          </div>
          <Stage />
        </div>
        <div className="tg-foundation">
          <span>BUILT ON EXTRAORDINARY FOUNDATIONS</span>
          <div>
            <a href="https://threejs.org/">
              <img
                src="/technology/threejs.svg"
                className="tg-threejs-icon"
                alt=""
                width="28"
                height="28"
              />
              Three.js
            </a>
            <i>×</i>
            <a href="https://gpuweb.github.io/gpuweb/">
              <img src="/technology/webgpu.svg" alt="" width="33" height="28" />
              WebGPU
            </a>
            <i>×</i>
            <a href="https://reactnative.dev/">
              <img
                src="/technology/react-native.svg"
                alt=""
                width="28"
                height="28"
              />
              React Native
            </a>
            <i>×</i>
            <a href="https://d3js.org/">
              <img src="/technology/d3.svg" alt="" width="28" height="28" />
              D3
            </a>
          </div>
        </div>
        <section
          className="tg-capabilities"
          aria-labelledby="tg-capabilities-title"
        >
          <div className="tg-section-heading">
            <div>
              <p className="tg-eyebrow">A NEW DIMENSION OF POSSIBILITY</p>
              <h2 id="tg-capabilities-title">
                Small components. Expansive possibilities.
              </h2>
            </div>
            <a href="/examples">
              Explore the examples <Arrow diagonal />
            </a>
          </div>
          <div className="tg-card-grid">
            {capabilities.map((card) => (
              <a
                key={card.kind}
                href={card.link}
                className={`tg-card tg-card-${card.kind}`}
              >
                <div className="tg-card-top">
                  <span>
                    {card.number} / {card.label}
                  </span>
                  <Arrow diagonal />
                </div>
                <CapabilityArt kind={card.kind} />
                <h3>{card.title}</h3>
                <p>{card.text}</p>
              </a>
            ))}
          </div>
        </section>
        <section className="tg-closing">
          <img src="/threegpu-mark.svg" width="54" height="54" alt="" />
          <p>
            From your first point
            <br />
            to your next world.
          </p>
          <a
            href={GITHUB}
            className="tg-primary"
            target="_blank"
            rel="noopener noreferrer"
          >
            Build with ThreeGPU <Arrow diagonal />
          </a>
          <span>v0.1.0 · MIT · Provided as-is.</span>
        </section>
      </main>
      <footer className="tg-footer">
        <div>
          <a className="tg-brand" href="/">
            Three<span className="tg-brand-gpu">GPU</span>
          </a>
          <p>
            Scalable Technology, Inc. · MIT · Provided as-is.{" "}
            <a
              href={`${GITHUB}/blob/main/SUPPORT.md`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Support
            </a>
            .
          </p>
        </div>
        <div>
          <h2>Thanks &amp; Credits</h2>
          <p>
            Built on Three.js, React Three Fiber, React Native, WebGPU and D3.
          </p>
          <a href={GITHUB}>
            Source &amp; contributors <Arrow diagonal />
          </a>
          <p className="tg-asset-credits">
            WebGPU logo by <a href="https://www.w3.org/">W3C</a>. Geography by{" "}
            <a href="https://www.naturalearthdata.com/">Natural Earth</a>.{" "}
            <a href="/technology/NOTICE.txt">Asset notices</a>.
          </p>
        </div>
      </footer>
    </div>
  );
}
