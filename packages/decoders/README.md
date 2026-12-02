# @threegpu/decoders

Native KTX2 / Basis Universal texture transcoder for `@threegpu/fiber` on React Native (iOS and Android), built with [Nitro Modules](https://nitro.margelo.com/) and `basis_universal` C++.

Hermes does not support WebAssembly, so compressed glTF textures (KTX2 ETC1S / UASTC, with or without zstd supercompression) cannot use three.js's browser WASM transcoder on native. `@threegpu/decoders` provides a synchronous C++ JSI/Nitro HybridObject consumed automatically by `@threegpu/fiber`'s native loader path.

## Usage

Install alongside `@threegpu/fiber` and `react-native-nitro-modules`, then rebuild your native iOS/Android app:

```tsx
import { Canvas, Model } from "@threegpu/fiber";

// Models with KTX2 textures automatically route through @threegpu/decoders on native.
export function Scene() {
  return (
    <Canvas>
      <Model src={require("./asset.glb")} />
    </Canvas>
  );
}
```

Direct API:

```ts
import { getThreeDecoders } from "@threegpu/decoders";

const decoders = getThreeDecoders();
const result = decoders.transcodeKTX2ToRGBA(arrayBuffer);
```

## Current implementation notes

- Transcodes KTX2 levels to uncompressed RGBA8 (`cTFRGBA32`). `@threegpu/fiber` uploads level 0 as a `DataTexture` and lets WebGPU generate mipmaps (see [docs/friction-catalog.md](https://github.com/threegpu/fiber/blob/main/docs/friction-catalog.md) #25).
- Native GPU-compressed target formats (ASTC/BC7) and level-0-only transcoding are tracked in [docs/gpu-audit-verdict.md](https://github.com/threegpu/fiber/blob/main/docs/gpu-audit-verdict.md).

## License

MIT. Copyright Scalable Technology, Inc. Provided as-is with no support SLA. See [LICENSE](LICENSE) and [SUPPORT.md](https://github.com/threegpu/fiber/blob/main/SUPPORT.md).
