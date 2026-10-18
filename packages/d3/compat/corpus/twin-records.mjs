// What one twin capture (one page load) reported, read from its browser console.
// The /d3-twin route's trusted publish logs "D3TWIN {json}" once per page load. Page code can overwrite the
// window.__d3Twin* globals before the collector reads them, but it cannot take back a console line already
// logged. So the same rule as native-verdict.mjs applies: every record counts, any failure fails the capture,
// helperStubs is the union, and 0 or more than 1 record fails closed. A notebook that forges the whole channel
// is outside the threat model (see recordFailure).

import { MAX_RECORD_CHARS, recordFailure } from "./native-verdict.mjs";

const PREFIX = "D3TWIN ";
const MAX_STUBS = 1000;
const MAX_FAILURE_CHARS = 500;

// Bounded, non-recursive text for a page-controlled value: never stringify it whole (it can nest deep enough to
// overflow the stack).
const describe = (value) => typeof value === "string" ? JSON.stringify(value.slice(0, 80))
  : value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

// lines: raw console texts of one capture. expected: { fixture, target, layer } that capture asked for.
// Returns { failure?, helperStubs }. Never throws.
export function foldTwinCapture(lines, expected) {
  const failures = new Set();
  const stubIds = new Set();
  let tooMany = false;
  const records = lines.filter((text) => typeof text === "string" && text.startsWith(PREFIX));
  for (const text of records) {
    const json = text.slice(PREFIX.length);
    if (json.length > MAX_RECORD_CHARS) {
      failures.add(`oversized D3TWIN record (over ${MAX_RECORD_CHARS} characters)`);
      continue;
    }
    let record;
    try {
      record = JSON.parse(json);
    } catch {
      failures.add("malformed D3TWIN record");
      continue;
    }
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      failures.add("D3TWIN record is not an object");
      continue;
    }
    const { fixture, target, layer } = record;
    if (fixture !== expected.fixture || target !== expected.target || layer !== expected.layer) {
      failures.add(`D3TWIN record is for {"fixture":${describe(fixture)},"target":${describe(target)},"layer":${describe(layer)}}, expected ${JSON.stringify(expected)}`);
    }
    // recordFailure checks the shape and ok/error. The stub list is folded below into one bounded message.
    const stubs = Array.isArray(record.helperStubs) ? record.helperStubs : [];
    let failure;
    try {
      failure = recordFailure({ ...record, helperStubs: Array.isArray(record.helperStubs) ? [] : record.helperStubs });
    } catch {
      failure = "unreadable D3TWIN record";
    }
    // recordFailure (shared with native) accepts any truthy ok. Here only the boolean true counts.
    if (!failure && record.ok !== true) failure = "D3TWIN record ok is not true";
    if (failure) failures.add(failure);
    if (stubs.some((id) => typeof id !== "string")) {
      failures.add("unreadable D3TWIN record");
      continue;
    }
    for (const id of stubs) {
      if (stubIds.size >= MAX_STUBS && !stubIds.has(id)) {
        tooMany = true;
        break;
      }
      stubIds.add(id);
    }
  }
  const helperStubs = [...stubIds];
  if (tooMany) failures.add("too many helper stubs");
  if (helperStubs.length) {
    const more = helperStubs.length > 10 ? ` and ${helperStubs.length - 10} more` : "";
    failures.add(`helper stub used: ${helperStubs.slice(0, 10).join(", ")}${more}`);
  }
  if (!records.length) failures.add("no D3TWIN record");
  else if (records.length > 1) failures.add(`competing records: ${records.length} D3TWIN records`);
  if (!failures.size) return { helperStubs };
  const text = [...failures].join("; ");
  return { failure: text.length > MAX_FAILURE_CHARS ? `${text.slice(0, MAX_FAILURE_CHARS - 1)}…` : text, helperStubs };
}
