/** Vite plugin that makes @threegpu/fiber work in `vite dev` and `vite build`. The app must install react-native-web. */
export function threeFiber(): { name: string; config(config: any): any };
