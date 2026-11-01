import { useEffect, useState } from "react";
import { sources } from "./content/generated";

export function SourcePanel({ group = "scatterplot" }: { group?: string }) {
  const files = sources.filter((source) => source.group === group);
  const [selected, setSelected] = useState(files[0].id);
  const [message, setMessage] = useState("");
  const source = files.find((source) => source.id === selected) ?? files[0];
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 2500);
    return () => clearTimeout(timer);
  }, [message]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(source.code);
      setMessage("Copied");
    } catch {
      setMessage("Select the source to copy it.");
    }
  }
  return (
    <section className="sg-source" id="source" aria-labelledby="source-heading">
      <div className="sg-section-top">
        <div>
          <p className="sg-kicker">THE CODE BEHIND THE CANVAS</p>
          <h2 id="source-heading">Read it. Make it yours.</h2>
        </div>
        <span>Live files, captured at build time</span>
      </div>
      <div className="sg-source-frame">
        <div className="sg-source-toolbar">
          <div role="group" aria-label="Source files">
            {files.map((file) => (
              <button
                key={file.id}
                aria-pressed={selected === file.id}
                onClick={() => {
                  setSelected(file.id);
                  setMessage("");
                }}
              >
                {file.title}
              </button>
            ))}
          </div>
          <button className="sg-copy" onClick={copy}>
            {message === "Copied" ? "Copied ✓" : "Copy source"}
          </button>
        </div>
        <div className="sg-source-path">{source.file}</div>
        <pre tabIndex={0} aria-label={`${source.title} source code`}>
          <code>{source.code}</code>
        </pre>
        <span className="sg-copy-status" role="status">
          {message}
        </span>
      </div>
    </section>
  );
}
