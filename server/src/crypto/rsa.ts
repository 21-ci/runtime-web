// RS256 signing with WebCrypto only: the rt-hosted bundle has no node:crypto createSign/createPrivateKey.

const RSA_OID_ALG = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

function derLen(n: number): number[] {
  if (n < 0x80) return [n];
  const b: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.unshift(v & 0xff);
  return [0x80 | b.length, ...b];
}

const tlv = (tag: number, body: Uint8Array | number[]): Uint8Array => {
  const len = derLen(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
};

/** Imports a PKCS#8 ("PRIVATE KEY") or PKCS#1 ("RSA PRIVATE KEY", what GitHub issues) PEM as an RS256 signing key. Throws on anything else. */
export async function importRs256Key(pem: string): Promise<CryptoKey> {
  const m = /^-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (?:RSA )?PRIVATE KEY-----\s*$/.exec(pem.trim());
  if (!m) throw new Error("not a PEM private key");
  const raw = Uint8Array.from(atob((m[2] ?? "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const pkcs8 = m[1] ? tlv(0x30, [...tlv(0x02, [0]), ...RSA_OID_ALG, ...tlv(0x04, raw)]) : raw;
  return crypto.subtle.importKey("pkcs8", pkcs8 as Uint8Array<ArrayBuffer>, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

export async function signRs256(pem: string, data: Uint8Array): Promise<Uint8Array> {
  const key = await importRs256Key(pem);
  return new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, data as Uint8Array<ArrayBuffer>));
}
