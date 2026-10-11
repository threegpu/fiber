import "./install-typed-array-from";

/**
 * Hermes lacks TextDecoder/TextEncoder (used by three's GLTFLoader and most
 * text-parsing loaders). Install the pure-JS polyfill only when missing so a
 * future Hermes with native support wins automatically.
 */
if (typeof globalThis.TextDecoder === "undefined") {
  require("fast-text-encoding");
}

/**
 * three's FileLoader dispatches ProgressEvent while streaming a response;
 * Hermes doesn't define it, and the mid-stream ReferenceError corrupts the
 * whole load (surfaces as a bogus "JSON Parse error" from GLTFLoader).
 */
if (typeof globalThis.ProgressEvent === "undefined") {
  (globalThis as any).ProgressEvent = class ProgressEvent {
    readonly type: string;
    readonly lengthComputable: boolean;
    readonly loaded: number;
    readonly total: number;
    constructor(
      type: string,
      init: { lengthComputable?: boolean; loaded?: number; total?: number } = {},
    ) {
      this.type = type;
      this.lengthComputable = init.lengthComputable ?? false;
      this.loaded = init.loaded ?? 0;
      this.total = init.total ?? 0;
    }
  };
}

/**
 * three's FileLoader wraps response.body in a new ReadableStream to report
 * progress, then rebuilds it with `new Response(stream)`. React Native's
 * Response constructor doesn't accept streams — it stringifies them — so
 * every binary load comes back as the bytes of "[object ReadableStream]"
 * (GLTFLoader then dies with `JSON Parse error: Unexpected character: o`).
 * Replace load() on native with the same fetch flow minus the stream
 * wrapping. Progress callbacks don't fire; loads still resolve.
 */
import { Platform } from "react-native";
import { FileLoader, ImageBitmapLoader, Cache } from "three/webgpu";
import { fromByteArray, toByteArray } from "base64-js";

if (Platform.OS !== "web") {
  // React Native's Blob can't be constructed from ArrayBuffer parts, which
  // GLTFLoader does for every embedded texture (new Blob([bufferView]) →
  // URL.createObjectURL). RN's Blob constructor delegates to
  // BlobManager.createFromParts; rather than deep-import that internal module
  // (deprecated, and warned on by babel-preset-expo), subclass the global Blob
  // three actually uses: carry ArrayBuffer parts as base64 and let
  // createObjectURL emit a data: URI. Behaviour ported from @react-three/fiber's
  // native polyfills (MIT):
  // https://github.com/pmndrs/react-three-fiber/blob/v9.6.1/packages/fiber/src/native/polyfills.ts
  const NativeBlob = globalThis.Blob;
  globalThis.Blob = class Blob extends (NativeBlob as any) {
    constructor(parts: Array<Blob | BlobPart | string> = [], options?: unknown) {
      let base64 = "";
      let hasBinary = false;
      const converted = parts.map((part) => {
        if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) {
          hasBinary = true;
          const encoded = fromByteArray(
            part instanceof ArrayBuffer
              ? new Uint8Array(part)
              : new Uint8Array(part.buffer, part.byteOffset, part.byteLength),
          );
          base64 += encoded;
          return encoded;
        }
        const nested = (part as any)?.data?._base64;
        if (nested !== undefined) {
          hasBinary = true;
          base64 += nested;
        } else {
          base64 += part;
        }
        return part;
      });
      super(converted, options);
      // Only tag blobs that actually carried binary, so plain string/blob
      // parts still resolve through native createObjectURL untouched.
      if (hasBinary) (this as any).data._base64 = base64;
    }
  } as any;

  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = function (blob: Blob): string {
    if ((blob as any).data?._base64 !== undefined) {
      return `data:${blob.type};base64,${(blob as any).data._base64}`;
    }
    return createObjectURL(blob);
  };

  // Feed image bytes straight into react-native-webgpu's native decoder —
  // its global createImageBitmap accepts encoded bytes (ArrayBuffer/view),
  // and three's WebGPU backend uploads ImageBitmaps natively. No DOM Image,
  // no fetch-of-data:-URI dance.
  ImageBitmapLoader.prototype.load = function load(
    this: InstanceType<typeof ImageBitmapLoader>,
    url: string,
    onLoad?: (bitmap: ImageBitmap) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ) {
    if (this.path !== undefined && typeof url === "string") url = this.path + url;
    this.manager.itemStart(url);

    const bytes = async (): Promise<Uint8Array> => {
      if (typeof url === "string" && url.startsWith("data:")) {
        const base64 = url.slice(url.indexOf(";base64,") + ";base64,".length);
        return toByteArray(base64);
      }
      const response = await fetch(url);
      return new Uint8Array(await response.arrayBuffer());
    };

    bytes()
      .then((data) =>
        (globalThis as any).createImageBitmap(data, (this as any).options),
      )
      .then((bitmap: ImageBitmap) => onLoad?.(bitmap))
      .catch((err: unknown) => {
        onError?.(err);
        this.manager.itemError(url);
      })
      .finally(() => this.manager.itemEnd(url));
  } as typeof ImageBitmapLoader.prototype.load;
}

if (Platform.OS !== "web") {
  FileLoader.prototype.load = function load(
    this: InstanceType<typeof FileLoader>,
    url: string,
    onLoad?: (data: unknown) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ) {
    if (url === undefined) url = "";
    if (this.path !== undefined) url = this.path + url;
    url = this.manager.resolveURL(url);

    const cached = Cache.get(`file:${url}`);
    if (cached !== undefined) {
      this.manager.itemStart(url);
      setTimeout(() => {
        onLoad?.(cached);
        this.manager.itemEnd(url);
      }, 0);
      return cached;
    }

    const responseType = this.responseType;
    this.manager.itemStart(url);

    fetch(url, {
      headers: new Headers(this.requestHeader),
      credentials: this.withCredentials ? "include" : "same-origin",
    })
      .then((response) => {
        if (response.status === 200 || response.status === 0) {
          switch (responseType) {
            case "arraybuffer":
              return response.arrayBuffer();
            case "blob":
              return response.blob();
            case "json":
              return response.json();
            default:
              return response.text();
          }
        }
        throw new Error(
          `fetch for "${response.url}" responded with ${response.status}: ${response.statusText}`,
        );
      })
      .then((data) => {
        Cache.add(`file:${url}`, data);
        onLoad?.(data);
      })
      .catch((err) => {
        onError?.(err);
        this.manager.itemError(url);
      })
      .finally(() => {
        this.manager.itemEnd(url);
      });
  } as typeof FileLoader.prototype.load;
}

export {};
