/**
 * Mentions parser unit tests (IMPL-003).
 *
 * Covers the 7+ cases called out in the task spec:
 *   • happy path (@alice)
 *   • multi-mention (@alice @bob)
 *   • escaped @ (\\@alice)
 *   • cross-agent (@agent:planner)
 *   • inside a fenced code block (skipped)
 *   • email-lookalike (foo@bar.com — skipped)
 *   • inside a URL (skipped)
 *
 * Plus a few extras that guard the regex boundaries (inline backtick code,
 * @ after punctuation, offset correctness, mid-word rejection).
 */

import { describe, it, expect } from "vitest";
import {
  parseMentions,
  _internals,
} from "../../../../src-tauri/sidecar/mentions/parser.mjs";

describe("parseMentions — happy path", () => {
  it("extracts a single user mention", () => {
    const out = parseMentions("hello @alice how are you");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "user",
      handle: "alice",
      agentSlug: null,
    });
    expect(out[0].offset).toBe(6); // index of '@' in 'hello @alice ...'
  });

  it("returns [] on empty / non-string input", () => {
    expect(parseMentions("")).toEqual([]);
    expect(parseMentions(null as unknown as string)).toEqual([]);
    expect(parseMentions(undefined as unknown as string)).toEqual([]);
    expect(parseMentions(123 as unknown as string)).toEqual([]);
  });

  it("recognises mention at start-of-string", () => {
    const out = parseMentions("@alice hi");
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("alice");
    expect(out[0].offset).toBe(0);
  });
});

describe("parseMentions — multi-mention", () => {
  it("extracts every mention in order", () => {
    const out = parseMentions("cc @alice and @bob please");
    expect(out).toHaveLength(2);
    expect(out.map((m) => m.handle)).toEqual(["alice", "bob"]);
    expect(out[0].offset).toBeLessThan(out[1].offset);
  });

  it("handles same-handle twice", () => {
    const out = parseMentions("@bob and @bob");
    expect(out).toHaveLength(2);
  });
});

describe("parseMentions — agent form @agent:slug", () => {
  it("parses @agent:planner as an agent mention", () => {
    const out = parseMentions("please consult @agent:planner");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "agent",
      handle: "agent",
      agentSlug: "planner",
    });
  });

  it("distinguishes @agent:X from plain @agent", () => {
    const out = parseMentions("ping @agent (no colon) and @agent:scout");
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ kind: "user", handle: "agent" });
    expect(out[1]).toMatchObject({ kind: "agent", agentSlug: "scout" });
  });
});

describe("parseMentions — escaped @", () => {
  it("skips \\@alice", () => {
    const out = parseMentions("literal \\@alice should not match");
    expect(out).toHaveLength(0);
  });

  it("parses a non-escaped @alice in the same body", () => {
    const out = parseMentions("\\@noop but @real is a mention");
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("real");
  });
});

describe("parseMentions — code fences & inline code (skipped)", () => {
  it("skips mentions inside ``` fenced blocks", () => {
    const body = ["pre", "```", "@alice inside fence", "```", "post @bob"].join(
      "\n",
    );
    const out = parseMentions(body);
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("bob");
  });

  it("skips mentions inside language-tagged fences", () => {
    const body = ["```js", "const x = '@alice';", "```", "@bob outside"].join(
      "\n",
    );
    const out = parseMentions(body);
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("bob");
  });

  it("skips mentions inside `inline code`", () => {
    const out = parseMentions("see `@alice` but @bob is a ping");
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("bob");
  });
});

describe("parseMentions — email-lookalike rejection", () => {
  it("skips foo@bar.com", () => {
    const out = parseMentions("reach me at siddani@gmail.com anytime");
    expect(out).toHaveLength(0);
  });

  it("still parses a real mention nearby", () => {
    const out = parseMentions(
      "me@example.com is my email, but @alice is my handle",
    );
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("alice");
  });
});

describe("parseMentions — URL rejection", () => {
  it("skips mentions inside https:// URLs", () => {
    const out = parseMentions("see https://twitter.com/@alice/status/1");
    expect(out).toHaveLength(0);
  });

  it("skips mentions inside http:// URLs", () => {
    const out = parseMentions("http://foo.bar/@handle here");
    expect(out).toHaveLength(0);
  });

  it("skips mentions inside www. URLs", () => {
    const out = parseMentions("try www.foo.com/@alice now");
    expect(out).toHaveLength(0);
  });

  it("still parses a mention outside a URL", () => {
    const out = parseMentions(
      "see https://github.com/@user/repo — not a mention; but @reviewer please",
    );
    expect(out).toHaveLength(1);
    expect(out[0].handle).toBe("reviewer");
  });
});

describe("parseMentions — punctuation boundaries", () => {
  it("accepts mentions after ( , ;", () => {
    const out = parseMentions("(@alice), cc @bob; also @carol!");
    expect(out.map((m) => m.handle)).toEqual(["alice", "bob", "carol"]);
  });

  it("rejects mid-word @ (email-free but still word-adjacent)", () => {
    const out = parseMentions("foo@bar is word-adjacent, skip");
    expect(out).toHaveLength(0);
  });
});

describe("parseMentions — internals hygiene", () => {
  it("masks fenced code without changing length", () => {
    const input = "```\nhi\n```";
    expect(_internals.maskFencedCode(input).length).toBe(input.length);
  });

  it("masks URLs without changing length", () => {
    const input = "see https://foo.com/x and text";
    expect(_internals.maskUrls(input).length).toBe(input.length);
  });

  it("masks inline code without changing length", () => {
    const input = "a `@b` c";
    expect(_internals.maskInlineCode(input).length).toBe(input.length);
  });
});
