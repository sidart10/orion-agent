/**
 * Redact tests — port of Multica server/pkg/redact/redact_test.go.
 *
 * IMPL-001, plan §5 Phase 1.
 */

import { describe, it, expect, afterEach } from "vitest";

import {
  scrub,
  scrubMap,
  scrubDeep,
  scrubToJson,
  _setHomeForTesting,
} from "../../../../src-tauri/sidecar/events/redact.mjs";

describe("events/redact", () => {
  describe("scrub()", () => {
    it("redacts AWS access key IDs", () => {
      const out = scrub("Found key AKIAIOSFODNN7EXAMPLE in config");
      expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(out).toContain("[REDACTED AWS KEY]");
    });

    it("redacts AWS secret access keys", () => {
      const out = scrub(
        "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      );
      expect(out).not.toContain("wJalrXUtnFEMI");
    });

    it("redacts PEM private keys (multi-line)", () => {
      const pem =
        "Here is the key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow...\n-----END RSA PRIVATE KEY-----\nDone.";
      const out = scrub(pem);
      expect(out).not.toContain("MIIEow");
      expect(out).toContain("[REDACTED PRIVATE KEY]");
    });

    it("redacts GitHub tokens (ghp_)", () => {
      const out = scrub(
        "export GITHUB_TOKEN=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn",
      );
      expect(out).not.toContain("ghp_");
    });

    it("redacts OpenAI / Anthropic sk-* keys", () => {
      const out = scrub(
        "OPENAI_API_KEY=sk-proj-abc123def456ghi789jkl012mno345",
      );
      expect(out).not.toContain("sk-proj-abc123");
    });

    it("redacts Slack tokens", () => {
      const out = scrub("token: xoxb-123456789012-1234567890123-AbCdEfGhIjKl");
      expect(out).not.toContain("xoxb-");
    });

    it("redacts Bearer tokens", () => {
      const out = scrub(
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123",
      );
      expect(out).not.toContain("eyJhbGci");
      expect(out).toContain("[REDACTED");
    });

    it("redacts GitLab tokens (glpat-)", () => {
      const out = scrub("GITLAB_TOKEN=glpat-AbCdEfGhIjKlMnOpQrStUvWx");
      expect(out).not.toContain("glpat-");
    });

    it("redacts bare JWTs", () => {
      const jwt =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
      const out = scrub(`token: ${jwt}`);
      expect(out).not.toContain("eyJhbGci");
    });

    it("redacts connection strings with embedded passwords", () => {
      const out = scrub(
        "connecting to postgres://admin:s3cret@db.example.com:5432/mydb",
      );
      expect(out).not.toContain("s3cret");
    });

    it("redacts generic KEY=value for common secret env vars", () => {
      const cases: Array<[string, string]> = [
        ["API_KEY", "API_KEY=mysupersecretkey123"],
        ["DATABASE_URL", "DATABASE_URL=postgres://user:pass@host/db"],
        ["DB_PASSWORD", "DB_PASSWORD: hunter2"],
        ["PASSWORD", "PASSWORD=hunter2"],
        ["SECRET", "SECRET=mysecretvalue"],
        ["TOKEN", "TOKEN=abc123xyz"],
      ];
      for (const [, input] of cases) {
        const out = scrub(input);
        expect(out).toContain("[REDACTED CREDENTIAL]");
      }
    });

    // Regression for #634: the generic KEY=value rule used to re-match the
    // placeholder a specific rule had already written, producing garbled
    // output like `[REDACTED CREDENTIAL] GITHUB TOKEN]` and dropping the key.
    it("keeps the key and the specific placeholder when KEY=value overlaps a specific rule", () => {
      const ghp = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn";
      const cases: Array<[string, string]> = [
        [`token=${ghp}`, "token=[REDACTED GITHUB TOKEN]"],
        [`GITHUB_TOKEN=${ghp}`, "GITHUB_TOKEN=[REDACTED GITHUB TOKEN]"],
        [
          "API_KEY=sk-proj-abc123def456ghi789jkl012mno345",
          "API_KEY=[REDACTED API KEY]",
        ],
        [
          "SLACK_TOKEN: xoxb-123456789012-1234567890123-AbCdEfGhIjKl",
          "SLACK_TOKEN: [REDACTED SLACK TOKEN]",
        ],
        [
          "GITLAB_TOKEN=glpat-AbCdEfGhIjKlMnOpQrStUvWx",
          "GITLAB_TOKEN=[REDACTED GITLAB TOKEN]",
        ],
        ["ACCESS_TOKEN=AKIAIOSFODNN7EXAMPLE", "ACCESS_TOKEN=[REDACTED AWS KEY]"],
      ];
      const restore = _setHomeForTesting("", "");
      try {
        for (const [input, expected] of cases) {
          expect(scrub(input)).toBe(expected);
          expect(scrubDeep({ v: input })).toEqual({ v: expected });
        }
      } finally {
        restore();
      }
    });

    it("keeps the key for plain KEY=value and fully masks partially-redacted values", () => {
      const restore = _setHomeForTesting("", "");
      try {
        expect(scrub("PASSWORD=hunter2")).toBe("PASSWORD=[REDACTED CREDENTIAL]");
        expect(scrub("DB_PASSWORD: hunter2")).toBe(
          "DB_PASSWORD: [REDACTED CREDENTIAL]",
        );
        // The connection-string rule only masks up to `@`; the rest of the
        // value is still covered by the generic rule, with no garbling.
        expect(scrub("DATABASE_URL=postgres://user:pass@host/db")).toBe(
          "DATABASE_URL=[REDACTED CREDENTIAL]",
        );
      } finally {
        restore();
      }
    });

    // Only the exact placeholders redact.mjs writes are skipped; a value that
    // merely looks like `[REDACTED…]` is still masked.
    it("masks values that only look like a placeholder", () => {
      const restore = _setHomeForTesting("", "");
      try {
        expect(scrub("PASSWORD=[REDACTEDhunter2]")).toBe(
          "PASSWORD=[REDACTED CREDENTIAL]",
        );
        const out = scrub("PASSWORD=[REDACTED_hunter2 is my secret] ok");
        expect(out).toBe("PASSWORD=[REDACTED CREDENTIAL] ok");
        expect(out).not.toContain("hunter2");
      } finally {
        restore();
      }
    });

    it("is idempotent on already-redacted output", () => {
      const restore = _setHomeForTesting("", "");
      try {
        for (const input of [
          "token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn",
          "PASSWORD=hunter2",
          "DATABASE_URL=postgres://user:pass@host/db",
        ]) {
          const once = scrub(input);
          expect(scrub(once)).toBe(once);
        }
      } finally {
        restore();
      }
    });

    it("redacts multiple secrets in the same string", () => {
      const out = scrub(
        "Keys: AKIAIOSFODNN7EXAMPLE and ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn",
      );
      expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(out).not.toContain("ghp_");
    });

    it("masks the current user home directory", () => {
      const restore = _setHomeForTesting("/Users/alice", "alice");
      try {
        const out = scrub("Reading file at /Users/alice/Documents/secret.txt");
        expect(out).not.toContain("alice");
        expect(out).toContain("****");
      } finally {
        restore();
      }
    });

    it("does NOT trigger false positives on normal text", () => {
      const inputs = [
        "This is a normal commit message about fixing a bug",
        "The function returns skip-navigation as the class name",
        "Created PR #42 for the authentication feature",
        "Running tests in /tmp/test-workspace/project",
        "The API endpoint /api/issues/123 was updated",
      ];
      const restore = _setHomeForTesting("", "");
      try {
        for (const input of inputs) {
          expect(scrub(input)).toBe(input);
        }
      } finally {
        restore();
      }
    });

    it("is safe on empty / non-string input", () => {
      expect(scrub("")).toBe("");
      expect(scrub(null as unknown as string)).toBe("");
      expect(scrub(undefined as unknown as string)).toBe("");
      expect(scrub(42 as unknown as string)).toBe("");
    });
  });

  describe("scrubMap()", () => {
    it("scrubs string values, preserves non-strings", () => {
      const m = {
        command: "echo sk-proj-abc123def456ghi789jkl012mno345",
        file_path: "/tmp/test.txt",
        count: 42,
        ok: true,
      };
      const out = scrubMap(m) as Record<string, unknown>;
      expect(String(out.command)).not.toContain("sk-proj");
      expect(out.count).toBe(42);
      expect(out.ok).toBe(true);
      expect(out.file_path).toBe("/tmp/test.txt");
    });

    it("returns null for null input", () => {
      expect(scrubMap(null)).toBeNull();
    });
  });

  describe("scrubDeep() + scrubToJson()", () => {
    it("recursively scrubs nested object/array trees", () => {
      const input = {
        outer: { inner: "sk-abc1234567890abcdefXYZ67890abcdefXYZ" },
        list: ["AKIAIOSFODNN7EXAMPLE", { nested: "clean" }],
      };
      const out = scrubDeep(input) as any;
      expect(JSON.stringify(out)).not.toContain("sk-abc1234567890abcdefXYZ");
      expect(JSON.stringify(out)).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(out.list[1].nested).toBe("clean");
    });

    it("scrubToJson returns null for nullish and JSON string otherwise", () => {
      expect(scrubToJson(null)).toBeNull();
      expect(scrubToJson(undefined)).toBeNull();
      const j = scrubToJson({ cmd: "sk-abc1234567890abcdefXYZ67890abcdefXYZ" });
      expect(typeof j).toBe("string");
      expect(String(j)).not.toContain("sk-abc1234567890abcdefXYZ");
    });
  });
});

afterEach(() => {
  // no-op — each test that overrode home calls the restore function itself.
});
