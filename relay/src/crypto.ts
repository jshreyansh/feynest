/** WebCrypto helpers. They run the same in Cloudflare Workers and in Node 20+. */

export function b64urlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (const b of view) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function sha256b64url(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return b64urlEncode(await crypto.subtle.digest("SHA-256", bytes));
}

/** An id: the SHA-256 of a key's SPKI bytes, base64url (43 characters). */
export async function idForKey(spki: Uint8Array): Promise<string> {
  return sha256b64url(spki);
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Checks a raw r||s ECDSA P-256 SHA-256 signature by an SPKI public key. */
export async function verifyP256(spki: Uint8Array, signature: Uint8Array, message: string): Promise<boolean> {
  if (signature.length !== 64 || spki.length < 80 || spki.length > 120) return false;
  try {
    const key = await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}
