import { timingSafeEqual } from 'node:crypto';

/** Each direct address owns its MCP sessions. Replacing it immediately invalidates that set. */
export class McpLink {
  constructor(readonly sessionsChanged: (count: number) => void = () => {}) {}
  private path?: Buffer;
  private listeners = new Set<() => void>();
  authorize(raw: string) {
    if (!this.path || raw.length !== this.path.length) return false;
    const actual = Buffer.from(raw);
    return actual.length === this.path.length && timingSafeEqual(actual, this.path);
  }
  replace(path?: string) {
    this.path = path ? Buffer.from(path) : undefined;
    for (const reset of this.listeners) reset();
  }
  onReplace(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
