// Subpath entry: @react-native-three/fiber/voxel-offload
//
// Off-thread voxel chunk builds on a second Hermes runtime via
// react-native-worklets (optional peer — this entry is the only module that
// imports it, so apps without the package never resolve it). Call
// enableVoxelOffload() once at app startup, before the first VoxelWorld
// mounts:
//
//   import { enableVoxelOffload } from "@react-native-three/fiber/voxel-offload";
//   enableVoxelOffload();
//
// Requirements: react-native-worklets installed (0.8.x for RN 0.81, 0.10.x
// for RN 0.83+) and its babel plugin in the app's babel config (babel-
// preset-expo adds it automatically when the package is present). When
// either is missing this returns false and chunks keep building
// synchronously on the JS thread — the world still streams, it just hitches.
//
// Wire protocol, shaped by two field measurements (2026-07-10, mac shell):
// 1. A session (gen spec + palette colors + dimensions) is serialized to
//    the worklet runtime ONCE — serializing it per build measured ~1s/chunk
//    and starved the world.
// 2. Builds ship in BATCHES (flat [cx, cz] pairs + per-chunk edits): pure
//    compute is ~32ms/chunk, but each dispatch's turnaround waits on the
//    congested JS thread (~1s under streaming load), so one round trip
//    carries up to BATCH_SIZE chunks.

import {
  createWorkletRuntime,
  isWorkletFunction,
  runOnRuntimeAsync,
  type WorkletRuntime,
} from "react-native-worklets";

import {
  benchVoxelWorkletSession,
  buildVoxelChunkBatchForSession,
  initVoxelWorkletSession,
  type FaceColorTable,
  type VoxelBuildRequest,
  type VoxelGenSpec,
  type VoxelMeshData,
} from "./voxel-core";
import { registerVoxelChunkBuilder, type VoxelChunkBuilder } from "./voxels";

let available: boolean | null = null;
let builder: VoxelChunkBuilder | null = null;
let activeRuntime: WorkletRuntime | null = null;

// ── Sessions: config crosses runtimes once ─────────────────────────────────

interface Session {
  id: number;
  gen: VoxelGenSpec;
  faceColors: FaceColorTable;
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
}

const sessions: Session[] = [];
let nextSessionId = 1;

function sessionFor(runtime: WorkletRuntime, req: VoxelBuildRequest): Session {
  for (const s of sessions) {
    if (
      s.gen === req.gen &&
      s.faceColors === req.faceColors &&
      s.chunkSize === req.chunkSize &&
      s.minY === req.minY &&
      s.height === req.height &&
      s.voxelSize === req.voxelSize
    ) {
      return s;
    }
  }
  const session: Session = {
    id: nextSessionId++,
    gen: req.gen,
    faceColors: req.faceColors,
    chunkSize: req.chunkSize,
    minY: req.minY,
    height: req.height,
    voxelSize: req.voxelSize,
  };
  sessions.push(session);
  // The queue is serial, so pushing the init ahead of any build for this
  // session guarantees ordering without extra bookkeeping.
  queue.push({
    kind: "task",
    dispatch: () =>
      runOnRuntimeAsync(runtime, initVoxelWorkletSession, session.id, {
        chunkSize: session.chunkSize,
        minY: session.minY,
        height: session.height,
        voxelSize: session.voxelSize,
        gen: session.gen,
        faceColors: session.faceColors,
      }).then(() => null),
    resolve: () => {},
    reject: (error) => {
      console.warn("[voxels] worklet session init failed", error);
    },
  });
  return session;
}

// ── Queue: batched dispatch, dead chunks dropped before they cost anything ─

/** Chunks per runtime round trip. Each batch occupies the worklet thread
 * for ~BATCH_SIZE × 32ms; bigger batches amortize the JS-thread turnaround
 * further but delay the first geometry of each round. */
const BATCH_SIZE = 8;

interface TaskEntry {
  kind: "task";
  dispatch: () => Promise<unknown>;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

interface BuildEntry {
  kind: "build";
  sessionId: number;
  cx: number;
  cz: number;
  edits: number[] | null;
  isLive?: () => boolean;
  resolve: (data: VoxelMeshData | null) => void;
  reject: (error: unknown) => void;
}

type QueueEntry = TaskEntry | BuildEntry;

const queue: QueueEntry[] = [];
let inFlight = false;

function pump(): void {
  const runtime = activeRuntime;
  if (inFlight || !runtime) return;

  // Collect the next batch: leading dead builds are resolved for free;
  // a task, or a build for a different session, closes the batch.
  const batch: BuildEntry[] = [];
  let task: TaskEntry | null = null;
  while (queue.length > 0 && batch.length < BATCH_SIZE) {
    const head = queue[0];
    if (head.kind === "task") {
      if (batch.length === 0) {
        queue.shift();
        task = head;
      }
      break;
    }
    if (head.isLive && !head.isLive()) {
      queue.shift();
      head.resolve(null); // unmounted while queued — never dispatched
      continue;
    }
    if (batch.length > 0 && head.sessionId !== batch[0].sessionId) break;
    queue.shift();
    batch.push(head);
  }

  if (task) {
    inFlight = true;
    task
      .dispatch()
      .then(task.resolve, task.reject)
      .finally(() => {
        inFlight = false;
        pump();
      });
    return;
  }
  if (batch.length === 0) return;

  inFlight = true;
  const coords: number[] = [];
  const editsList: (number[] | null)[] = [];
  for (const entry of batch) {
    coords.push(entry.cx, entry.cz);
    editsList.push(entry.edits);
  }
  runOnRuntimeAsync(
    runtime,
    buildVoxelChunkBatchForSession,
    batch[0].sessionId,
    coords,
    editsList,
  )
    .then(
      (results) => {
        for (let i = 0; i < batch.length; i++) batch[i].resolve(results[i] ?? null);
      },
      (error: unknown) => {
        for (const entry of batch) entry.reject(error);
      },
    )
    .finally(() => {
      inFlight = false;
      pump();
    });
}

/** Create the voxel worklet runtime and register the off-thread chunk
 * builder. Returns whether the offload is active; safe to call more than
 * once and safe on platforms without worklet runtimes (web) — those get
 * false and the synchronous path. */
export function enableVoxelOffload(): boolean {
  if (available !== null) {
    registerVoxelChunkBuilder(builder);
    return available;
  }
  try {
    // False when the worklets babel plugin didn't process the library —
    // without the transform the build functions can't cross runtimes.
    if (!isWorkletFunction(buildVoxelChunkBatchForSession)) {
      available = false;
      return available;
    }
    const runtime = createWorkletRuntime({ name: "r3f-voxels" });
    activeRuntime = runtime;
    builder = (request, isLive) =>
      new Promise<VoxelMeshData | null>((resolve, reject) => {
        const session = sessionFor(runtime, request);
        queue.push({
          kind: "build",
          sessionId: session.id,
          cx: request.cx,
          cz: request.cz,
          edits: request.edits ?? null,
          isLive,
          resolve,
          reject,
        });
        pump();
      });
    registerVoxelChunkBuilder(builder);
    available = true;
  } catch {
    // Web (no worklet runtimes) or a worklets/RN version mismatch.
    available = false;
  }
  return available;
}

/** Field instrument: run `n` chunk builds back-to-back on the worklet
 * runtime against the first installed session and return
 * [totalMs, builds] — pure compute, no per-chunk transport. Resolves null
 * when the offload is off or no session exists yet. */
export function benchVoxelOffload(n: number): Promise<number[] | null> {
  const runtime = activeRuntime;
  if (!available || !runtime || sessions.length === 0) return Promise.resolve(null);
  const sessionId = sessions[0].id;
  return new Promise((resolve, reject) => {
    queue.push({
      kind: "task",
      dispatch: () => runOnRuntimeAsync(runtime, benchVoxelWorkletSession, sessionId, n),
      resolve: (result) => resolve(result as number[] | null),
      reject,
    });
    pump();
  });
}

/** Flip off-thread builds at runtime (A/B perf comparisons, debugging).
 * Only chunks mounted after the switch are affected. Returns the active
 * state — turning on still requires the offload to be available. */
export function setVoxelOffloadEnabled(on: boolean): boolean {
  if (!on) {
    registerVoxelChunkBuilder(null);
    return false;
  }
  return enableVoxelOffload();
}
