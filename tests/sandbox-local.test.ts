import { describe, expect, test } from "bun:test";
import { systemdMemory } from "@/src/runtime/sandbox/local";
import { proxyTarget } from "@/src/runtime/sandbox/registry-proxy";
import {
  browserProblems,
  type BrowserEvidence,
} from "@/src/runtime/verification/evidence";

const ALLOWED = new Set(["registry.npmjs.org"]);

describe("Registry proxy", () => {
  test("allows only listed hosts on 443", () => {
    const target = (line: string) => proxyTarget(`${line}\r\nHost: x\r\n\r\n`, ALLOWED);
    expect(target("CONNECT registry.npmjs.org:443 HTTP/1.1")).toBe("registry.npmjs.org");
    expect(target("CONNECT REGISTRY.npmjs.org:443 HTTP/1.1")).toBe("registry.npmjs.org");
    expect(target("CONNECT registry.npmjs.org:22 HTTP/1.1")).toBeNull();
    expect(target("CONNECT registry.npmjs.org.evil.dev:443 HTTP/1.1")).toBeNull();
    expect(target("CONNECT 127.0.0.1:443 HTTP/1.1")).toBeNull();
    expect(target("GET http://registry.npmjs.org/ HTTP/1.1")).toBeNull();
  });
});

describe("Memory limit", () => {
  test("accepts the Kubernetes spelling", () => {
    expect(systemdMemory("1Gi")).toBe("1G");
    expect(systemdMemory("512Mi")).toBe("512M");
    expect(systemdMemory("2G")).toBe("2G");
  });
});

describe("Browser problems", () => {
  const healthy: BrowserEvidence = {
    available: true,
    url: "http://127.0.0.1:5000/",
    httpStatus: 200,
    hasContent: true,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    blockedRequests: [],
    httpErrors: [],
    durationMs: 1,
  };
  const count = (change: Partial<BrowserEvidence>) =>
    browserProblems({ ...healthy, ...change }).length;

  test("a healthy page and a missing browser report nothing", () => {
    expect(count({})).toBe(0);
    expect(count({ available: false, hasContent: false })).toBe(0);
  });

  test("broken pages are reported", () => {
    expect(count({ hasContent: false })).toBe(1);
    expect(count({ pageErrors: ["x is not defined"] })).toBe(1);
    expect(count({ httpStatus: 404 })).toBe(1);
    expect(count({ navigationError: "timeout" })).toBe(1);
    expect(
      count({
        httpErrors: [
          { url: "http://127.0.0.1:5000/app.js", status: 404, resourceType: "script" },
        ],
      }),
    ).toBe(1);
  });

  test("ordinary noise is not", () => {
    expect(
      count({
        consoleErrors: ["warning"],
        failedRequests: [
          { url: "http://127.0.0.1:5000/next", error: "net::ERR_ABORTED" },
          { url: "https://example.com/a.png", error: "net::ERR_FAILED" },
        ],
        httpErrors: [
          { url: "http://127.0.0.1:5000/api/me", status: 401, resourceType: "fetch" },
          { url: "http://127.0.0.1:5000/favicon.ico", status: 404, resourceType: "other" },
        ],
      }),
    ).toBe(0);
  });
});
