// The browser asks before leaving only while a take is being captured or saved, or after a failed save.
export function shouldGuardClose(recording: boolean, saveFailed: boolean): boolean {
  return recording || saveFailed;
}
