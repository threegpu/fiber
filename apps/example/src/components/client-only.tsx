import { useEffect, useState, type ReactNode } from "react";
import { Platform } from "react-native";

/** Keep server HTML and the first web render identical; native mounts immediately. */
export function ClientOnly({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return Platform.OS !== "web" || mounted ? children : fallback;
}
