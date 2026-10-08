declare module "react-refresh/runtime" {
  const RefreshRuntime: {
    injectIntoGlobalHook(globalObject: object): void;
  };
  export default RefreshRuntime;
}
