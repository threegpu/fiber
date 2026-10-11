// Fast Refresh must hook React before any renderer loads. Import first.
import RefreshRuntime from "react-refresh/runtime";

RefreshRuntime.injectIntoGlobalHook(globalThis);
export { RefreshRuntime };
