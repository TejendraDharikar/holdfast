import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DASHBOARD = "127.0.0.1:4300";
const API = "127.0.0.1:4200";
const APPS = "127.0.0.1:8080";

/**
 * Caddy's settings for a public server. The internal part is the same as in development: it
 * listens on this machine only, and the worker changes its routes. In front of it comes a public
 * part that handles HTTPS and never changes.
 */
export function createCaddyConfig(options: { domain: string; internalCertificates: boolean }) {
  const { domain, internalCertificates } = options;
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(domain)) {
    throw new Error(`"${domain}" is not a domain name`);
  }
  const development = JSON.parse(
    readFileSync(new URL("../infra/caddy/caddy.json", import.meta.url), "utf8"),
  );
  const dashboardHost = `holdfast.${domain}`;
  // Caddy can sign certificates itself. Browsers don't trust those, so this is for rehearsals.
  const issuers = internalCertificates ? { issuers: [{ module: "internal" }] } : {};
  // Caddy keeps numbers for every name it is asked for, for as long as it runs. On HTTPS it doesn't
  // limit that, so anyone could fill the memory with made-up names. The name therefore has to be
  // the one on the certificate (strict_sni_host), and can't have a made-up port either.
  const header_regexp = { Host: { pattern: "^[^:]+(:443)?$" } };
  const passTo = (dial: string) => ({ handler: "reverse_proxy", upstreams: [{ dial }] });

  return {
    admin: development.admin,
    apps: {
      http: {
        metrics: development.apps.http.metrics,
        servers: {
          holdfast: development.apps.http.servers.holdfast,
          public: {
            listen: [":443"],
            tls_connection_policies: [{}],
            strict_sni_host: true,
            routes: [
              {
                match: [{ host: [dashboardHost], path: ["/webhooks/github"], header_regexp }],
                handle: [passTo(API)],
                terminal: true,
              },
              {
                match: [{ host: [dashboardHost], header_regexp }],
                handle: [passTo(DASHBOARD)],
                terminal: true,
              },
              { match: [{ header_regexp }], handle: [passTo(APPS)] },
            ],
          },
          redirect: {
            listen: [":80"],
            routes: [
              {
                handle: [
                  {
                    handler: "static_response",
                    status_code: 308,
                    headers: { Location: ["https://{http.request.host}{http.request.uri}"] },
                  },
                ],
              },
            ],
          },
        },
      },
      tls: {
        automation: {
          policies: [
            { subjects: [dashboardHost], ...issuers },
            // Apps get a certificate on their first visit, if the API says the app exists.
            { on_demand: true, ...issuers },
          ],
          on_demand: {
            permission: { module: "http", endpoint: `http://${API}/internal/certificate` },
          },
        },
      },
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [domain = "", flag] = process.argv.slice(2);
  const internalCertificates = flag === "--internal-certificates";
  console.log(JSON.stringify(createCaddyConfig({ domain, internalCertificates }), null, 2));
}
