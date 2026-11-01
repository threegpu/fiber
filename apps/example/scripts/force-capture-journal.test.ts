import { test } from "node:test";
import assert from "node:assert/strict";
import { createForceCaptureJournal } from "../src/lib/force-capture-journal";

const cancelled = { status: "cancelled" as const, text: '{"status":"cancelled"}', name: "cancelled.json" };
const complete = { status: "complete" as const, text: '{"status":"complete"}', name: "complete.json" };

test("an interrupted capture remains available when the screen subscribes again", () => {
  const journal = createForceCaptureJournal();
  let notifications = 0;
  const unsubscribe = journal.subscribe(() => notifications++);
  const token = journal.begin();
  unsubscribe(); // The screen can disappear before capture cancellation settles.
  assert.equal(journal.finish(token, cancelled), true);
  assert.equal(notifications, 0);
  let reopened = journal.getSnapshot();
  const remove = journal.subscribe(() => { reopened = journal.getSnapshot(); });
  assert.deepEqual(reopened, cancelled);
  assert.equal(reopened?.text, '{"status":"cancelled"}');
  remove();
  assert.deepEqual(journal.getSnapshot(), cancelled);
});

test("a late cancelled capture cannot replace the newer completed report", () => {
  const journal = createForceCaptureJournal();
  const old = journal.begin(), current = journal.begin();
  assert.equal(journal.finish(current, complete), true);
  const snapshot = journal.getSnapshot();
  assert.equal(journal.finish(old, cancelled), false);
  assert.equal(journal.getSnapshot(), snapshot);
  assert.deepEqual(snapshot, complete);
});

test("subscribers see the result after it is stored, with a stable snapshot", () => {
  const journal = createForceCaptureJournal();
  assert.equal(journal.getSnapshot(), null);
  let observed: unknown;
  const remove = journal.subscribe(() => { observed = journal.getSnapshot(); });
  journal.finish(journal.begin(), complete);
  assert.deepEqual(observed, complete);
  assert.equal(observed, journal.getSnapshot());
  remove(); remove();
  journal.finish(journal.begin(), cancelled);
  assert.deepEqual(observed, complete);
  assert.deepEqual(journal.getSnapshot(), cancelled);
});
