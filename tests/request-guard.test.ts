import { describe, expect, test } from "bun:test";
import { requestBlocker } from "@/lib/request-guard";

function check(input: Partial<Parameters<typeof requestBlocker>[0]>): boolean {
  return (
    requestBlocker({
      method: "POST",
      host: "127.0.0.1:3000",
      origin: null,
      fetchSite: null,
      localMode: true,
      ...input,
    }) === null
  );
}

describe("Request guard", () => {
  test("allows the app itself and scripts", () => {
    expect(check({ origin: "http://127.0.0.1:3000", fetchSite: "same-origin" })).toBe(true);
    expect(check({ host: "localhost:3000", origin: "http://localhost:3000" })).toBe(true);
    expect(check({ host: "[::1]:3000" })).toBe(true);
    expect(check({})).toBe(true);
  });

  test("refuses writes from other sites and from deployed apps", () => {
    expect(check({ origin: "https://example.com" })).toBe(false);
    expect(check({ origin: "http://127.0.0.1:4300" })).toBe(false);
    expect(check({ origin: "null" })).toBe(false);
    expect(check({ fetchSite: "same-site" })).toBe(false);
    expect(check({ method: "GET", fetchSite: "cross-site" })).toBe(true);
  });

  test("refuses names that only resolve to loopback", () => {
    expect(check({ method: "GET", host: "evil.example:3000" })).toBe(false);
    expect(check({ host: "127.0.0.1.evil.example" })).toBe(false);
    expect(check({ host: null })).toBe(false);
    expect(check({ host: "doable.lan", appUrl: "http://doable.lan" })).toBe(true);
    expect(check({ host: "app.example.com", localMode: false })).toBe(true);
  });
});
