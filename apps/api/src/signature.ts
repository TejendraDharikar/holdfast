import { createHmac, timingSafeEqual } from "node:crypto";

const HEADER = /^sha256=([0-9a-f]{64})$/;

export function looksLikeSignature(header: string | undefined): header is string {
  return header !== undefined && HEADER.test(header);
}

/**
 * Checks that GitHub sent these exact bytes. The body must not be parsed first: turning JSON
 * into an object and back can change spacing, and then the signature no longer matches.
 */
export function isSignedBy(secret: string, body: Buffer, header: string): boolean {
  const given = HEADER.exec(header)?.[1];
  if (given === undefined) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  // A normal comparison stops at the first difference, and its timing would leak the signature.
  return timingSafeEqual(expected, Buffer.from(given, "hex"));
}
