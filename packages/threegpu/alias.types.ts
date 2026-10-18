// Type-level proof for `pnpm check`: the alias resolves to fiber's own types.
import { Canvas } from "threegpu";
import * as terrain from "threegpu/terrain";
import * as fiber from "@threegpu/fiber";
import * as fiberTerrain from "@threegpu/fiber/terrain";

export const canvas: typeof fiber.Canvas = Canvas;
export const terrainEntry: typeof fiberTerrain = terrain;
