// Stands in for @react-three/fiber in React tests of our web Canvas. It keeps
// the lifecycle that matters for the output owner: R3F renders the Canvas
// children in its own (non-StrictMode) root, invokes onCreated from a layout
// effect when that root mounts, unmounts the children when the Canvas's
// effects are cleaned up, and keeps the same renderer when it mounts again.
import * as React from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";

export type CanvasProps = Record<string, unknown>;
const State = React.createContext<unknown>(null);
export const fake = { renderer: undefined as unknown };

export function useThree<T>(select: (state: any) => T): T {
  return select(React.useContext(State));
}

function Provider({
  state,
  onCreated,
  children,
}: {
  state: unknown;
  onCreated?: (state: unknown) => void;
  children?: React.ReactNode;
}) {
  React.useLayoutEffect(() => {
    onCreated?.(state);
  }, []);
  return <State.Provider value={state}>{children}</State.Provider>;
}

export function Canvas({
  onCreated,
  children,
}: {
  onCreated?: (state: unknown) => void;
  children?: React.ReactNode;
}) {
  const root = React.useRef<ReactTestRenderer | null>(null);
  const [state] = React.useState(() => ({
    gl: fake.renderer,
    invalidate: () => {},
  }));
  React.useLayoutEffect(() => {
    const tree = (
      <Provider state={state} onCreated={onCreated}>
        {children}
      </Provider>
    );
    if (root.current) root.current.update(tree);
    else root.current = create(tree);
  });
  React.useEffect(
    () => () => {
      root.current?.unmount();
      root.current = null;
    },
    [],
  );
  return null;
}
