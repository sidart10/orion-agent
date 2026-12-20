/**
 * MCP Config Loader Tests — REAL MODULE (P4.3, PLAN-mcp-dual-engine-alignment)
 *
 * Epic A4.3/A4.4 origin; rewritten 2026-06-12 to import the REAL
 * `loadMcpConfig` / `expandEnvVars` / `serverHasRequiredEnvVars` from
 * `src-tauri/sidecar/config/mcp-loader.mjs` instead of a drifted local
 * recreation (which still modeled the OLD two-path loader and passed on
 * pre-fix behavior).
 *
 * Scope (unique-value cases ONLY — `tests/unit/sidecar/config/mcp-loader.spec.ts`
 * owns `validateServerConfig` warning surfacing, verbatim-load/non-mutation,
 * the P3.2 reserved-name guard, and the P4.1 vault `.mcp.json` merge coverage):
 * - Loading + parsing stdio / HTTP / SSE server configurations
 * - allowedTools wildcard generation per surviving server
 * - Graceful handling of missing/malformed config
 * - Two-path merge: `.mcp.json` + `.claude/mcp_config.json` (user wins)
 * - Environment variable expansion (`${VAR}` and `$VAR`)
 * - Server filtering (disabled flag, missing env vars)
 *
 * NOTE: ORION_VAULT_ROOT is explicitly UNSET here so the loader's vault merge
 * path stays inert — vault-path behavior is fenced in config/mcp-loader.spec.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'fs';

// Mock fs so we can feed arbitrary config content. A `default` export is
// required because the loader uses named imports under ESM interop.
vi.mock('fs', () => {
  const existsSyncFn = vi.fn();
  const readFileSyncFn = vi.fn();
  return {
    existsSync: existsSyncFn,
    readFileSync: readFileSyncFn,
    default: { existsSync: existsSyncFn, readFileSync: readFileSyncFn },
  };
});

// Mock the sidecar emit module so loader log lines don't hit stderr. Path must
// resolve to the same file mcp-loader.mjs imports (`../protocol/emit.mjs`).
const logMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: logMock,
  emit: vi.fn(),
  debugLog: vi.fn(),
  isPipeDead: vi.fn(() => false),
}));

import {
  loadMcpConfig,
  expandEnvVars,
  serverHasRequiredEnvVars,
} from '../../../src-tauri/sidecar/config/mcp-loader.mjs';

// Store original process.env
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetAllMocks();
  logMock.mockClear();
  process.env = { ...originalEnv };
  // Keep the vault merge path inert — vault coverage lives in
  // tests/unit/sidecar/config/mcp-loader.spec.ts (P4.1).
  delete process.env.ORION_VAULT_ROOT;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = originalEnv;
});

describe('loadMcpConfig (real module)', () => {
  describe('when .mcp.json does not exist', () => {
    it('returns empty config', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const result = loadMcpConfig('/test/project');

      expect(result).toEqual({
        mcpServers: {},
        allowedTools: [],
      });
    });

    it('does not attempt to read the file', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      loadMcpConfig('/test/project');

      expect(readFileSync).not.toHaveBeenCalled();
    });
  });

  describe('when .mcp.json exists with stdio servers', () => {
    it('parses shadcn server config', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            shadcn: {
              command: 'npx',
              args: ['shadcn@latest', 'mcp'],
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toEqual({
        shadcn: {
          command: 'npx',
          args: ['shadcn@latest', 'mcp'],
        },
      });
      expect(result.allowedTools).toEqual(['mcp__shadcn__*']);
    });

    it('parses multiple stdio servers', () => {
      // Set env var so github server passes validation
      process.env.GITHUB_TOKEN = 'test-token';
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: {
                GITHUB_TOKEN: '${GITHUB_TOKEN}',
              },
            },
            filesystem: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-filesystem', '/home'],
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(Object.keys(result.mcpServers)).toHaveLength(2);
      expect(result.mcpServers.github).toBeDefined();
      expect(result.mcpServers.filesystem).toBeDefined();
      expect(result.allowedTools).toEqual(['mcp__github__*', 'mcp__filesystem__*']);
    });

    it('preserves env configuration for servers', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: {
                GITHUB_TOKEN: 'secret-token',
              },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers.github.env).toEqual({
        GITHUB_TOKEN: 'secret-token',
      });
    });
  });

  describe('when .mcp.json exists with HTTP/SSE servers', () => {
    it('parses HTTP server config', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            'remote-api': {
              type: 'http',
              url: 'https://api.example.com/mcp',
              headers: {
                Authorization: 'Bearer token',
              },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers['remote-api']).toEqual({
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: {
          Authorization: 'Bearer token',
        },
      });
      expect(result.allowedTools).toEqual(['mcp__remote-api__*']);
    });

    it('parses SSE server config', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            'sse-api': {
              type: 'sse',
              url: 'https://api.example.com/mcp/sse',
              headers: { Authorization: 'Bearer t' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers['sse-api'].type).toBe('sse');
    });
  });

  describe('when .mcp.json has mixed server types', () => {
    it('parses both stdio and HTTP servers', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            local: {
              command: 'node',
              args: ['server.js'],
            },
            remote: {
              type: 'http',
              url: 'https://api.example.com/mcp',
              headers: { Authorization: 'Bearer t' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(Object.keys(result.mcpServers)).toHaveLength(2);
      expect(result.allowedTools).toContain('mcp__local__*');
      expect(result.allowedTools).toContain('mcp__remote__*');
    });
  });

  describe('error handling', () => {
    it('returns empty config for malformed JSON', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue('{ invalid json }');

      const result = loadMcpConfig('/test/project');

      expect(result).toEqual({
        mcpServers: {},
        allowedTools: [],
      });
    });

    it('returns empty config when mcpServers key is missing', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify({}));

      const result = loadMcpConfig('/test/project');

      expect(result).toEqual({
        mcpServers: {},
        allowedTools: [],
      });
    });

    it('handles read errors gracefully', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation(() => {
        throw new Error('EACCES: permission denied');
      });

      const result = loadMcpConfig('/test/project');

      expect(result).toEqual({
        mcpServers: {},
        allowedTools: [],
      });
    });

    it('a malformed project config does not poison the user config (per-file catch)', () => {
      // .claude/mcp_config.json is dev-only since the D2 gate (Wave 2)
      process.env.ORION_DEV = '1';
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) {
          return '{ broken';
        }
        return JSON.stringify({
          mcpServers: { survivor: { command: 'npx', args: ['ok-mcp'] } },
        });
      });

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('survivor');
      expect(result.allowedTools).toEqual(['mcp__survivor__*']);
    });
  });

  describe('allowedTools generation', () => {
    it('generates correct wildcard pattern', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            slack: { command: 'slack-mcp' },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.allowedTools).toEqual(['mcp__slack__*']);
    });

    it('handles hyphenated server names in wildcards', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            'my-remote': {
              type: 'http',
              url: 'https://example.com/mcp',
              headers: { Authorization: 'Bearer t' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.allowedTools).toEqual(['mcp__my-remote__*']);
    });

    it('maintains server order in allowedTools', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            alpha: { command: 'a' },
            beta: { command: 'b' },
            gamma: { command: 'c' },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      // Object.keys preserves insertion order in modern JS
      expect(result.allowedTools).toEqual(['mcp__alpha__*', 'mcp__beta__*', 'mcp__gamma__*']);
    });
  });

  describe('path handling', () => {
    it('looks for .mcp.json in project root', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      loadMcpConfig('/my/project/path');

      expect(existsSync).toHaveBeenCalledWith('/my/project/path/.mcp.json');
    });

    it('looks for user config in .claude subdir', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      loadMcpConfig('/my/project');

      expect(existsSync).toHaveBeenCalledWith('/my/project/.claude/mcp_config.json');
    });

    it('handles trailing slash in projectDir', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      loadMcpConfig('/my/project/');

      expect(existsSync).toHaveBeenCalledWith('/my/project/.mcp.json');
    });
  });

  describe('config merging - multiple sources', () => {
    beforeEach(() => {
      // .claude/mcp_config.json is dev-only since the D2 gate (Wave 2);
      // these merge-semantics tests cover the dev-mode behavior.
      process.env.ORION_DEV = '1';
    });

    it('loads only .mcp.json when no user config exists', () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) return true;
        return false;
      });
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            github: { command: 'npx', args: ['-y', 'github-mcp'] },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('github');
    });

    it('loads only user config when no project config exists', () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.includes('.claude/mcp_config.json')) return true;
        return false;
      });
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            perplexity: { command: 'npx', args: ['-y', 'perplexity-mcp'] },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('perplexity');
    });

    it('merges servers from both configs', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              github: { command: 'npx', args: ['github-mcp'] },
            },
          });
        }
        if (typeof path === 'string' && path.includes('.claude/mcp_config.json')) {
          return JSON.stringify({
            mcpServers: {
              perplexity: { command: 'npx', args: ['perplexity-mcp'] },
            },
          });
        }
        return '{}';
      });

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('github');
      expect(result.mcpServers).toHaveProperty('perplexity');
    });

    it('user config overrides project config for same server name', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              github: { command: 'old-command', args: ['old-args'] },
            },
          });
        }
        if (typeof path === 'string' && path.includes('.claude/mcp_config.json')) {
          return JSON.stringify({
            mcpServers: {
              github: { command: 'new-command', args: ['new-args'] },
            },
          });
        }
        return '{}';
      });

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers.github?.command).toBe('new-command');
      expect(result.mcpServers.github?.args).toEqual(['new-args']);
    });

    it('returns empty when neither config exists', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const result = loadMcpConfig('/test/project');

      expect(result).toEqual({ mcpServers: {}, allowedTools: [] });
    });
  });

  describe('config merging - override semantics', () => {
    beforeEach(() => {
      // .claude/mcp_config.json is dev-only since the D2 gate (Wave 2).
      process.env.ORION_DEV = '1';
    });

    it('later config replaces entire server (no deep merge)', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              github: {
                command: 'npx',
                args: ['arg1', 'arg2'],
                env: { KEY1: 'val1', KEY2: 'val2' },
              },
            },
          });
        }
        if (typeof path === 'string' && path.includes('.claude/mcp_config.json')) {
          return JSON.stringify({
            mcpServers: {
              github: {
                command: 'npx',
                args: ['new-arg'],
              },
            },
          });
        }
        return '{}';
      });

      const result = loadMcpConfig('/test/project');

      // User config completely replaces project config for same server
      expect(result.mcpServers.github?.args).toEqual(['new-arg']);
      expect(result.mcpServers.github?.env).toBeUndefined();
    });

    it('preserves servers only in project config', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.endsWith('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              serverA: { command: 'a' },
            },
          });
        }
        if (typeof path === 'string' && path.includes('.claude/mcp_config.json')) {
          return JSON.stringify({
            mcpServers: {
              serverB: { command: 'b' },
            },
          });
        }
        return '{}';
      });

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('serverA');
      expect(result.mcpServers).toHaveProperty('serverB');
    });
  });

  describe('env var expansion integration', () => {
    it('expands ${VAR} in loaded config', () => {
      process.env.GITHUB_TOKEN = 'secret-token-123';
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            github: {
              command: 'npx',
              env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers.github?.env?.GITHUB_TOKEN).toBe('secret-token-123');
    });

    it('expands $VAR in command paths', () => {
      process.env.HOME = '/Users/testuser';
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            local: {
              command: '$HOME/.local/bin/server',
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers.local?.command).toBe('/Users/testuser/.local/bin/server');
    });
  });

  describe('server filtering - disabled flag', () => {
    it('excludes servers with disabled: true', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            enabled: { command: 'npx', args: ['enabled-server'] },
            disabled: { command: 'npx', args: ['disabled-server'], disabled: true },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('enabled');
      expect(result.mcpServers).not.toHaveProperty('disabled');
    });

    it('includes servers with disabled: false', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            server: { command: 'npx', disabled: false },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('server');
    });

    it('removes disabled key from final config', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            server: { command: 'npx', disabled: false },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers.server).not.toHaveProperty('disabled');
    });
  });

  describe('server filtering - missing env vars', () => {
    it('excludes servers with unresolved ${VAR}', () => {
      delete process.env.MISSING_TOKEN;
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            incomplete: {
              command: 'npx',
              env: { TOKEN: '${MISSING_TOKEN}' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).not.toHaveProperty('incomplete');
    });

    it('excludes servers with unresolved $VAR', () => {
      delete process.env.MISSING_HOME;
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            incomplete: {
              command: '$MISSING_HOME/bin/server',
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).not.toHaveProperty('incomplete');
    });

    it('includes servers with all vars resolved', () => {
      process.env.MY_TOKEN = 'valid-token';
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            complete: {
              command: 'npx',
              env: { TOKEN: '${MY_TOKEN}' },
            },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('complete');
      expect(result.mcpServers.complete?.env?.TOKEN).toBe('valid-token');
    });

    it('partial config - some servers pass, some fail', () => {
      process.env.VALID_TOKEN = 'token123';
      delete process.env.MISSING_TOKEN;
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            valid: { command: 'npx', env: { TOKEN: '${VALID_TOKEN}' } },
            invalid: { command: 'npx', env: { TOKEN: '${MISSING_TOKEN}' } },
            simple: { command: 'npx', args: ['no-env-needed'] },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.mcpServers).toHaveProperty('valid');
      expect(result.mcpServers).not.toHaveProperty('invalid');
      expect(result.mcpServers).toHaveProperty('simple');
    });
  });

  describe('allowedTools with filtering', () => {
    it('generates wildcards only for enabled servers', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            enabled1: { command: 'e1' },
            disabled: { command: 'd', disabled: true },
            enabled2: { command: 'e2' },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.allowedTools).toHaveLength(2);
      expect(result.allowedTools).toContain('mcp__enabled1__*');
      expect(result.allowedTools).toContain('mcp__enabled2__*');
      expect(result.allowedTools).not.toContain('mcp__disabled__*');
    });

    it('generates wildcards only for resolved servers', () => {
      process.env.VALID = 'yes';
      delete process.env.INVALID;
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            resolved: { command: 'npx', env: { KEY: '${VALID}' } },
            unresolved: { command: 'npx', env: { KEY: '${INVALID}' } },
          },
        }),
      );

      const result = loadMcpConfig('/test/project');

      expect(result.allowedTools).toEqual(['mcp__resolved__*']);
    });
  });
});

// =============================================================================
// expandEnvVars (real module)
// =============================================================================

describe('expandEnvVars (real module)', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('JSON-style ${VAR} expansion', () => {
    it('expands single ${VAR} in string', () => {
      process.env.API_KEY = 'secret123';

      expect(expandEnvVars('Bearer ${API_KEY}')).toBe('Bearer secret123');
    });

    it('expands multiple ${VAR} in string', () => {
      process.env.USER = 'alice';
      process.env.PASS = 'hunter2';

      expect(expandEnvVars('${USER}:${PASS}')).toBe('alice:hunter2');
    });

    it('replaces unset ${VAR} with empty string', () => {
      delete process.env.MISSING;

      expect(expandEnvVars('key=${MISSING}')).toBe('key=');
    });

    it('preserves string without ${VAR}', () => {
      expect(expandEnvVars('plain text')).toBe('plain text');
    });

    it('handles empty string', () => {
      expect(expandEnvVars('')).toBe('');
    });
  });

  describe('shell-style $VAR expansion', () => {
    it('expands $VAR followed by /', () => {
      process.env.HOME = '/Users/example';

      expect(expandEnvVars('$HOME/path')).toBe('/Users/example/path');
    });

    it('expands $VAR at end of string', () => {
      process.env.HOME = '/Users/example';

      expect(expandEnvVars('prefix/$HOME')).toBe('prefix//Users/example');
    });

    it('expands $VAR followed by non-alphanum', () => {
      process.env.USER = 'alice';

      expect(expandEnvVars('$USER@host')).toBe('alice@host');
    });

    it('does NOT expand $VAR in middle of word', () => {
      process.env.VAR = 'value';

      // No word boundary after VAR — must stay untouched
      expect(expandEnvVars('prefix$VARsuffix')).toBe('prefix$VARsuffix');
    });

    it('replaces unset $VAR with empty string', () => {
      delete process.env.MISSING;

      expect(expandEnvVars('$MISSING/path')).toBe('/path');
    });
  });

  describe('mixed syntax expansion', () => {
    it('handles mixed $VAR and ${VAR}', () => {
      process.env.HOME = '/Users/example';
      process.env.APP = 'myapp';

      expect(expandEnvVars('$HOME/.config/${APP}')).toBe('/Users/example/.config/myapp');
    });

    it('handles adjacent vars', () => {
      process.env.A = 'hello';
      process.env.B = 'world';

      expect(expandEnvVars('${A}${B}')).toBe('helloworld');
    });
  });

  describe('recursive expansion in objects', () => {
    it('expands vars in nested object values', () => {
      process.env.SECRET = 'mysecret';

      expect(expandEnvVars({ env: { KEY: '${SECRET}' } })).toEqual({
        env: { KEY: 'mysecret' },
      });
    });

    it('preserves object structure', () => {
      process.env.V = 'value';

      expect(expandEnvVars({ a: { b: { c: '${V}' } } })).toEqual({
        a: { b: { c: 'value' } },
      });
    });

    it('leaves non-string values unchanged', () => {
      expect(expandEnvVars({ count: 42, flag: true })).toEqual({ count: 42, flag: true });
    });

    it('handles empty object', () => {
      expect(expandEnvVars({})).toEqual({});
    });

    it('handles null value', () => {
      expect(expandEnvVars({ key: null })).toEqual({ key: null });
    });
  });

  describe('recursive expansion in arrays', () => {
    it('expands vars in array strings', () => {
      process.env.A = 'valA';
      process.env.B = 'valB';

      expect(expandEnvVars(['${A}', '${B}'])).toEqual(['valA', 'valB']);
    });

    it('expands in array of objects', () => {
      process.env.V = 'value';

      expect(expandEnvVars([{ k: '${V}' }])).toEqual([{ k: 'value' }]);
    });

    it('handles empty array', () => {
      expect(expandEnvVars([])).toEqual([]);
    });

    it('handles mixed types in array', () => {
      process.env.V = 'value';

      expect(expandEnvVars(['${V}', 123, null])).toEqual(['value', 123, null]);
    });
  });

  describe('edge cases and special patterns', () => {
    it('handles $schema (JSON Schema keyword) - should NOT expand', () => {
      expect(expandEnvVars({ $schema: 'http://json-schema.org/draft-07' })).toEqual({
        $schema: 'http://json-schema.org/draft-07',
      });
    });

    it('handles empty env var value', () => {
      process.env.EMPTY = '';

      expect(expandEnvVars('${EMPTY}')).toBe('');
    });

    it('handles var names with underscores and numbers', () => {
      process.env.MY_VAR_1 = 'myvalue';

      expect(expandEnvVars('${MY_VAR_1}')).toBe('myvalue');
    });

    it('ignores ${} with no name', () => {
      expect(expandEnvVars('${}')).toBe('${}');
    });

    it('ignores unclosed ${VAR', () => {
      expect(expandEnvVars('${VAR')).toBe('${VAR');
    });
  });
});

// =============================================================================
// serverHasRequiredEnvVars (real module)
// =============================================================================

describe('serverHasRequiredEnvVars (real module)', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('servers with all vars resolved', () => {
    it('returns true for no env vars', () => {
      expect(serverHasRequiredEnvVars({ command: 'npx' })).toBe(true);
    });

    it('returns true for hardcoded values', () => {
      expect(serverHasRequiredEnvVars({ env: { KEY: 'actual-value' } })).toBe(true);
    });

    it('returns true when referenced var exists', () => {
      process.env.PRESENT_TOKEN = 'x';

      expect(serverHasRequiredEnvVars({ env: { KEY: '${PRESENT_TOKEN}' } })).toBe(true);
    });
  });

  describe('servers with unresolved ${VAR}', () => {
    it('returns false for unexpanded ${VAR}', () => {
      delete process.env.MISSING;

      expect(serverHasRequiredEnvVars({ env: { KEY: '${MISSING}' } })).toBe(false);
    });

    it('returns false for ${VAR} in nested field', () => {
      delete process.env.TOKEN;

      expect(serverHasRequiredEnvVars({ headers: { Auth: 'Bearer ${TOKEN}' } })).toBe(false);
    });

    it('returns false for ${VAR} in args array', () => {
      delete process.env.SECRET;

      expect(serverHasRequiredEnvVars({ args: ['--key=${SECRET}'] })).toBe(false);
    });

    it('returns false for partial expansion', () => {
      delete process.env.MISSING;

      expect(serverHasRequiredEnvVars({ env: { A: 'ok', B: '${MISSING}' } })).toBe(false);
    });
  });

  describe('servers with unresolved $VAR', () => {
    it('returns false for unexpanded $VAR/path', () => {
      delete process.env.MISSING_HOME;

      expect(serverHasRequiredEnvVars({ command: '$MISSING_HOME/bin/server' })).toBe(false);
    });

    it('returns false for $VAR at string end', () => {
      delete process.env.CONFIG;

      expect(serverHasRequiredEnvVars({ args: ['$CONFIG'] })).toBe(false);
    });

    it('returns true for $lowercase (not env var)', () => {
      expect(serverHasRequiredEnvVars({ url: 'https://api.com/$resource' })).toBe(true);
    });
  });

  describe('edge cases', () => {
    it('handles $schema without false positive', () => {
      expect(serverHasRequiredEnvVars({ $schema: 'http://json-schema.org' })).toBe(true);
    });

    it('handles $ref without false positive', () => {
      expect(serverHasRequiredEnvVars({ $ref: '#/definitions/x' })).toBe(true);
    });

    it('handles deeply nested missing var', () => {
      delete process.env.X;

      expect(serverHasRequiredEnvVars({ a: { b: { c: '${X}' } } })).toBe(false);
    });

    it('handles empty config', () => {
      expect(serverHasRequiredEnvVars({})).toBe(true);
    });
  });
});
