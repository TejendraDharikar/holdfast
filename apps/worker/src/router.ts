import { request } from "node:http";
import { setTimeout } from "node:timers/promises";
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

  /** Safe to repeat: nothing is sent when the route is already right. */
  async pointTo(app: App, url: string): Promise<void> {
    const route: Route = {
      "@id": routeId(app),
      match: [{ host: [this.hostname(app)] }],
      handle: [{ handler: "reverse_proxy", upstreams: [{ dial: new URL(url).host }] }],
      terminal: true,
    };
    await this.changeRoutes((routes) => {
      const index = routes.findIndex((other) => other["@id"] === route["@id"]);
      // New routes go first. The last one is the "no running app" page, which matches everything.
      return index < 0 ? [route, ...routes] : routes.with(index, route);
    });
  }

  async remove(app: App): Promise<void> {
    await this.changeRoutes((routes) => routes.filter((route) => route["@id"] !== routeId(app)));
  }

  /**
   * Replaces the whole list, and only if nobody else changed it since it was read.
   *
   * Caddy can also change one route by its ID, but it turns the ID into a position in the list
   * first. When two apps change routes at the same moment, that position can belong to the other
   * app by the time it is used.
   */
  private async changeRoutes(change: (routes: Route[]) => Route[]): Promise<void> {
    const url = `${this.settings.adminUrl}/config/apps/http/servers/holdfast/routes`;
    const attempt = async (): Promise<boolean> => {
      const current = await send("GET", url);
      const routes: unknown = current.status === 200 ? JSON.parse(current.text) : undefined;
      if (!Array.isArray(routes)) throw new Error("Caddy is running without Holdfast's settings");
      if (!current.etag) throw new Error("Caddy did not say which version of its settings it has");

      const changed = change(routes as Route[]);
      if (JSON.stringify(changed) === JSON.stringify(routes)) return true;
      const answer = await send("PATCH", url, { body: changed, ifMatch: current.etag });
      if (answer.status === 412) return false; // changed by someone else, so start over
      if (answer.status !== 200) {
        throw new Error(`Caddy refused the change (${answer.status}): ${answer.text}`);
      }
      return true;
    };

    // Waiting in line here avoids most of the starting over.
    const turn = lastChange.then(async () => {
      let unreachable = 0;
      for (let tries = 1; tries <= 50; tries++) {
        try {
          if (await attempt()) return;
        } catch (error) {
          // Caddy drops open connections while it applies a change. Trying again is safe even if
          // our change did go through, because every attempt starts from the current list.
          if (!(error instanceof CaddyUnreachable) || ++unreachable === 5) throw error;
          await setTimeout(100);
        }
        await setTimeout(Math.random() * 50);
      }
      throw new Error("Caddy's settings keep changing");
    });
    lastChange = turn.catch(() => {});
    return turn;
  }
}

class CaddyUnreachable extends Error {}

interface Route {
  "@id"?: string;
  [setting: string]: unknown;
}

let lastChange: Promise<void> = Promise.resolve();

/**
 * Uses node:http because `fetch` adds a header that browsers send, and Caddy then refuses the
 * request to stop websites from reaching its admin API through a visitor's browser.
 */
function send(
  method: string,
  url: string,
  options: { body?: unknown; ifMatch?: string } = {},
): Promise<{ status: number; text: string; etag: string | undefined }> {
  return new Promise((resolve, reject) => {
    const fail = (cause: unknown) =>
      reject(new CaddyUnreachable("Could not reach Caddy. Is it running?", { cause }));
    const outgoing = request(url, {
      method,
      agent: false,
      headers: {
        "Content-Type": "application/json",
        ...(options.ifMatch === undefined ? {} : { "If-Match": options.ifMatch }),
      },
      signal: AbortSignal.timeout(10_000),
    });
    outgoing.on("error", fail);
    outgoing.once("response", (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("error", fail);
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          text: text.trim(),
          etag: response.headers.etag,
        }),
      );
    });
    outgoing.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

const routeId = (app: App) => `holdfast-${app.name}`;
