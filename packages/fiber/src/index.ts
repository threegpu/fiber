export { Canvas, type CanvasProps, type PauseOffscreenOptions } from "./Canvas";
export { makeWebGPURenderer, type RendererOptions } from "./make-renderer";
export { CanvasShim } from "./canvas-shim";
export { resolveAsset, useGLTF, type AssetSource } from "./loaders";
export { Model, type ModelProps } from "./model";
export {
  Environment,
  useEnvironment,
  type EnvironmentProps,
} from "./environment";
export { Effects, type EffectsProps } from "./effects";
export { Sky, type SkyProps } from "./sky";
export { useAnimations, type AnimationsApi } from "./animations";
export { useTexture } from "./texture";
export { Text, type TextProps, type FontSource, type BmFontData } from "./text";
export { silenceDeprecatedThreeWarnings } from "./warnings";
export { MorphPoints, type MorphPointsProps } from "./morph-points";
export {
  definePlugin,
  PluginRegistry,
  PluginScope,
  Plugin,
  useChannel,
  type PluginDef,
  type PluginInstance,
  type PluginConfig,
  type ChannelDeclaration,
  type ChannelValue,
  type ConsumeDeclaration,
  type ResolvedChannel,
  type RenderPass,
  type PluginScopeProps,
  type PluginProps,
  type UseChannelOptions,
} from "./plugin";

export {
  useCanvasOverlay,
  type CanvasOverlay,
  type CanvasOverlayPass,
  type CanvasOverlayContext,
  type CanvasOverlayInput,
  type CanvasOverlayImage,
  type CanvasOverlaySize,
} from "./canvas-overlay";
