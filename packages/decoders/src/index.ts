import { NitroModules } from "react-native-nitro-modules";
import type {
  ThreeDecoders,
  KTX2Result,
  KTX2Level,
} from "./specs/ThreeDecoders.nitro";

export type { ThreeDecoders, KTX2Result, KTX2Level };

let instance: ThreeDecoders | null = null;

/** Lazily create the native decoder Hybrid Object. */
export function getThreeDecoders(): ThreeDecoders {
  if (!instance) {
    instance = NitroModules.createHybridObject<ThreeDecoders>("ThreeDecoders");
  }
  return instance;
}
