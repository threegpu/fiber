import {
  forwardRef,
  type AnchorHTMLAttributes,
  type MouseEventHandler,
} from "react";

// Expo's Slot also forwards onPress. The web link already supplies onClick;
// consume the native alias before it reaches a real HTML anchor.
export const WebAnchor = forwardRef<
  HTMLAnchorElement,
  AnchorHTMLAttributes<HTMLAnchorElement> & {
    onPress?: MouseEventHandler<HTMLAnchorElement>;
  }
>(function WebAnchor({ onPress: _nativePress, ...props }, ref) {
  return <a {...props} ref={ref} />;
});
