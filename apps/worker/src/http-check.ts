import { request } from "node:http";

export interface CheckResult {
  ok: boolean;
  /** What happened, for the incident: "HTTP 500", "no answer within 3 seconds"... */
  detail: string;
}

const TIMEOUT_MS = 3000;

/**
 * Asks for one page. Any 2xx or 3xx answer is healthy, and redirects aren't followed, because
 * they can lead to another site. Uses node:http because `fetch` doesn't reliably allow a
 * different Host header, which is how Caddy knows the app.
 */
export function httpCheck(url: string, host?: string): Promise<CheckResult> {
  return new Promise((resolve) => {
    const outgoing = request(url, {
      agent: false, // a new connection each time, like a new visitor
      headers: { "User-Agent": "Holdfast", ...(host === undefined ? {} : { Host: host }) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    outgoing.once("response", (response) => {
      const status = response.statusCode ?? 0;
      response.on("error", () => {}); // the rest of the page doesn't matter
      response.destroy();
      resolve({ ok: status >= 200 && status < 400, detail: `HTTP ${status}` });
    });
    outgoing.on("error", (error: NodeJS.ErrnoException) => {
      const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
      const detail = timedOut
        ? `no answer within ${TIMEOUT_MS / 1000} seconds`
        : (error.code ?? error.message);
      resolve({ ok: false, detail });
    });
    outgoing.end();
  });
}
