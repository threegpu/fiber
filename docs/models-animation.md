# Models, assets and animation

Place an animated glTF model in your scene using `Model`. It handles loading, instance cloning, optional size normalization and grounding.

## Start with the model lab

Open the [model scene](/model) to change size, grounding and animation. The [character motion scene](/motion) provides another animation example. These are capability labs; the [first scene](/examples/first-scene) is the guided starting point.

## Load a model

```tsx
import { Suspense } from "react";
import { Canvas, Model } from "@threegpu/fiber";

export function Character({ src }: { src: string | number | { uri: string } }) {
  return (
    <Canvas camera={{ position: [0, 1.5, 4], fov: 50 }}>
      <ambientLight intensity={1} />
      <directionalLight position={[4, 6, 3]} intensity={3} />
      <Suspense fallback={null}>
        <Model src={src} size={2} grounded animation />
      </Suspense>
    </Canvas>
  );
}
```

Supply your own asset. On native, a Metro asset such as `require("./character.glb")` is supported. URL strings and `{ uri }` sources are also accepted. Remote URLs need network access and, on web, permission from the asset host to load them.

## Size and placement

`size={2}` normalizes the largest model dimension to two scene units. `grounded` places the lowest point at local zero. Standard group props such as `position` and `rotation` place the result in your scene.

The component clones each instance, including skeleton bindings, so multiple characters can use the same loaded asset.

## Play an animation

`animation={true}` plays the first clip. `animation="Walk"` selects a named clip when that name exists in the asset. The model lab's Fox asset includes `Run`, `Walk` and `Survey`; your asset can have different names.

For more control, load with `useGLTF(src)` and pass its `animations` to `useAnimations`. The returned `actions` let you play, stop and blend clips. See the [animation helper source](../packages/fiber/src/animations.ts) for its exact lifetime and signatures.

## Configure Metro and native modules

Use `withThreeFiber` in Metro to resolve Three.js and register asset extensions. Compressed models and textures also involve native decoders. Follow [platform setup](/docs/platform#metro-and-assets), then test the actual files on your target device.

## Continue

Read the [core API](/docs/fiber-api#models-and-textures), or explore [world capabilities](/docs/worlds).
