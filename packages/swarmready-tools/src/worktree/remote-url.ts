// Check raw input before path normalization and before formatting diagnostics.
// This also covers nested transport URLs and scp-style SSH destinations.
export function hasUserinfo(value: string): boolean {
  return /:\/\/[^/?#]*@/u.test(value) || /(?:^|[\s'"])[^/@\s]+@[^/\s]+:/u.test(value);
}
