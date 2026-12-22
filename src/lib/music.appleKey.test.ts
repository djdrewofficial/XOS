import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { normalizeApplePrivateKey } from "./music.ts";

/** Ephemeral P-256 PKCS#8 PEM — never a real Apple Music key. */
function ephemeralP8(): string {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return privateKey;
}

function assertSignable(pem: string): void {
  const signer = createSign("SHA256");
  signer.update("apple-music-jwt-signing-input");
  signer.end();
  const sig = signer.sign({ key: pem, dsaEncoding: "ieee-p1363" });
  assert.ok(Buffer.isBuffer(sig));
  assert.ok(sig.length > 0);
}

describe("normalizeApplePrivateKey", () => {
  it("standard multiline .p8 signs with createSign", () => {
    const p8 = ephemeralP8();
    const normalized = normalizeApplePrivateKey(p8);
    assert.match(normalized, /^-----BEGIN PRIVATE KEY-----\n/);
    assert.match(normalized, /\n-----END PRIVATE KEY-----\n$/);
    assertSignable(normalized);
  });

  it("single-line with literal \\n signs", () => {
    const p8 = ephemeralP8();
    const singleLine = p8.trimEnd().replace(/\n/g, "\\n");
    const normalized = normalizeApplePrivateKey(singleLine);
    assertSignable(normalized);
  });

  it("single-line with spaces instead of newlines (Netlify paste) signs", () => {
    const p8 = ephemeralP8();
    const spaced = p8.trimEnd().replace(/\n/g, " ");
    // Confirm the broken form fails OpenSSL before we normalize.
    assert.throws(() => assertSignable(spaced));
    const normalized = normalizeApplePrivateKey(spaced);
    assertSignable(normalized);
  });

  it("wrapped in double quotes signs", () => {
    const p8 = ephemeralP8();
    const quoted = `"${p8.trimEnd().replace(/\n/g, "\\n")}"`;
    const normalized = normalizeApplePrivateKey(quoted);
    assertSignable(normalized);
  });

  it("\\r\\n line endings sign", () => {
    const p8 = ephemeralP8();
    const crlf = p8.replace(/\n/g, "\r\n");
    const normalized = normalizeApplePrivateKey(crlf);
    assertSignable(normalized);
  });

  it("base64-encoded .p8 signs", () => {
    const p8 = ephemeralP8();
    const b64 = Buffer.from(p8, "utf8").toString("base64");
    const normalized = normalizeApplePrivateKey(b64);
    assertSignable(normalized);
  });
});
