import { describe, expect, it } from "vitest";
import { isSignedBy, looksLikeSignature } from "./signature.ts";

// The example from GitHub's own documentation.
const secret = "It's a Secret to Everybody";
const body = Buffer.from("Hello, World!");
const signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

describe("webhook signature", () => {
  it("accepts GitHub's documented example", () => {
    expect(isSignedBy(secret, body, signature)).toBe(true);
  });

  it("refuses a changed body, another secret or a changed signature", () => {
    expect(isSignedBy(secret, Buffer.from("Hello, World?"), signature)).toBe(false);
    expect(isSignedBy("another secret", body, signature)).toBe(false);
    expect(isSignedBy(secret, body, signature.replace("7571", "7572"))).toBe(false);
  });

  it.each(["", "sha256=", "sha256=abc", signature.slice(7), `${signature}00`, `sha1=${"a".repeat(40)}`])(
    "refuses the malformed header %j",
    (header) => {
      expect(looksLikeSignature(header)).toBe(false);
      expect(isSignedBy(secret, body, header)).toBe(false);
    },
  );
});
