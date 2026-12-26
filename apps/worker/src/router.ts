import { request } from "node:http";
import type { App } from "@holdfast/core";

export interface RouterSettings {
  /** Caddy's admin API. It has no password, so it must never listen on a public address. */
  adminUrl: string;
  /** Apps are served at <app name>.<domain>. */
  domain: string;
}

/** Decides which container gets an app's traffic, by changing Caddy's settings while it runs. */
export class Router {
  private readonly settings: RouterSettings;

  constructor(settings: RouterSettings) {
    this.settings = settings;
  }

  hostname(app: App): string {
    return `${app.name}.${this.settings.domain}`;
  }

  /** Safe to repeat: Caddy does nothing when the route is already the same. */
  async pointTo(app: App, url: string): Promise<void> {
    const route = {
      "@id": routeId(app),
      match: [{ host: [this.hostname(app)] }],
      handle: [{ handler: "reverse_proxy", upstreams: [{ dial: new URL(url).host }] }],
      terminal: true,
    };
    const updated = await this.send("PATCH", `/id/${routeId(app)}`, route);
    if (updated) return;
    // New routes go first. The last one is the "no running app" page, which matches everything.
    const added = await this.send("PUT", "/config/apps/http/servers/holdfast/routes/0", route);
    if (!added) throw new Error("Caddy is running without Holdfast's settings");
  }

  async remove(app: App): Promise<void> {
    await this.send("DELETE", `/id/${routeId(app)}`);
  }

  /** Returns false when Caddy has nothing at that path. */
  private async send(method: string, path: string, body?: unknown): Promise<boolean> {
    const { status, text } = await sendJson(method, this.settings.adminUrl + path, body);
    if (status === 404) return false;
    if (status !== 200) throw new Error(`Caddy refused the change (${status}): ${text}`);
    return true;
  }
}

/**
 * Uses node:http because `fetch` adds a header that browsers send, and Caddy then refuses the
 * request to stop websites from reaching its admin API through a visitor's browser.
 */
function sendJson(
  method: string,
  url: string,
  body: unknown,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const fail = (cause: unknown) =>
      reject(new Error("Could not reach Caddy. Is it running?", { cause }));
    const outgoing = request(url, {
      method,
      agent: false,
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    outgoing.on("error", fail);
    outgoing.once("response", (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("error", fail);
      response.on("end", () => resolve({ status: response.statusCode ?? 0, text: text.trim() }));
    });
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const routeId = (app: App) => `holdfast-${app.name}`;
