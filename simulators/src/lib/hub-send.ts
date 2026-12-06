// Which files of a batch the hub sends on one run. A careful hub sends only what scanning says is missing
// (per-file resume). A hub that does not trust that answer sends every file again: that is the "same batch
// twice" fault of the brief, and only this mode makes a second or third copy of a stored sheet really arrive.
export function filesToSend<T extends { sheetRef: string }>(files: readonly T[], missing: readonly string[], resendAll: boolean): T[] {
  if (resendAll) return [...files];
  const want = new Set(missing);
  return files.filter((f) => want.has(f.sheetRef));
}
