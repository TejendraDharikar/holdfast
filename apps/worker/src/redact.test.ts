import { describe, expect, it } from "vitest";
import { createRedactor } from "./redact.ts";

describe("createRedactor", () => {
  it("hides every occurrence of a secret", () => {
    const redact = createRedactor({ API_KEY: "sk-12345" });
    expect(redact("key sk-12345, again sk-12345")).toBe("key [redacted], again [redacted]");
  });

  it("hides a database password that is printed on its own", () => {
    const redact = createRedactor({ DATABASE_URL: "postgres://me:p%40ssword@db:5432/app" });
    expect(redact("connect postgres://me:p%40ssword@db:5432/app")).toBe("connect [redacted]");
    expect(redact("auth failed for p%40ssword")).toBe("auth failed for [redacted]");
    expect(redact("auth failed for p@ssword")).toBe("auth failed for [redacted]");
  });

  it("hides each line of a multi-line secret", () => {
    const redact = createRedactor({ KEY: "-----BEGIN-----\nabcdefgh\n-----END-----" });
    expect(redact("abcdefgh")).toBe("[redacted]");
  });

  it("hides the longer of two overlapping secrets completely", () => {
    const redact = createRedactor({ A: "secret", B: "secret-and-more" });
    expect(redact("secret-and-more")).toBe("[redacted]");
  });

  it("treats special characters as plain text", () => {
    expect(createRedactor({ A: "a.c$&(x" })("abc$&(x a.c$&(x")).toBe("abc$&(x [redacted]");
  });

  it("leaves short everyday values readable", () => {
    const redact = createRedactor({ PORT: "3000", DEBUG: "true", EMPTY: "" });
    expect(redact("true: listening on 3000")).toBe("true: listening on 3000");
  });
});
