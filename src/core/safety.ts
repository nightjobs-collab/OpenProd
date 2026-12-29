// A short code from the fingerprints of both ends of a direct connection.
// Both computers see the same two fingerprints, so they show the same code.

export function fingerprintOf(sdp: string): string {
  const line = sdp.split(/\r?\n/).find((l) => /^a=fingerprint:/i.test(l));
  if (!line) return "";
  return line.replace(/^a=fingerprint:/i, "").trim().toUpperCase();
}

export async function safetyCode(a: string, b: string): Promise<string> {
  if (!a || !b) return "";
  const text = "openprod-safety:" + [a, b].sort().join("|");
  const bytes = new TextEncoder().encode(text);
  let digest: Uint8Array;
  try {
    digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  } catch {
    return "";
  }
  // Six bytes fit exactly in a JavaScript number and give nine decimal digits.
  let n = 0;
  for (let i = 0; i < 6; i++) n = n * 256 + digest[i];
  const s = String(n % 1e9).padStart(9, "0");
  return `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6)}`;
}
