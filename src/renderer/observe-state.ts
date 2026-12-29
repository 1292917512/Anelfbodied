/** Listen before reading so a patch delivered during renderer startup is not lost. */
export function observeState<T extends object>(
  read: () => Promise<T>,
  subscribe: (change: (patch: Partial<T>) => void) => () => void,
  publish: (state: T) => void,
  fail: (error: unknown) => void,
) {
  let active = true;
  let latest: T | undefined;
  let pending: Partial<T> = {};
  const off = subscribe((patch) => {
    if (!active) return;
    if (!latest) {
      Object.assign(pending, patch);
      return;
    }
    latest = { ...latest, ...patch };
    publish(latest);
  });
  void read()
    .then((snapshot) => {
      if (!active) return;
      latest = { ...snapshot, ...pending };
      pending = {};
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
