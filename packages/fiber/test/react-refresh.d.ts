declare module "react-refresh/runtime" {
  const RefreshRuntime: {
    injectIntoGlobalHook(globalObject: object): void;
    register(type: unknown, id: string): void;
    performReactRefresh(): unknown;
  };
  export default RefreshRuntime;
}
