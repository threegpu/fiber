import { createContext, createElement, useContext, useEffect, useMemo, useReducer, useRef } from "react";

// ── Types ────────────────────────────────────────────────────────────────────

export type RenderPass = "compute" | "shadow" | "opaque" | "transparent" | "post";

export interface ChannelDeclaration {
  cpu?: string;
  node?: string;
  required?: boolean;
}

export interface ConsumeDeclaration {
  optional?: boolean;
  from?: string;
}

export interface PluginConfig {
  name: string;
  provides: Record<string, ChannelDeclaration>;
  consumes?: Record<string, ConsumeDeclaration | boolean>;
  renderPass?: RenderPass;
  renderOrder?: number;
}

export interface ChannelValue {
  cpu?: (...args: unknown[]) => unknown;
  node?: unknown;
}

export interface PluginDef<T extends Record<string, ChannelValue> = Record<string, ChannelValue>> {
  readonly name: string;
  readonly provides: Record<string, ChannelDeclaration>;
  readonly consumes: Record<string, ConsumeDeclaration>;
  readonly renderPass?: RenderPass;
  readonly renderOrder: number;
  bind(values: T): PluginInstance<T>;
}

export interface PluginInstance<T extends Record<string, ChannelValue> = Record<string, ChannelValue>> {
  readonly def: PluginDef<T>;
  readonly values: T;
}

// ── definePlugin ─────────────────────────────────────────────────────────────

export function definePlugin<T extends Record<string, ChannelValue>>(
  config: PluginConfig,
): PluginDef<T> {
  const consumes: Record<string, ConsumeDeclaration> = {};
  if (config.consumes) {
    for (const [token, decl] of Object.entries(config.consumes)) {
      consumes[token] = typeof decl === "boolean" ? { optional: !decl } : decl;
    }
  }

  const def: PluginDef<T> = {
    name: config.name,
    provides: config.provides,
    consumes,
    renderPass: config.renderPass,
    renderOrder: config.renderOrder ?? 0,
    bind(values: T): PluginInstance<T> {
      return { def, values };
    },
  };
  return def;
}

// ── PluginRegistry ───────────────────────────────────────────────────────────

interface RegisteredPlugin {
  instance: PluginInstance;
  version: number;
}

export interface ResolvedChannel {
  cpu?: (...args: unknown[]) => unknown;
  node?: unknown;
  provider: string;
  version: number;
}

export class PluginRegistry {
  private plugins = new Map<string, RegisteredPlugin>();
  private channels = new Map<string, { provider: string; version: number }>();
  private version = 0;
  private listeners = new Set<() => void>();

  register(instance: PluginInstance): void {
    const name = instance.def.name;

    const existing = this.plugins.get(name);
    if (existing) {
      throw new Error(
        `Plugin "${name}" is already registered. Unregister it before registering again.`,
      );
    }

    for (const token of Object.keys(instance.def.provides)) {
      const ch = this.channels.get(token);
      if (ch) {
        throw new Error(
          `Plugin "${name}" provides "${token}" but "${ch.provider}" already provides it. ` +
            `Two providers of one token in the same registry is not allowed.`,
        );
      }
    }

    this.version++;

    for (const token of Object.keys(instance.def.provides)) {
      this.channels.set(token, { provider: name, version: this.version });
    }

    this.plugins.set(name, { instance, version: this.version });
    this.notify();
  }

  unregister(instance: PluginInstance): void {
    const name = instance.def.name;
    const registered = this.plugins.get(name);
    if (!registered || registered.instance !== instance) return;

    this.plugins.delete(name);

    for (const token of Object.keys(instance.def.provides)) {
      const ch = this.channels.get(token);
      if (ch && ch.provider === name) {
        this.channels.delete(token);
      }
    }

    this.version++;
    this.notify();
  }

  resolve(token: string, opts?: { from?: string; required?: boolean }): ResolvedChannel | null {
    if (opts?.from) {
      const pinned = this.plugins.get(opts.from);
      if (!pinned) {
        if (opts.required) {
          throw new Error(
            `Required channel "${token}" pinned to "${opts.from}" but that plugin is not registered.`,
          );
        }
        return null;
      }
      const values = pinned.instance.values[token] as ChannelValue | undefined;
      if (!values) {
        if (opts.required) {
          throw new Error(
            `Plugin "${opts.from}" is registered but does not provide "${token}".`,
          );
        }
        return null;
      }
      return {
        cpu: values.cpu,
        node: values.node,
        provider: opts.from,
        version: pinned.version,
      };
    }

    const channelInfo = this.channels.get(token);
    if (!channelInfo) {
      if (opts?.required) {
        throw new Error(
          `Required channel "${token}" has no provider. Mount a plugin that provides it.`,
        );
      }
      return null;
    }

    const plugin = this.plugins.get(channelInfo.provider);
    if (!plugin) return null;

    const values = plugin.instance.values[token] as ChannelValue | undefined;
    if (!values) return null;

    return {
      cpu: values.cpu,
      node: values.node,
      provider: channelInfo.provider,
      version: channelInfo.version,
    };
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

// ── React integration ────────────────────────────────────────────────────────

const PluginRegistryContext = createContext<PluginRegistry | null>(null);

function useRegistry(): PluginRegistry {
  const registry = useContext(PluginRegistryContext);
  if (!registry) {
    throw new Error("useChannel must be used inside a <PluginScope>.");
  }
  return registry;
}

/**
 * The registry if one is in scope, else null — never throws. A capability
 * uses this to provide its channel only when composed inside a <PluginScope>,
 * so the same component still renders standalone (no scope, no registration).
 */
export function useOptionalRegistry(): PluginRegistry | null {
  return useContext(PluginRegistryContext);
}

export interface PluginScopeProps {
  children: React.ReactNode;
}

export function PluginScope({ children }: PluginScopeProps) {
  const registry = useMemo(() => new PluginRegistry(), []);
  return createElement(PluginRegistryContext.Provider, { value: registry }, children);
}

export interface PluginProps {
  def: PluginDef;
  values: Record<string, ChannelValue>;
}

export function Plugin({ def, values }: PluginProps) {
  const registry = useRegistry();
  const instanceRef = useRef<PluginInstance | null>(null);
  const stableValues = useStableValues(values);

  useEffect(() => {
    const instance = def.bind(stableValues);
    instanceRef.current = instance;
    registry.register(instance);
    return () => {
      registry.unregister(instance);
      instanceRef.current = null;
    };
  }, [registry, def, stableValues]);

  return null;
}

function useStableValues(
  values: Record<string, ChannelValue>,
): Record<string, ChannelValue> {
  const ref = useRef(values);
  if (ref.current !== values && !shallowEqualChannels(ref.current, values)) {
    ref.current = values;
  }
  return ref.current;
}

function shallowEqualChannels(
  a: Record<string, ChannelValue>,
  b: Record<string, ChannelValue>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    const va = a[key];
    const vb = b[key];
    if (!vb || va.cpu !== vb.cpu || va.node !== vb.node) return false;
  }
  return true;
}

export interface UseChannelOptions {
  from?: string;
  required?: boolean;
}

export function useChannel(
  token: string,
  opts?: UseChannelOptions,
): ResolvedChannel | null {
  const registry = useRegistry();
  const [, forceRender] = useReducer((x: number) => x + 1, 0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const resolvedRef = useRef<ResolvedChannel | null>(null);
  const versionRef = useRef(-1);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const currentVersion = registry.getVersion();
  if (currentVersion !== versionRef.current || token !== tokenRef.current) {
    versionRef.current = currentVersion;
    resolvedRef.current = registry.resolve(token, optsRef.current ?? undefined);
  }

  useEffect(() => {
    const check = () => {
      // Never pass required inside the subscriber — a required throw here
      // halts the notification loop. Required errors surface at render time.
      const subOpts = optsRef.current
        ? { from: optsRef.current.from }
        : undefined;
      const next = registry.resolve(tokenRef.current, subOpts);
      const prev = resolvedRef.current;
      if (
        next?.version !== prev?.version ||
        next?.provider !== prev?.provider ||
        next?.cpu !== prev?.cpu
      ) {
        resolvedRef.current = next;
        versionRef.current = registry.getVersion();
        forceRender();
      }
    };
    const unsub = registry.subscribe(check);
    check();
    return unsub;
  }, [registry, token, opts?.from]);

  return resolvedRef.current;
}
