import { describe, expect, it } from "vitest";
import { createCaddyConfig } from "./caddy-config.ts";

const create = (domain: string) => createCaddyConfig({ domain, internalCertificates: false });

describe("createCaddyConfig", () => {
  it("opens only HTTP and HTTPS to the internet", () => {
    const { admin, apps } = create("example.com");
    expect(admin.listen).toBe("127.0.0.1:2019");
    const { public: open, redirect, holdfast } = apps.http.servers;
    expect([open.listen, redirect.listen, holdfast.listen]).toEqual([
      [":443"],
      [":80"],
      ["127.0.0.1:8080"],
    ]);
  });

  it("passes only the webhook path straight to the API", () => {
    const { routes } = create("example.com").apps.http.servers.public;
    const toApi = routes.filter((route) => route.handle[0]?.upstreams[0]?.dial.endsWith(":4200"));
    expect(toApi.map((route) => route.match)).toEqual([
      [{ host: ["holdfast.example.com"], path: ["/webhooks/github"] }],
    ]);
  });

  it.each(["", "localhost", "https://example.com", "example.com/x", "Example.com", "-a.com", 'a".com'])(
    "refuses %j",
    (domain) => expect(() => create(domain)).toThrow("is not a domain name"),
  );
});
