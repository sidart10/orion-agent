/**
 * localhost-url (Track C5) — URL normalization + validation for the live
 * localhost browser. Verifies VAL-C5-1 (a localhost URL normalizes/loads; an
 * arbitrary external URL is rejected for v1 safety).
 */

import { describe, it, expect } from "vitest";
import {
  normalizeLocalhostUrl,
  isLoopbackHost,
  DEFAULT_LOCALHOST_URL,
} from "@/components/canvas/browser/localhost-url";

describe("normalizeLocalhostUrl (Track C5)", () => {
  it("defaults a scheme-less host:port to http:// and normalizes", () => {
    const r = normalizeLocalhostUrl("localhost:3000");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("http://localhost:3000/");
    expect(r.reason).toBeNull();
  });

  it("accepts a full http localhost URL with a path", () => {
    const r = normalizeLocalhostUrl("http://localhost:5173/dashboard");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("http://localhost:5173/dashboard");
  });

  it("accepts 127.0.0.1 (loopback IPv4)", () => {
    const r = normalizeLocalhostUrl("127.0.0.1:8080");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("http://127.0.0.1:8080/");
  });

  it("accepts https localhost", () => {
    const r = normalizeLocalhostUrl("https://localhost:4443");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("https://localhost:4443/");
  });

  it("is case-insensitive on the host", () => {
    const r = normalizeLocalhostUrl("http://LOCALHOST:3000");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("http://localhost:3000/");
  });

  it("rejects an arbitrary external URL (v1 localhost-only safety)", () => {
    const r = normalizeLocalhostUrl("https://example.com");
    expect(r.ok).toBe(false);
    expect(r.url).toBeNull();
    expect(r.reason).toMatch(/localhost/i);
  });

  it("rejects a non-loopback host even with a port", () => {
    const r = normalizeLocalhostUrl("http://192.168.1.10:3000");
    expect(r.ok).toBe(false);
    expect(r.url).toBeNull();
  });

  it("rejects a non-http(s) scheme (e.g. file://, javascript:)", () => {
    expect(normalizeLocalhostUrl("file:///etc/passwd").ok).toBe(false);
    const js = normalizeLocalhostUrl("javascript://localhost/%0aalert(1)");
    expect(js.ok).toBe(false);
  });

  it("rejects empty / whitespace input with a hint", () => {
    const r = normalizeLocalhostUrl("   ");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/enter/i);
  });

  it("rejects a malformed URL", () => {
    const r = normalizeLocalhostUrl("http://");
    expect(r.ok).toBe(false);
  });
});

describe("isLoopbackHost (Track C5)", () => {
  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("LocalHost")).toBe(true);
  });

  it("rejects non-loopback hosts", () => {
    expect(isLoopbackHost("example.com")).toBe(false);
    expect(isLoopbackHost("192.168.1.1")).toBe(false);
  });
});

describe("DEFAULT_LOCALHOST_URL", () => {
  it("is a loopback http URL", () => {
    expect(normalizeLocalhostUrl(DEFAULT_LOCALHOST_URL).ok).toBe(true);
  });
});
