/** Private adapter choices and validation, shared with the panel without bundling host schemas. */
export const lanPort = { default: 46188, min: 1024, max: 65535 } as const;
export function privateIpv4(value: string): boolean {
  const parts = value.split('.');
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)
  )
    return false;
  const a = Number(parts[0]),
    b = Number(parts[1]);
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
