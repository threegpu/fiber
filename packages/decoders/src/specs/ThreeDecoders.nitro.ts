import { type HybridObject } from "react-native-nitro-modules";

export interface KTX2Level {
  data: ArrayBuffer;
  width: number;
  height: number;
}

export interface KTX2Result {
  width: number;
  height: number;
  levelCount: number;
  srgb: boolean;
  hasAlpha: boolean;
  levels: KTX2Level[];
}

export interface ThreeDecoders
  extends HybridObject<{ ios: "c++"; android: "c++" }> {
  /**
   * Transcode a KTX2 (Basis Universal ETC1S or UASTC, zstd-supercompressed
   * or not) texture to uncompressed RGBA8, all mip levels, top-down rows.
   */
  transcodeKTX2ToRGBA(buffer: ArrayBuffer): KTX2Result;
}
