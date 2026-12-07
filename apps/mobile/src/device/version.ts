/** The server compares version codes (HANDHELD-API.md). Same scheme as its releases: 2.4.1 -> 20401. */
export function versionCodeOf(name: string): number {
  const [major = 0, minor = 0, patch = 0] = name.split('.').map((n) => parseInt(n, 10) || 0);
  return major * 10000 + minor * 100 + patch;
}
