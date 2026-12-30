import { containsMcpCredential } from '../../shared/mcp-configuration';

/** Shared by the settings form and host. Invalid input must not throw during validation. */
export function validChannelAddress(value: string): boolean {
  if (!/^https?:\/\/[^/\\\s]/i.test(value) || /[?#\\\s]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
      !containsMcpCredential(url.pathname)
    );
  } catch {
    return false;
  }
}
