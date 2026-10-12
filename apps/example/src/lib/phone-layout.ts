// Windows narrower than this get the phone layout: the control panel starts
// collapsed and the performance HUD moves to the left, clear of the panel.
export const PHONE_WIDTH = 600;

// On iOS the stack header is transparent (see app/_layout.tsx), so a screen's
// content starts under the nav bar. Overlays anchored to the top clear it by
// this much, on top of the safe-area inset: the standard iOS nav bar height.
// Elsewhere the header is opaque and content already starts below it.
export const HEADER_OVERLAP = process.env.EXPO_OS === "ios" ? 44 : 0;
