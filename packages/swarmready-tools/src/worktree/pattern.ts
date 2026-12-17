// Match full paths or refs. A star spans slashes as well as other characters.
export function matches(pattern: string, ref: string): boolean {
  const pieces = pattern.split("*");
  const prefix = pieces.shift() ?? "";
  if (!ref.startsWith(prefix)) return false;
  if (!pieces.length) return ref === prefix;
  const suffix = pieces.pop() ?? "";
  let offset = prefix.length;
  for (const piece of pieces) {
    const index = ref.indexOf(piece, offset);
    if (index < 0) return false;
    offset = index + piece.length;
  }
  return ref.endsWith(suffix) && offset <= ref.length - suffix.length;
}
