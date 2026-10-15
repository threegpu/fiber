import { useSafeAreaInsets } from "react-native-safe-area-context";

// Windows narrower than this get the phone layout: the control panel starts
// collapsed.
export const PHONE_WIDTH = 600;

// The performance HUD sits bottom-left at every width, this far above the bottom
// inset. That is clear of the control panel (docked right), of the nav bar and
// status bar, of the info boxes scenes pin top-left, and of the control rows
// some scenes pin to the bottom (drei chips, voxel toolbar), which reach about
// 80pt up.
export const HUD_BOTTOM_CLEARANCE = 96;

// How far down an overlay anchored to the top must start to clear the system
// bars. On iOS the stack header is transparent (see app/_layout.tsx), so
// content runs under the status bar and the nav bar: the safe-area inset plus
// the standard 44pt nav bar. Elsewhere the header is opaque and content
// already starts below it.
export function useTopClearance(): number {
  const { top } = useSafeAreaInsets();
  return process.env.EXPO_OS === "ios" ? top + 44 : 0;
}
