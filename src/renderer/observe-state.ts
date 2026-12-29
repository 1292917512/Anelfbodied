/** Listen before reading so a patch delivered during renderer startup is not lost. */
export function observeState<T extends object, Patch = Partial<T>>(
  read: () => Promise<T>,
  subscribe: (change: (patch: Patch) => void) => () => void,
  publish: (state: T) => void,
  fail: (error: unknown) => void,
  merge: (state: T, patch: Patch) => T = (state, patch) => ({ ...state, ...patch }),
) {
  let active = true;
  let latest: T | undefined;
  const pending: Patch[] = [];
  const off = subscribe((patch) => {
    if (!active) return;
    if (!latest) {
      pending.push(patch);
      return;
    }
    latest = merge(latest, patch);
    publish(latest);
  });
  void read()
    .then((snapshot) => {
      if (!active) return;
      latest = pending.reduce<T>(merge, snapshot);
      pending.length = 0;
      publish(latest);
    })
    .catch((error: unknown) => {
      if (active) fail(error);
    });
  return () => {
    active = false;
    off();
  };
}
