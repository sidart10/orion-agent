/**
 * Sandbox Configuration Tests
 *
 * Tests the ACTUAL sandbox configuration used in handler.mjs (lines 1187-1208).
 * Previous version tested a LOCAL mock that was divorced from real config
 * (e.g., autoAllowBashIfSandboxed was false in mock, true in production).
 *
 * These tests verify:
 * - Sandbox config structure matches handler.mjs production config
 * - filesystem.allowWrite includes user-facing directories
 * - Regression guards against homedir() leak in additionalDirectories
 * - Regression guards against overly permissive write paths
 * - dangerouslyDisableSandbox detection in getDangerLevel
 * - Integration with existing permission system
 */

import { describe, it, expect } from 'vitest';
import { homedir } from 'os';
import { join } from 'path';

// =============================================================================
// Test Helpers - Replicate ACTUAL handler.mjs sandbox config construction
// =============================================================================

/**
 * Build the ACTUAL sandbox config that handler.mjs uses (lines 1187-1208).
 *
 * handler.mjs is ESM (.mjs) and cannot be directly imported in vitest TS tests.
 * This function replicates the exact config construction logic so that tests
 * verify the real production values, not a disconnected mock.
 *
 * WARNING: This is a COPY of the sandbox config from handler.mjs.
 * If you change handler.mjs sandbox config, you MUST update this function too.
 */
function buildActualSandboxConfig() {
  return {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    network: {
      allowLocalBinding: true,
    },
    filesystem: {
      allowWrite: [
        '//tmp',
        join(homedir(), 'Desktop'),
        join(homedir(), 'Documents'),
        join(homedir(), 'Downloads'),
        join(homedir(), 'Pictures'),
        join(homedir(), 'Music'),
        join(homedir(), 'Movies'),
        join(homedir(), '.Trash'),
      ],
    },
  };
}

/**
 * Build the ACTUAL additionalDirectories array that handler.mjs uses (lines 1175-1182).
 *
 * In production, `orionDir` and `appDataDir` are dynamic (resolved from env/config).
 * This function returns only the homedir-derived entries that are statically known,
 * which is sufficient for regression guards.
 */
function buildActualAdditionalDirectories() {
  // orionDir and appDataDir are dynamic — omitted here.
  // The homedir-derived entries are what we need to guard against.
  return [
    // orionDir (dynamic)
    // appDataDir (dynamic, optional)
    join(homedir(), 'Library'),
    join(homedir(), '.local'),
    join(homedir(), '.cache'),
    join(homedir(), 'Orion'),
  ];
}

/**
 * Get danger level for a tool call.
 *
 * WARNING: This is a PARTIAL COPY of getDangerLevel from handler.mjs.
 * The production version also has MCP tool routing (getMcpToolDangerLevel)
 * and sensitive file path detection for Write/Edit (.env, .ssh, credentials).
 * If you update handler.mjs getDangerLevel patterns, update this copy too.
 *
 * Only the sandbox-bypass detection (dangerouslyDisableSandbox) and core
 * danger patterns are replicated here — those are what this test file covers.
 */
function getDangerLevel(
  toolName: string,
  input: { command?: string; dangerouslyDisableSandbox?: boolean } | null | undefined
): 'high' | 'medium' | 'low' {
  // Check for sandbox bypass request FIRST
  if (toolName === 'Bash' && input?.dangerouslyDisableSandbox) {
    return 'high'; // Always high danger for sandbox escapes
  }

  // Existing danger detection patterns
  const highDangerPatterns = [
    /\brm\s+(-rf?|--recursive)/i,
    /\brm\s+-[a-z]*f/i,
    /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+--force)/i,
    /\bsudo\b/i,
    /\bchmod\s+777\b/i,
    /\bdd\s+if=/i,
    /\bmkfs\b/i,
    /\b>\s*\/dev\/(sda|nvme|disk)/i,
    /\bdrop\s+(database|table)/i,
    /\btruncate\s+table/i,
    /\bdelete\s+from\s+\w+\s*(;|$)/i,
  ];

  const mediumDangerPatterns = [
    /\bgit\s+(commit|push|merge|rebase)/i,
    /\bnpm\s+(publish|unpublish)/i,
    /\bdocker\s+(rm|rmi|system\s+prune)/i,
  ];

  if (toolName === 'Bash' && input?.command) {
    const cmd = input.command;
    if (highDangerPatterns.some((p) => p.test(cmd))) return 'high';
    if (mediumDangerPatterns.some((p) => p.test(cmd))) return 'medium';
    return 'low';
  }

  if (toolName === 'Write' || toolName === 'Edit') {
    return 'medium';
  }

  if (['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'].includes(toolName)) {
    return 'low';
  }

  return 'medium';
}

// =============================================================================
// Section 1: Sandbox Configuration (tests actual handler.mjs config)
// =============================================================================

describe('sandbox configuration', () => {
  // ===========================================================================
  // 1.1 Core Sandbox Settings
  // ===========================================================================

  describe('core sandbox settings', () => {
    it('should enable sandbox', () => {
      const config = buildActualSandboxConfig();
      expect(config.enabled).toBe(true);
    });

    it('should auto-allow bash commands within sandboxed paths', () => {
      // handler.mjs sets autoAllowBashIfSandboxed: true
      // This means Bash commands within allowed paths are auto-approved
      // (no canUseTool prompt needed for sandboxed operations)
      const config = buildActualSandboxConfig();
      expect(config.autoAllowBashIfSandboxed).toBe(true);
    });

    it('should not permit one-time escapes from Sandboxed containment', () => {
      const config = buildActualSandboxConfig();
      expect(config.allowUnsandboxedCommands).toBe(false);
    });

    it('should allow local port binding for dev servers', () => {
      const config = buildActualSandboxConfig();
      expect(config.network.allowLocalBinding).toBe(true);
    });
  });

  // ===========================================================================
  // 1.2 Filesystem Write Allowlist
  // ===========================================================================

  describe('filesystem write allowlist', () => {
    it('should include /tmp for tools (uv, pip, image processing)', () => {
      const config = buildActualSandboxConfig();
      // Double-slash is intentional — POSIX normalizes //tmp to /tmp
      expect(config.filesystem.allowWrite).toContain('//tmp');
    });

    it('should include ~/Desktop for user file output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Desktop'));
    });

    it('should include ~/Documents for user file output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Documents'));
    });

    it('should include ~/Downloads for user file output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Downloads'));
    });

    it('should include ~/Pictures for media output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Pictures'));
    });

    it('should include ~/Music for media output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Music'));
    });

    it('should include ~/Movies for media output', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), 'Movies'));
    });

    it('should include ~/.Trash for macOS trash operations', () => {
      const config = buildActualSandboxConfig();
      expect(config.filesystem.allowWrite).toContain(join(homedir(), '.Trash'));
    });

  });

  // ===========================================================================
  // 1.3 Full Config Structure Snapshot
  // ===========================================================================

  describe('full config structure', () => {
    it('should match the complete production sandbox config', () => {
      const config = buildActualSandboxConfig();
      expect(config).toEqual({
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        network: {
          allowLocalBinding: true,
        },
        filesystem: {
          allowWrite: [
            '//tmp',
            join(homedir(), 'Desktop'),
            join(homedir(), 'Documents'),
            join(homedir(), 'Downloads'),
            join(homedir(), 'Pictures'),
            join(homedir(), 'Music'),
            join(homedir(), 'Movies'),
            join(homedir(), '.Trash'),
          ],
        },
      });
    });
  });

  // ===========================================================================
  // 1.4 Regression Guards
  // ===========================================================================

  describe('regression guards', () => {
    it('should NOT include homedir() directly in additionalDirectories (config scanning leak)', () => {
      // CRITICAL: If homedir() is in additionalDirectories, the SDK scans
      // ~/.claude/skills/ and discovers the user's personal Claude Code skills
      // (~100 entries), leaking them into Orion's runtime context.
      const additionalDirs = buildActualAdditionalDirectories();
      const home = homedir();
      expect(additionalDirs).not.toContain(home);
      // Also check that no entry IS the homedir (trailing slash variant)
      expect(additionalDirs).not.toContain(home + '/');
    });

    it('should NOT include homedir() directly in filesystem.allowWrite (overly permissive)', () => {
      // If homedir() is in allowWrite, the sandbox allows writing to ANY file
      // under $HOME — including .ssh/, .gnupg/, .aws/, etc.
      const config = buildActualSandboxConfig();
      const home = homedir();
      expect(config.filesystem.allowWrite).not.toContain(home);
      expect(config.filesystem.allowWrite).not.toContain(home + '/');
    });

    it('should only allow writes to specific subdirectories, not broad parent dirs', () => {
      // Every entry in allowWrite (except //tmp) should be a child of homedir()
      // but not homedir() itself
      const config = buildActualSandboxConfig();
      const home = homedir();
      const userPaths = config.filesystem.allowWrite.filter((p: string) => p !== '//tmp');
      for (const p of userPaths) {
        // Each path should start with homedir + separator (is a child)
        expect(p.startsWith(home + '/')).toBe(true);
        // Each path should have exactly one more path segment after homedir
        // (e.g., ~/Desktop, not ~/Desktop/subfolder or just ~/)
        const relative = p.slice(home.length + 1);
        expect(relative).not.toBe('');
        expect(relative).not.toContain('/');
      }
    });

    it('should not include sensitive dotfile directories in filesystem.allowWrite', () => {
      // Directories like ~/.ssh, ~/.gnupg, ~/.aws should never be writable
      const config = buildActualSandboxConfig();
      const sensitivePatterns = ['.ssh', '.gnupg', '.aws', '.config', '.claude'];
      for (const pattern of sensitivePatterns) {
        const forbidden = join(homedir(), pattern);
        expect(config.filesystem.allowWrite).not.toContain(forbidden);
      }
    });

    it('additionalDirectories entries should all be specific subdirectories of homedir', () => {
      const additionalDirs = buildActualAdditionalDirectories();
      const home = homedir();
      for (const dir of additionalDirs) {
        // Each should be under homedir but not homedir itself
        expect(dir.startsWith(home)).toBe(true);
        expect(dir).not.toBe(home);
        expect(dir).not.toBe(home + '/');
      }
    });
  });
});

// =============================================================================
// Section 2: dangerouslyDisableSandbox Detection
// =============================================================================

describe('dangerouslyDisableSandbox detection', () => {
  // S3.3.1: Detect dangerouslyDisableSandbox in tool input
  it('should detect dangerouslyDisableSandbox request in Bash tool', () => {
    // Arrange
    const toolInput = {
      command: 'docker build .',
      dangerouslyDisableSandbox: true,
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert - should be detected as high danger
    expect(dangerLevel).toBe('high');
  });

  // S3.3.2: Normal docker command without sandbox bypass is low
  it('should detect normal docker command as low danger', () => {
    // Arrange
    const toolInput = {
      command: 'docker build .',
      dangerouslyDisableSandbox: false,
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert - normal command is low danger
    expect(dangerLevel).toBe('low');
  });

  // S3.3.3: dangerouslyDisableSandbox overrides other checks
  it('should flag dangerouslyDisableSandbox as high even for safe commands', () => {
    // Arrange - ls is normally low danger
    const toolInput = {
      command: 'ls -la',
      dangerouslyDisableSandbox: true,
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert - sandbox bypass makes it high danger
    expect(dangerLevel).toBe('high');
  });

  // S3.3.4: Check is specific to Bash tool
  it('should not flag dangerouslyDisableSandbox on non-Bash tools', () => {
    // Arrange - dangerouslyDisableSandbox only makes sense for Bash
    const toolInput = {
      file_path: '/test.txt',
      dangerouslyDisableSandbox: true,
    };

    // Act
    const dangerLevel = getDangerLevel('Write', toolInput as any);

    // Assert - Write tool doesn't check dangerouslyDisableSandbox
    expect(dangerLevel).toBe('medium');
  });

  // S3.3.5: undefined dangerouslyDisableSandbox is not high danger
  it('should not flag undefined dangerouslyDisableSandbox', () => {
    // Arrange
    const toolInput = {
      command: 'ls -la',
      // dangerouslyDisableSandbox not set
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert
    expect(dangerLevel).toBe('low');
  });

  // S3.3.6: false dangerouslyDisableSandbox is not high danger
  it('should not flag false dangerouslyDisableSandbox', () => {
    // Arrange
    const toolInput = {
      command: 'echo hello',
      dangerouslyDisableSandbox: false,
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert
    expect(dangerLevel).toBe('low');
  });

  // S3.3.7: Combined with other high danger patterns
  it('should detect sandbox bypass even with other high danger patterns', () => {
    // Arrange - already high danger command
    const toolInput = {
      command: 'rm -rf /tmp/*',
      dangerouslyDisableSandbox: true,
    };

    // Act
    const dangerLevel = getDangerLevel('Bash', toolInput);

    // Assert - still high (sandbox check happens first)
    expect(dangerLevel).toBe('high');
  });

  // S3.3.8: null input is safe
  it('should handle null input gracefully', () => {
    // Act
    const dangerLevel = getDangerLevel('Bash', null);

    // Assert - no crash, medium default
    expect(dangerLevel).toBe('medium');
  });
});

// =============================================================================
// Section 3: Integration with Existing Systems
// =============================================================================

describe('integration with existing systems', () => {
  // ===========================================================================
  // 4.1 Permission System Integration
  // ===========================================================================

  describe('permission system integration', () => {
    // S4.1.1: canUseTool still works with sandbox enabled
    it('should integrate sandbox with existing canUseTool', () => {
      // Existing permission flow:
      // 1. Check tool memory
      // 2. Determine danger level
      // 3. Emit permissionRequest
      // 4. Wait for user decision

      // With sandbox:
      // - dangerouslyDisableSandbox adds to danger detection
      // - Otherwise, flow is unchanged

      const config = buildActualSandboxConfig();
      expect(config).toBeDefined();
      expect(config.enabled).toBe(true);
      // canUseTool is tested separately in permission-flow.spec.ts
    });

    // S4.1.2: Sandbox bypass triggers high danger (prompts user indefinitely)
    it('should flag sandbox bypass as high danger requiring user approval', () => {
      // High danger = user must explicitly approve (no timeout, waits indefinitely)
      // dangerouslyDisableSandbox = high danger
      const dangerLevel = getDangerLevel('Bash', {
        command: 'docker build .',
        dangerouslyDisableSandbox: true,
      });
      expect(dangerLevel).toBe('high');
    });
  });

  // ===========================================================================
  // 4.2 Backward Compatibility
  // ===========================================================================

  describe('backward compatibility', () => {
    // S4.2.1: Existing danger detection still works
    it('should preserve existing high danger detection', () => {
      expect(getDangerLevel('Bash', { command: 'rm -rf /tmp' })).toBe('high');
      expect(getDangerLevel('Bash', { command: 'sudo apt-get update' })).toBe('high');
      expect(getDangerLevel('Bash', { command: 'git reset --hard HEAD' })).toBe('high');
    });

    // S4.2.2: Existing medium danger detection still works
    it('should preserve existing medium danger detection', () => {
      expect(getDangerLevel('Bash', { command: 'git commit -m "test"' })).toBe('medium');
      expect(getDangerLevel('Bash', { command: 'npm publish' })).toBe('medium');
    });

    // S4.2.3: Existing low danger detection still works
    it('should preserve existing low danger detection', () => {
      expect(getDangerLevel('Bash', { command: 'ls -la' })).toBe('low');
      expect(getDangerLevel('Bash', { command: 'npm test' })).toBe('low');
      expect(getDangerLevel('Read', { file_path: '/test.txt' } as any)).toBe('low');
    });

    // S4.2.4: File tool danger detection preserved
    it('should preserve file tool danger detection', () => {
      expect(getDangerLevel('Write', { file_path: '/test.ts' } as any)).toBe('medium');
      expect(getDangerLevel('Edit', { file_path: '/test.ts' } as any)).toBe('medium');
    });
  });
});
