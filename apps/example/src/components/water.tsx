import {
  Water as FiberWater,
  type WaterProps as FiberWaterProps,
} from "@react-native-three/fiber/water";

// Graduated to the library. The library ships no texture assets, so this app
// shim binds our waternormals.jpg and keeps every scene's <Water> call as-is.
export type WaterProps = Omit<FiberWaterProps, "waterNormals">;

export function Water(props: WaterProps) {
  return (
    <FiberWater waterNormals={require("../assets/waternormals.jpg")} {...props} />
  );
}
