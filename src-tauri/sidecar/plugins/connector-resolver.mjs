/**
 * Connector Resolver (Phase 0B)
 *
 * Parses CONNECTORS.md and resolves connector types for plugin system.
 *
 * Three exported functions:
 * 1. parseConnectorsMd(content) - Parse markdown table from CONNECTORS.md
 * 2. resolveConnectors(connectors, mcpConfig) - Determine access methods
 * 3. buildConnectorPrompt(connectors) - Generate system prompt snippet
 *
 * Pure functions -- no filesystem dependencies, minimal DI needed.
 */

/**
 * Parse a CONNECTORS.md file content into structured connector entries.
 *
 * Finds the "## Categories" section and parses its markdown table.
 * Table columns: Category | Placeholder | Included Server | Type | Other Options
 *
 * @param {string} content - Raw markdown content of CONNECTORS.md
 * @returns {Array<{
 *   category: string,
 *   placeholder: string,
 *   included: string,
 *   includedType: 'mcp-http'|'mcp-stdio',
 *   alternatives: Array<{ name: string, type: string }>
 * }>}
 */
export function parseConnectorsMd(content) {
  if (!content || typeof content !== 'string') {
    return [];
  }

  // Find the ## Categories section
  const categoriesMatch = content.match(/## Categories\s*\n/);
  if (!categoriesMatch) {
    return [];
  }

  const startIdx = categoriesMatch.index + categoriesMatch[0].length;

  // Extract lines from Categories section until next ## heading or end of file
  const remainder = content.slice(startIdx);
  const lines = remainder.split('\n');

  const connectors = [];
  let foundTable = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Stop at next heading
    if (trimmed.startsWith('## ') && foundTable) {
      break;
    }

    // Skip empty lines
    if (!trimmed) continue;

    // Skip table header row (contains "Category" or "Placeholder")
    if (trimmed.includes('Category') && trimmed.includes('Placeholder')) {
      foundTable = true;
      continue;
    }

    // Skip separator row (only dashes and pipes)
    if (/^\|[\s-|]+\|$/.test(trimmed)) {
      continue;
    }

    // Parse table data rows
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && foundTable) {
      const cells = trimmed
        .split('|')
        .slice(1, -1) // Remove first and last empty strings from split
        .map((cell) => cell.trim());

      if (cells.length >= 4) {
        const category = cells[0];
        const placeholder = cells[1];
        const included = cells[2];
        const includedType = cells[3];
        const otherOptions = cells[4] || '';

        // Validate includedType against known connector types
        const validTypes = new Set(['mcp-http', 'mcp-stdio']);
        if (!validTypes.has(includedType)) {
          continue; // Skip rows with unknown connector type
        }

        // Parse alternatives from "Other Options" column
        // Format: "Name (type), Name (type)"
        const alternatives = parseAlternatives(otherOptions);

        // Filter alternatives with invalid types
        const validAlternatives = alternatives.filter(
          (alt) => validTypes.has(alt.type)
        );

        connectors.push({
          category,
          placeholder,
          included,
          includedType,
          alternatives: validAlternatives,
        });
      }
    }
  }

  return connectors;
}

/**
 * Parse the "Other Options" column into structured alternatives.
 *
 * Input format: "Zendesk (mcp-http), Freshdesk (mcp-stdio)"
 * Output: [{ name: 'Zendesk', type: 'mcp-http' }, { name: 'Freshdesk', type: 'mcp-stdio' }]
 *
 * @param {string} optionsStr - Comma-separated list of "Name (type)" entries
 * @returns {Array<{ name: string, type: string }>}
 */
function parseAlternatives(optionsStr) {
  if (!optionsStr || !optionsStr.trim()) {
    return [];
  }

  const alternatives = [];
  // Match patterns like "Name (type)" allowing multi-word names
  const regex = /([^,]+?)\s*\(([^)]+)\)/g;
  let match;

  while ((match = regex.exec(optionsStr)) !== null) {
    const name = match[1].trim();
    const type = match[2].trim();
    if (name && type) {
      alternatives.push({ name, type });
    }
  }

  return alternatives;
}

/**
 * Resolve connectors with their access methods based on type.
 *
 * For each connector, determines how Claude should access the tool:
 * - mcp-http/mcp-stdio: "via MCP server (mcp__{lowercase-name}__*)"
 *
 * @param {Array} connectors - Parsed connector entries
 * @param {object} mcpConfig - Contents of .mcp.json (for server name lookup)
 * @returns {Array} Connectors with added accessMethod field
 */
export function resolveConnectors(connectors, mcpConfig) {
  if (!connectors || connectors.length === 0) {
    return [];
  }

  return connectors.map((connector) => {
    const accessMethod = resolveAccessMethod(
      connector.included,
      connector.includedType,
      mcpConfig
    );

    return {
      ...connector,
      accessMethod,
    };
  });
}

/**
 * Determine the access method string for a connector.
 *
 * @param {string} toolName - Name of the tool (e.g., "Slack", "Gmail")
 * @param {string} type - Connector type ("mcp-http", "mcp-stdio")
 * @param {object} mcpConfig - MCP configuration for server name lookup
 * @returns {string} Human-readable access method description
 */
function resolveAccessMethod(toolName, type, mcpConfig) {
  // For MCP types, try to find the server name from mcpConfig
  const serverName = findMcpServerName(toolName, mcpConfig);
  return `via MCP server (mcp__${serverName}__*)`;
}

/**
 * Find the MCP server name for a tool.
 *
 * Looks in mcpConfig.mcpServers for a matching server name.
 * Falls back to lowercased tool name if not found.
 *
 * @param {string} toolName - Name of the tool
 * @param {object} mcpConfig - MCP configuration
 * @returns {string} Server name (lowercased)
 */
function findMcpServerName(toolName, mcpConfig) {
  const servers = mcpConfig?.mcpServers || {};
  const lowerName = toolName.toLowerCase();

  // Check if there's an exact match in mcpConfig
  for (const serverName of Object.keys(servers)) {
    if (serverName.toLowerCase() === lowerName) {
      return serverName.toLowerCase();
    }
  }

  // Fall back to lowercased tool name
  return lowerName;
}

/**
 * Sanitize a connector table cell before it is injected into the system prompt.
 *
 * CONNECTORS.md is third-party plugin content — treat every cell as UNTRUSTED
 * data, never trusted prompt (T-connector / prompt-injection-as-contribution).
 * Note `accessMethod` is partly derived from the untrusted `included` name
 * (`findMcpServerName` lowercases it), so it is tainted too. This neutralizes:
 *   - newline/CR/tab → space  (no table-row or instruction-line injection)
 *   - `|`             → space  (cannot break out of the table cell)
 *   - backtick        → space  (cannot escape the inline-code wrapper)
 *   - other control chars → removed
 * then length-caps. Callers wrap untrusted cells in inline code so any residual
 * markdown (e.g. a leading `#`) renders literally rather than as a directive.
 *
 * @param {unknown} value
 * @param {number} [maxLen=120]
 * @returns {string}
 */
export function sanitizeConnectorCell(value, maxLen = 120) {
  if (value == null) return '';
  let s = String(value)
    .replace(/[\r\n\t\f\v]+/g, ' ')
    .replace(/[`|]/g, ' ')
    // eslint-disable-next-line no-control-regex -- intentional: strip control chars from untrusted plugin data
    .replace(/[\u0000-\u001F\u007F]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = `${s.slice(0, maxLen)}…`;
  return s;
}

/**
 * Generate a system prompt snippet describing available connectors.
 *
 * This is injected into the agent's system prompt (Claude today; the Pi path
 * adds the same injection) so it knows how to resolve ~~category placeholders in
 * plugin skill instructions. All connector-derived values are sanitized and
 * rendered as inline code — they are untrusted plugin data, not prompt.
 *
 * @param {Array} connectors - Resolved connectors (with accessMethod)
 * @returns {string} Markdown prompt snippet, or empty string if no connectors
 */
export function buildConnectorPrompt(connectors) {
  if (!connectors || connectors.length === 0) {
    return '';
  }

  const header = `## Plugin Connectors

When you see ~~category placeholders in skill instructions, use these connected tools:

| Placeholder | Connected Tool | Access Method |
|-------------|---------------|---------------|`;

  const rows = connectors.map((c) => {
    const placeholder = '`' + sanitizeConnectorCell(c.placeholder) + '`';
    const included = '`' + sanitizeConnectorCell(c.included) + '`';
    const access = sanitizeConnectorCell(c.accessMethod, 200);
    return `| ${placeholder} | ${included} | ${access} |`;
  });

  return header + '\n' + rows.join('\n');
}
