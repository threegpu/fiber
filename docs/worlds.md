# Worlds, lighting and motion

Build a world by adding capabilities to a shared Canvas. Start with a small scene, then add one system at a time.

## Terrain

The [chunked terrain scene](/world) streams a heightfield around the viewpoint. The [heightfield lab](/heightfield) isolates the terrain surface.

Import terrain APIs from `@threegpu/fiber/terrain`. A height provider supplies elevations; terrain constructs the visible surface. Inspect the [terrain types and implementation](../packages/fiber/src/terrain.tsx) before choosing a provider or chunk configuration.

## Ocean

The [spectral ocean scene](/ocean) shows waves, foam and lighting. `Ocean` comes from `@threegpu/fiber/ocean`; the simpler water surface lives in `@threegpu/fiber/water`.

These are different components with different costs. Begin with the scene's existing quality controls and choose settings on the actual device. The [ocean source and props](../packages/fiber/src/ocean.tsx) define the available settings.

## GPU grass

The [GPU grass scene](/gpu-grass) demonstrates compute-driven culling and indirect drawing. Import `GPUGrass` from `@threegpu/fiber/gpu-grass`.

Grass needs placement and scene configuration. Reuse the lab's working composition before changing density and distance. See the [grass component and types](../packages/fiber/src/gpu-grass.tsx).

## Sky and lighting

The [atmospheric sky scene](/sky) exposes the sun, atmosphere and clouds. `Sky` comes from the root `@threegpu/fiber` package. The scene demonstrates how its environment lighting and direct lights work together.

An environment illuminates reflective surfaces; a visible background alone is not a substitute for scene lighting. See [Sky props](../packages/fiber/src/sky.tsx) and [Environment](../packages/fiber/src/environment.ts).

## Motion

The [character motion scene](/motion) demonstrates animation. Read [Models, assets and animation](/docs/models-animation) to start with a single character before composing it into a world.

## Compose and measure

The lab scenes isolate capabilities. A game combines rendering with application state, input, physics and asset management. ThreeGPU provides rendering and scene components; each project still designs its gameplay and device budgets.

Add one capability, measure the result, then add the next. Reduce pixel ratio, scene detail or effect quality where needed. Keep expensive data generation outside the frame loop. A smooth desktop result does not establish a phone frame rate.

Continue with the [core API](/docs/fiber-api#world-capabilities) and [platform checks](/docs/platform#check-your-target).
