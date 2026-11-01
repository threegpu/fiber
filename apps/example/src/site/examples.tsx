import { WebAnchor } from "./link";
import { useEffect, useState } from "react";
import { Link, useLocalSearchParams } from "expo-router";
import { SiteShell } from "./shell";

import { EXAMPLES } from "./example-catalog";

function Preview({ kind }: { kind: string }) {
  return (
    <svg
      viewBox="0 0 400 200"
      className={`sg-gallery-art sg-art-${kind}`}
      aria-hidden="true"
    >
      {kind === "bars" ? (
        <g fill="#62dcef">
          {[65, 105, 45, 90, 130, 70, 100, 50].map((h, i) => (
            <rect
              key={i}
              x={38 + i * 42}
              y={170 - h}
              width="28"
              height={h}
              opacity={0.45 + i * 0.06}
            />
          ))}
        </g>
      ) : kind === "line" ? (
        <g fill="none">
          <path
            d="M30 165H375M30 130H375M30 95H375M30 60H375"
            stroke="#7092b329"
          />
          <path
            d="M30 150L65 128L100 137L135 90L170 102L205 68L240 85L275 49L310 65L345 35L375 45"
            stroke="#62dcef"
            strokeWidth="3"
          />
        </g>
      ) : kind === "cube" ? (
        <g transform="translate(200 104)" stroke="#89c8e5" strokeWidth="1.5">
          <path d="M0-70L72-30V50L0 85L-72 45V-35Z" fill="#407c9b44" />
          <path d="M0 5L72-30V50L0 85Z" fill="#7495ee55" />
          <path d="M0 5L-72-35L0-70L72-30Z" fill="#72d5e766" />
          <path d="M0 5V85M0 5L-72-35M0 5L72-30" fill="none" />
        </g>
      ) : kind === "data" ? (
        <>
          {[40, 80, 120, 160].map((y) => (
            <path key={y} d={`M32 ${y}H375`} stroke="#7092b31d" />
          ))}
          {Array.from({ length: 65 }, (_, i) => (
            <circle
              key={i}
              cx={38 + ((i * 67) % 325)}
              cy={164 - ((i * 67) % 325) * 0.34 + Math.sin(i * 2.1) * 32}
              r={i % 9 === 0 ? 4 : 2.8}
              fill={i % 3 === 0 ? "#a188ff" : "#62dcef"}
              opacity="0.8"
            />
          ))}
        </>
      ) : kind === "grass" ? (
        <>
          {Array.from({ length: 65 }, (_, i) => {
            const x = 8 + i * 6;
            const y = 156 + Math.sin(i * 0.5) * 16;
            return (
              <path
                key={i}
                d={`M${x} ${y}q${i % 2 ? -12 : 12} -30 ${Math.sin(i) * 16} -${25 + (i % 7) * 6}`}
                fill="none"
                stroke={i % 3 ? "#66bea7" : "#a6e4b8"}
                strokeWidth={i % 4 ? 1 : 2}
                opacity="0.65"
              />
            );
          })}
        </>
      ) : kind === "sky" ? (
        <>
          <circle cx="260" cy="85" r="44" fill="#789ee31a" />
          <circle cx="260" cy="85" r="26" fill="#afd8ffbd" />
          {[110, 122, 138, 155].map((y, i) => (
            <path
              key={y}
              d={`M0 ${y}Q120 ${y - 25 - i * 4} 230 ${y + 2}T400 ${y - 14}`}
              fill="none"
              stroke="#7c9bc9"
              opacity={0.3 + i * 0.1}
            />
          ))}
        </>
      ) : kind === "motion" ? (
        <>
          {[0, 1, 2, 3].map((i) => (
            <g
              key={i}
              transform={`translate(${70 + i * 85} 98) rotate(${i * 12 - 18})`}
              stroke="#9ca8f0"
              fill="none"
              opacity={0.25 + i * 0.2}
              strokeWidth="2"
            >
              <circle cy="-43" r="10" />
              <path d="M0-30V15M-24-10L0-23L24-10M0 15L-18 52M0 15L23 44" />
            </g>
          ))}
        </>
      ) : (
        <>
          {Array.from({ length: 13 }, (_, i) => (
            <path
              key={i}
              d={`M-20 ${82 + i * 7}Q80 ${kind === "ocean" ? 44 + i * 7 : 14 + i * 12} 175 ${105 + i * 5}T420 ${72 + i * 9}`}
              fill="none"
              stroke={i % 3 === 0 ? "#a18ee8" : "#5cafd0"}
              strokeWidth="1"
              opacity={0.25 + i * 0.04}
            />
          ))}
        </>
      )}
    </svg>
  );
}
export default function ExamplesPage() {
  const { path } = useLocalSearchParams<{ path?: string }>();
  const [track, setTrack] = useState("All");
  const [category, setCategory] = useState("All");
  useEffect(() => {
    setTrack(
      path === "3d" ? "3D & Games" : path === "data" ? "Charts & Data" : "All",
    );
    setCategory("All");
  }, [path]);
  const examples = EXAMPLES.filter(
    (example) =>
      (track === "All" || example.track === track) &&
      (category === "All" || example.category === category),
  );
  return (
    <SiteShell
      active="examples"
      title="Examples"
      description="Explore ThreeGPU through live examples, source code and guides. 3D and games with @threegpu/fiber. Charts and data with @threegpu/d3."
    >
      <section className="sg-page-heading">
        <p className="sg-kicker">BUILT WITH THREEGPU</p>
        <h1>
          See what’s
          <br />
          <span>possible.</span>
        </h1>
        <p className="sg-lede">
          Build worlds. Visualize data.
          <br />
          Two paths. One GPU foundation.
        </p>
      </section>
      <div className="sg-paths" role="group" aria-label="Example paths">
        {[
          [
            "3D & Games",
            "@threegpu/fiber",
            "Scenes, models, animation and living worlds.",
          ],
          [
            "Charts & Data",
            "@threegpu/d3",
            "Familiar D3 selections, drawn through WebGPU.",
          ],
        ].map(([name, pkg, text]) => (
          <button
            key={name}
            aria-pressed={track === name}
            onClick={() => {
              setTrack(name);
              setCategory("All");
            }}
          >
            <span>{pkg}</span>
            <strong>
              {name} <span aria-hidden="true">↗</span>
            </strong>
            <p>{text}</p>
          </button>
        ))}
      </div>
      <div className="sg-gallery-toolbar">
        <div
          className="sg-filters"
          role="group"
          aria-label="Example categories"
        >
          {[
            "All",
            ...(track === "Charts & Data"
              ? []
              : ["Worlds", "Rendering", "Motion"]),
          ].map((item) => (
            <button
              key={item}
              aria-pressed={category === item}
              onClick={() => {
                setCategory(item);
              }}
            >
              {item}
            </button>
          ))}
        </div>
        {track !== "All" && (
          <button
            className="sg-reset"
            onClick={() => {
              setTrack("All");
              setCategory("All");
            }}
          >
            Show all examples
          </button>
        )}
        <span aria-live="polite">{examples.length} examples</span>
      </div>
      <div className="sg-gallery-grid">
        {examples.map((example) => (
          <article key={example.title} className="sg-gallery-item">
            <Link href={example.href} asChild>
              <WebAnchor
                className={`sg-gallery-card ${example.badge === "GUIDED EXAMPLE" ? "is-featured" : ""}`}
              >
                <div className="sg-card-meta">
                  <span>{example.track.toUpperCase()}</span>
                  <span aria-hidden="true">↗</span>
                </div>
                <Preview kind={example.art} />
                <div className="sg-gallery-card-copy">
                  <span className="sg-card-badge">{example.badge}</span>
                  <h2>{example.title}</h2>
                  <p>{example.text}</p>
                </div>
              </WebAnchor>
            </Link>
            <Link href={example.guide} asChild>
              <WebAnchor className="sg-gallery-guide">
                Read the guide <span aria-hidden="true">→</span>
              </WebAnchor>
            </Link>
          </article>
        ))}
      </div>
      <div className="sg-gallery-foot">
        <p>
          Each lab scene proves one part of the library.
          <br />
          The guided examples connect the scene, source and documentation.
        </p>
        <Link href="/lab" asChild>
          <WebAnchor>
            Open the complete Lab <span aria-hidden="true">↗</span>
          </WebAnchor>
        </Link>
      </div>
    </SiteShell>
  );
}
