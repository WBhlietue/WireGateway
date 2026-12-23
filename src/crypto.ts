const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Prefixed random id, e.g. pay_3f9a... */
export function newId(prefix: string, bytes = 12): string {
  return `${prefix}_${randomHex(bytes)}`;
}

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(input)));
}

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", k, enc.encode(message)));
}

/** Constant-time string comparison (length leak only). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify a wire.mn `WirePayment-Signature: t=<unix>,v1=<hex>` header.
 * v1 = hex(HMAC_SHA256(secret, `${t}.${rawBody}`)). Several v1 values are accepted (secret rotation).
 */
export async function verifyWireSignature(
  header: string | null,
  rawBody: string,
  secret: string,
  toleranceSec = 300,
  now = Math.floor(Date.now() / 1000),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!header) return { ok: false, reason: "missing_signature" };
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t") t = Number(v);
    else if (k === "v1" && v) sigs.push(v.toLowerCase());
  }
  if (t === null || !Number.isFinite(t) || sigs.length === 0) return { ok: false, reason: "malformed_signature" };
  if (Math.abs(now - t) > toleranceSec) return { ok: false, reason: "timestamp_out_of_tolerance" };
  const expected = await hmacSha256Hex(secret, `${t}.${rawBody}`);
  return sigs.some((s) => safeEqual(s, expected)) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}
