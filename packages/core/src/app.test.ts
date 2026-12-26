import { describe, expect, it } from "vitest";
import { App, type AppProps } from "./app.ts";
import { DomainError } from "./errors.ts";

const valid: AppProps = {
  id: "app-1",
  name: "my-portfolio",
  repo: "octocat/my-portfolio",
  branch: "main",
  dockerfilePath: "Dockerfile",
  containerPort: 3000,
  healthPath: "/",
};

describe("App", () => {
  it.each<Partial<AppProps>>([
    {},
    { name: "a" },
    { name: "a".repeat(63) },
    { repo: "octocat/site.github.io" },
    { branch: "feature/new-home_page" },
    { dockerfilePath: "apps/api/Dockerfile" },
    { containerPort: 65535 },
    { healthPath: "/api/health?full=1" },
    { envFile: "/etc/holdfast/my-portfolio.env" },
  ])("accepts %j", (change) => {
    expect(App.create({ ...valid, ...change })).toMatchObject({ ...valid, ...change });
  });

  it.each<Partial<AppProps>>([
    { name: "" },
    { name: "My App" },
    { name: "-app" },
    { name: "app-" },
    { name: "holdfast" },
    { name: "a".repeat(64) },
    { repo: "my-portfolio" },
    { repo: "https://github.com/octocat/my-portfolio" },
    { repo: "octocat/.." },
    { branch: "" },
    { branch: "--upload-pack=evil" },
    { branch: "main; rm -rf /" },
    { branch: "a..b" },
    { dockerfilePath: "" },
    { dockerfilePath: "/etc/passwd" },
    { dockerfilePath: "../other/Dockerfile" },
    { dockerfilePath: "apps/../../Dockerfile" },
    { containerPort: 0 },
    { containerPort: 65536 },
    { containerPort: 80.5 },
    { containerPort: Number.NaN },
    { healthPath: "health" },
    { healthPath: "//evil.example/health" },
    { healthPath: "/\\evil.example" },
    { healthPath: "/a b" },
    { envFile: ".env" },
  ])("rejects %j", (change) => {
    expect(() => App.create({ ...valid, ...change })).toThrow(DomainError);
  });
});
