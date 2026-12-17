const MRZ_LINE = /^[A-Z0-9<]{28,44}$/;

export function bytesToLatin1(bytes: Uint8Array): string {
  let text = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    text += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return text.replace(/\u0000+$/g, "");
}

export function payloadFromRead(result: { text?: string; bytes?: Uint8Array }): string {
  const fromBytes = result.bytes?.length ? bytesToLatin1(result.bytes) : "";
  const text = result.text ?? "";
  if (fromBytes.includes("@") || fromBytes.includes("ANSI") || fromBytes.includes("\x1e") || fromBytes.includes("DAQ")) return fromBytes;
  if (fromBytes.length >= text.length && fromBytes.replace(/\s/g, "")) return fromBytes;
  return text;
}

export function looksLikeMilitary(payload: string): boolean {
  const text = payload.replace(/^\uFEFF/, "").replace(/^\s+/, "");
  return text.startsWith("USMIL") || text.startsWith("MIL^");
}

export function extractMrz(raw: string): string | null {
  const lines = raw
    .toUpperCase()
    .split(/\r?\n/)
    .map((line) => line.replace(/[^A-Z0-9<]/g, ""))
    .filter((line) => MRZ_LINE.test(line));
  if (lines.length >= 2) {
    const pick = (length: number, count: number) => {
      const matching = lines.filter((line) => line.length === length);
      return matching.length >= count ? matching.slice(0, count).join("\n") : null;
    };
    return pick(44, 2) ?? pick(36, 2) ?? pick(30, 3) ?? lines.slice(0, 3).join("\n");
  }
  const compact = raw.toUpperCase().replace(/[^A-Z0-9<]/g, "");
  if (compact.length === 88 || compact.length === 72) {
    const half = compact.length / 2;
    return `${compact.slice(0, half)}\n${compact.slice(half)}`;
  }
  if (compact.length === 90) return `${compact.slice(0, 30)}\n${compact.slice(30, 60)}\n${compact.slice(60)}`;
  return null;
}

export function extractScanText(raw: string): string | null {
  const mrz = extractMrz(raw);
  if (mrz) return mrz;
  if (/ANSI|DAQ|DCS|USMIL|MEXINE|MIL\^/.test(raw)) return raw;
  return null;
}

export function discardPixels(pixels: { fill: (value: number) => void } | null | undefined): void {
  pixels?.fill(0);
}
