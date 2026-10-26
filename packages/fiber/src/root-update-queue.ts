/** R3F configure snapshots its store before awaiting gl. Even a shared renderer
 * cannot stop overlapping snapshots from replacing the resized camera. Keep
 * each native Canvas's configure/render updates in commit order instead. */
export function createRootUpdateQueue<Root>(current: () => Root | null) {
  let tail = Promise.resolve();
  return (root: Root, update: () => Promise<void>): Promise<void> => {
    const pending = tail.then(() => current() === root ? update() : undefined);
    // The caller receives the rejection; a failed update cannot wedge the queue.
    tail = pending.catch(() => {});
    return pending;
  };
}
