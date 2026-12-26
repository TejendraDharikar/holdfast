import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { RequestHandler, Response } from "express";

const COOKIE = "holdfast_session";
const LIFETIME_MS = 7 * 24 * 60 * 60_000;
const WRONG_PASSWORD_DELAY_MS = 500;

/**
 * One password, one user. The cookie holds only an expiry time and a signature, so there are no
 * sessions to store, and changing the password signs out every browser.
 */
export class Sessions {
  private readonly password: string;
  private readonly key: Buffer;
  private readonly now: () => Date;

  constructor(options: { password: string; secret: string; now: () => Date }) {
    this.password = options.password;
    this.key = createHmac("sha256", options.secret)
      .update(`dashboard session ${options.password}`)
      .digest();
    this.now = options.now;
  }

  signIn: RequestHandler = async (request, response) => {
    const given: unknown = request.body?.password;
    if (typeof given !== "string" || !sameText(given, this.password)) {
      // Slows guessing down. What really stops it is that main.ts requires a long password.
      await setTimeout(WRONG_PASSWORD_DELAY_MS);
      response.status(401).json({ error: "That password is not right" });
      return;
    }
    const expires = String(this.now().getTime() + LIFETIME_MS);
    this.setCookie(response, `${expires}.${this.sign(expires)}`, LIFETIME_MS);
    response.status(204).end();
  };

  signOut: RequestHandler = (_request, response) => {
    this.setCookie(response, "", 0);
    response.status(204).end();
  };

  require: RequestHandler = (request, response, next) => {
    if (this.isValid(readCookie(request.get("cookie")))) next();
    else response.status(401).json({ error: "Sign in first" });
  };

  private isValid(token: string | undefined): boolean {
    const [expires, signature] = token?.split(".") ?? [];
    if (!expires || !signature || !sameText(signature, this.sign(expires))) return false;
    return Number(expires) > this.now().getTime();
  }

  private sign(expires: string): string {
    return createHmac("sha256", this.key).update(expires).digest("base64url");
  }

  private setCookie(response: Response, value: string, maxAge: number): void {
    response.cookie(COOKIE, value, {
      httpOnly: true, // scripts can't read it
      sameSite: "strict",
      secure: response.req.get("x-forwarded-proto") === "https",
      path: "/",
      maxAge,
    });
  }
}

/**
 * Refuses changes that another website tries to make in a signed-in browser. A page on another
 * address can't add this header unless the API agrees first, which it never does. The strict
 * cookie isn't enough here: deployed apps can share the dashboard's domain, and browsers then
 * count them as the same site.
 */
export const requireOwnPage: RequestHandler = (request, response, next) => {
  const onlyReads = request.method === "GET" || request.method === "HEAD";
  if (onlyReads || request.get("x-holdfast") === "dashboard") next();
  else response.status(403).json({ error: "Changes must come from the dashboard" });
};

function readCookie(header: string | undefined): string | undefined {
  const prefix = `${COOKIE}=`;
  const pair = header?.split(/; */).find((part) => part.startsWith(prefix));
  return pair?.slice(prefix.length);
}

/** Hashed first, because timingSafeEqual needs equal lengths and would reveal the real one. */
function sameText(a: string, b: string): boolean {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}
