import "./polyfills";

import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AnimationMixer,
  type AnimationAction,
  type AnimationClip,
  type Object3D,
} from "three/webgpu";

/** Return type of `useAnimations`: clips, mixer, bound actions, and a ref. */
export interface AnimationsApi<T extends AnimationClip> {
  /** Attach to the animated object when no `root` was passed. */
  ref: RefObject<Object3D | null>;
  clips: T[];
  mixer: AnimationMixer;
  /** Clip name -> action. Bound in a layout effect; read from effects/handlers. */
  actions: Record<T["name"], AnimationAction | null>;
  names: T["name"][];
}

/**
 * Drive GLTF animations, drei-`useAnimations`-shaped so the eventual
 * drei-on-native swap is a drop-in:
 *
 *   const { scene, animations } = useGLTF(require("../assets/fox.glb"));
 *   const { actions } = useAnimations(animations, scene);
 *   useEffect(() => void actions.Run?.reset().play(), [actions]);
 *   ...
 *   <primitive object={scene} />
 *
 * The mixer is stepped from useFrame, so animation advances on the same
 * render loop as everything else. Pass the root object (or a ref, or use the
 * returned `ref`); actions bind to it on mount and are ready by the time
 * consumer effects run.
 */
export function useAnimations<T extends AnimationClip>(
  clips: T[],
  root?: Object3D | RefObject<Object3D | null>,
): AnimationsApi<T> {
  const fallbackRef = useRef<Object3D>(null);
  const ref: RefObject<Object3D | null> = useMemo(
    () =>
      root === undefined ? fallbackRef : "current" in root ? root : { current: root },
    [root],
  );

  const mixer = useMemo(
    () => new AnimationMixer(undefined as unknown as Object3D),
    [],
  );

  const api = useMemo<AnimationsApi<T>>(() => {
    const actions = {} as AnimationsApi<T>["actions"];
    for (const clip of clips) actions[clip.name as T["name"]] = null;
    return { ref, clips, mixer, actions, names: clips.map((c) => c.name) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, mixer]);

  useLayoutEffect(() => {
    const target = ref.current;
    if (!target) return;
    for (const clip of clips) {
      api.actions[clip.name as T["name"]] = mixer.clipAction(clip, target);
    }
    return () => {
      mixer.stopAllAction();
      for (const clip of clips) {
        api.actions[clip.name as T["name"]] = null;
        mixer.uncacheClip(clip);
      }
      mixer.uncacheRoot(target);
    };
  }, [api, clips, mixer, ref]);

  useFrame((_state, delta) => mixer.update(delta));

  return api;
}
