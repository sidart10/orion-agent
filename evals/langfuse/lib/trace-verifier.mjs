/**
 * TraceVerifier — fetches and structurally validates Langfuse traces.
 *
 * Used by the eval pipeline to verify that sidecar queries produce
 * correctly shaped traces with the expected observations.
 */

/**
 * Extract normalized tool names from observations.
 * SDK 0.2.74 renamed Task→Agent but spans still use 'tool:Task/<subagent_type>'.
 * Normalize 'Task/...' → 'Agent' so expectedToolPresent: ['Agent'] matches.
 */
function extractToolNames(observations) {
  return observations
    .filter(obs => obs.name && obs.name.startsWith('tool:'))
    .map(obs => {
      const name = obs.name.replace(/^tool:/, '');
      // Task/code-developer → Agent (SDK legacy span naming)
      if (name.startsWith('Task/') || name === 'Task') return 'Agent';
      return name;
    });
}

/**
 * Extract specific subagent types from Task tool observations.
 * Unlike extractToolNames() which normalizes all Task spans to 'Agent',
 * this preserves the subagent_type (e.g., 'scout', 'code-developer').
 */
function extractSubagentTypes(observations) {
  return observations
    .filter(obs => obs.name && obs.name.startsWith('tool:'))
    .map(obs => {
      const name = obs.name.replace(/^tool:/, '');
      if (name.startsWith('Task/')) return name.replace('Task/', '');
      if (name === 'Task' || name === 'Agent') return 'general';
      return null;
    })
    .filter(Boolean);
}

/**
 * Extract skill names from Skill tool observations.
 * Requires Phase 1 enrichment (tool:Skill/workflow-plan format).
 * Falls back to checking observation input for skill name.
 */
function extractSkillNames(observations) {
  const names = [];
  for (const obs of observations) {
    if (!obs.name) continue;
    // Enriched format: tool:Skill/workflow-plan
    if (obs.name.startsWith('tool:Skill/')) {
      names.push(obs.name.replace('tool:Skill/', ''));
      continue;
    }
    // Fallback: check input.skill for non-enriched spans
    if (obs.name === 'tool:Skill' && obs.input?.skill) {
      names.push(obs.input.skill);
    }
  }
  return names;
}

export class TraceVerifier {
  /**
   * @param {import('./langfuse-client.mjs').LangfuseEvalClient} client
   */
  constructor(client) {
    this.client = client;
  }

  /**
   * Poll Langfuse until the trace appears or timeout is exceeded.
   *
   * Uses exponential backoff: starts at pollIntervalMs, multiplies by 1.5 each attempt.
   *
   * @param {string} traceId
   * @param {{ maxWaitMs?: number, pollIntervalMs?: number }} options
   * @returns {Promise<object>} The fetched trace
   */
  async waitForTrace(traceId, { maxWaitMs = 180000, pollIntervalMs = 8000 } = {}) {
    const startTime = Date.now();
    let interval = pollIntervalMs;
    let attempt = 0;

    while (true) {
      attempt++;
      const elapsed = Date.now() - startTime;

      if (elapsed > maxWaitMs) {
        throw new Error(
          `[TraceVerifier] Timed out waiting for trace ${traceId} after ${elapsed}ms ` +
          `(${attempt} attempts, maxWaitMs=${maxWaitMs})`,
        );
      }

      try {
        console.log(`[TraceVerifier] Polling for trace ${traceId}... attempt ${attempt}`);
        const trace = await this.client.fetchTrace(traceId);
        if (trace) {
          return trace;
        }
      } catch (error) {
        const status = error?.statusCode || error?.status || error?.response?.status;
        // 404 means trace not yet ingested — keep polling
        if (status !== 404) {
          throw error;
        }
      }

      // Wait with exponential backoff before next attempt
      const waitTime = Math.min(interval, maxWaitMs - (Date.now() - startTime));
      if (waitTime <= 0) {
        throw new Error(
          `[TraceVerifier] Timed out waiting for trace ${traceId} after ${Date.now() - startTime}ms ` +
          `(${attempt} attempts, maxWaitMs=${maxWaitMs})`,
        );
      }
      await new Promise(resolve => setTimeout(resolve, waitTime));
      interval = Math.floor(interval * 1.5);
    }
  }

  /**
   * Main verification method. Fetches trace + observations and runs all checks.
   *
   * @param {string} traceId
   * @param {object} expectations
   * @returns {Promise<{ passed: boolean, checks: Array, traceUrl: string, trace: object, observations: Array }>}
   */
  async verify(traceId, expectations) {
    const trace = await this.waitForTrace(traceId);
    const observationsResponse = await this.client.fetchObservations(traceId);
    const observations = observationsResponse?.data || [];

    const checks = [];
    checks.push(this.checkRootAgentSpan(observations, trace));
    checks.push(this.checkGenerationSpanCount(observations, expectations));
    checks.push(this.checkToolSpanCount(observations, expectations));
    checks.push(this.checkTraceOutput(trace, expectations, observations));
    checks.push(this.checkUsageMetadata(observations));
    checks.push(this.checkRequiredTags(trace, expectations));
    checks.push(this.checkTraceDuration(trace, expectations));
    checks.push(this.checkNoUnexpectedErrors(observations, expectations));
    checks.push(this.checkToolErrorPresent(observations, expectations));
    checks.push(this.checkTraceMetadata(trace, observations));

    // New behavioral checks (auto-pass when field absent — backward compat)
    checks.push(this.checkExpectedTools(observations, expectations));
    checks.push(this.checkExpectedToolsAny(observations, expectations));
    checks.push(this.checkExpectedBashContains(observations, expectations));
    checks.push(this.checkExpectedToolAbsent(observations, expectations));
    checks.push(this.checkExpectedToolPresent(observations, expectations));
    checks.push(this.checkOutputMustNotContain(trace, expectations, observations));
    checks.push(this.checkOutputMustContain(trace, expectations, observations));
    checks.push(this.checkExpectedSubagentType(observations, expectations));
    checks.push(this.checkExpectedSkillName(observations, expectations));
    checks.push(this.checkExpectedToolInputContains(observations, expectations));

    const traceUrl = await this.client.getTraceUrl(traceId);

    return {
      passed: checks.every(c => c.passed),
      checks,
      traceUrl,
      trace,
      observations,
    };
  }

  // ---- Individual check implementations ----

  /**
   * Check 1: Root trace exists with a valid name.
   * In Langfuse v5 OTEL mode, the root agent span IS the trace itself
   * (created by startActiveObservation('chat-query', ...)). The trace name
   * follows the pattern "turn-N: <prompt>" set by handler.mjs.
   * We verify the trace has a name (i.e., tracing was active).
   */
  checkRootAgentSpan(observations, trace) {
    // In v5, the root observation is the trace itself — check trace.name
    const hasRootTrace = !!(trace && trace.name);
    // Also accept if there's an observation with 'chat-query' in the name (v4 compat)
    const rootObs = observations.find(
      obs =>
        (obs.type === 'SPAN' || obs.type === 'AGENT') &&
        obs.name &&
        obs.name.includes('chat-query'),
    );

    const passed = hasRootTrace || !!rootObs;

    return {
      name: 'has_root_agent_span',
      passed,
      expected: 'trace with a valid name (root agent span)',
      actual: hasRootTrace
        ? `trace name: "${trace.name}"`
        : rootObs
          ? `found observation: ${rootObs.name} (type=${rootObs.type})`
          : 'no root agent span or trace name found',
    };
  }

  /**
   * Check 2: Generation span count is within expected range.
   * Counts observations matching the api-turn-N naming pattern (type GENERATION).
   */
  checkGenerationSpanCount(observations, expectations) {
    const { minGenerationSpans = 0, maxGenerationSpans = Infinity } = expectations;

    const generations = observations.filter(
      obs => obs.type === 'GENERATION' && obs.name && /^api-turn-\d+$/.test(obs.name),
    );
    const count = generations.length;
    const inRange = count >= minGenerationSpans && count <= maxGenerationSpans;

    return {
      name: 'generation_span_count',
      passed: inRange,
      expected: `${minGenerationSpans}-${maxGenerationSpans}`,
      actual: `${count}`,
    };
  }

  /**
   * Check 3: Tool span count is within expected range.
   * Counts observations with name starting with "tool:" (type SPAN or TOOL).
   */
  checkToolSpanCount(observations, expectations) {
    const { minToolSpans = 0, maxToolSpans = Infinity } = expectations;

    const tools = observations.filter(
      obs =>
        (obs.type === 'SPAN' || obs.type === 'TOOL') &&
        obs.name &&
        obs.name.startsWith('tool:'),
    );
    const count = tools.length;
    const inRange = count >= minToolSpans && count <= maxToolSpans;

    return {
      name: 'tool_span_count',
      passed: inRange,
      expected: `${minToolSpans}-${maxToolSpans}`,
      actual: `${count}`,
    };
  }

  /**
   * Check 4: Trace or its observations have non-empty output.
   * In Langfuse v5 OTEL mode, output is set via observation.update()
   * which may appear on the trace or on individual observations.
   */
  checkTraceOutput(trace, expectations, observations) {
    const expectOutput = expectations?.hasOutput === true;
    if (!expectOutput) {
      return {
        name: 'has_trace_output',
        passed: true,
        expected: 'not checked (hasOutput not set)',
        actual: 'skipped',
      };
    }

    // Check trace output first, then fall back to checking observations
    const hasTraceOutput = !!trace.output;
    const hasObsOutput = (observations || []).some(obs => !!obs.output);
    const passed = hasTraceOutput || hasObsOutput;

    return {
      name: 'has_trace_output',
      passed,
      expected: 'output on trace or observations',
      actual: hasTraceOutput
        ? 'trace has output'
        : hasObsOutput
          ? 'observation has output'
          : 'no output found on trace or observations',
    };
  }

  /**
   * Check 5: At least one generation observation has usage data (promptTokens > 0).
   * Langfuse v5 uses usageDetails.input for prompt tokens.
   */
  checkUsageMetadata(observations) {
    const generations = observations.filter(obs => obs.type === 'GENERATION');

    const hasUsage = generations.some(gen => {
      const details = gen.usageDetails || {};
      // Check both usageDetails.input (v5) and legacy usage.promptTokens
      const inputTokens = details.input || details.promptTokens || 0;
      return inputTokens > 0;
    });

    return {
      name: 'has_usage_metadata',
      passed: hasUsage,
      expected: 'at least 1 generation with promptTokens > 0',
      actual: hasUsage ? 'found generation with usage data' : 'no generation has usage data',
    };
  }

  /**
   * Check 6: All required tags are present on the trace.
   * Auto-passes if no requiredTags specified.
   */
  checkRequiredTags(trace, expectations) {
    const requiredTags = expectations?.requiredTags;
    if (!requiredTags || requiredTags.length === 0) {
      return {
        name: 'has_required_tags',
        passed: true,
        expected: 'no required tags specified',
        actual: 'auto-pass',
      };
    }

    const traceTags = trace.tags || [];
    const missingTags = requiredTags.filter(tag => !traceTags.includes(tag));
    const passed = missingTags.length === 0;

    return {
      name: 'has_required_tags',
      passed,
      expected: requiredTags.join(', '),
      actual: passed
        ? 'all present'
        : `missing: ${missingTags.join(', ')}`,
    };
  }

  /**
   * Check 7: Trace duration is under maxDurationMs.
   * Langfuse trace.latency is in seconds; convert to ms for comparison.
   * Auto-passes if maxDurationMs is not set.
   */
  checkTraceDuration(trace, expectations) {
    const maxDurationMs = expectations?.maxDurationMs;
    if (!maxDurationMs) {
      return {
        name: 'trace_duration',
        passed: true,
        expected: 'not checked (maxDurationMs not set)',
        actual: 'auto-pass',
      };
    }

    // trace.latency is in seconds (Langfuse API convention)
    const latencyMs = (trace.latency || 0) * 1000;
    const passed = latencyMs <= maxDurationMs;

    return {
      name: 'trace_duration',
      passed,
      expected: `<= ${maxDurationMs}ms`,
      actual: `${latencyMs}ms`,
    };
  }

  /**
   * Check 8: No unexpected ERROR-level observations.
   * Skipped (auto-passes) when expectsToolError is true.
   */
  checkNoUnexpectedErrors(observations, expectations) {
    if (expectations?.expectsToolError === true || expectations?.tolerateToolErrors === true) {
      return {
        name: 'no_unexpected_errors',
        passed: true,
        expected: 'skipped (errors expected/tolerated)',
        actual: 'auto-pass',
      };
    }

    const errorObs = observations.filter(
      obs => obs.level === 'ERROR',
    );

    return {
      name: 'no_unexpected_errors',
      passed: errorObs.length === 0,
      expected: 'no ERROR level observations',
      actual: errorObs.length === 0
        ? '0 errors'
        : `${errorObs.length} error(s): ${errorObs.map(o => o.name).join(', ')}`,
    };
  }

  /**
   * Check 9: When errors are expected, verify at least one tool has error metadata.
   * Auto-passes when expectsToolError is not true.
   */
  checkToolErrorPresent(observations, expectations) {
    if (expectations?.expectsToolError !== true) {
      return {
        name: 'tool_error_present',
        passed: true,
        expected: 'auto-pass (not expected)',
        actual: 'n/a',
      };
    }

    const toolObs = observations.filter(
      obs => obs.name && obs.name.startsWith('tool:'),
    );

    const hasToolError = toolObs.some(obs => {
      // Check multiple indicators of tool error
      if (obs.level === 'ERROR') return true;
      if (obs.metadata?.isError === true) return true;
      if (obs.statusMessage && /error/i.test(obs.statusMessage)) return true;
      return false;
    });

    return {
      name: 'tool_error_present',
      passed: hasToolError,
      expected: 'at least 1 tool observation with error',
      actual: hasToolError
        ? 'tool error found'
        : `no tool errors in ${toolObs.length} tool observation(s)`,
    };
  }

  /**
   * Check 10: Trace or observation metadata contains conversationId and model.
   * In v5 OTEL mode, custom metadata set via observation.update() appears on
   * individual observations, not the trace. Check both locations.
   */
  // ---- Behavioral check implementations ----

  /**
   * Check 11: All expectedTools appear in observations (AND logic).
   * Auto-passes when expectedTools not set.
   */
  checkExpectedTools(observations, expectations) {
    const expected = expectations?.expectedTools;
    if (!expected || expected.length === 0) {
      return { name: 'expected_tools', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const toolNames = observations
      .filter(obs => obs.name && obs.name.startsWith('tool:'))
      .map(obs => obs.name.replace(/^tool:/, ''));

    const missing = expected.filter(tool => !toolNames.includes(tool));
    const passed = missing.length === 0;

    return {
      name: 'expected_tools',
      passed,
      expected: expected.join(', '),
      actual: passed
        ? 'all present'
        : `missing: ${missing.join(', ')} (found: ${toolNames.join(', ') || 'none'})`,
    };
  }

  /**
   * Check 12: At least one of expectedToolsAny appears in observations (OR logic).
   * Auto-passes when expectedToolsAny not set.
   */
  checkExpectedToolsAny(observations, expectations) {
    const expected = expectations?.expectedToolsAny;
    if (!expected || expected.length === 0) {
      return { name: 'expected_tools_any', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const toolNames = extractToolNames(observations);

    const found = expected.filter(tool => toolNames.includes(tool));
    const passed = found.length > 0;

    return {
      name: 'expected_tools_any',
      passed,
      expected: `at least one of: ${expected.join(', ')}`,
      actual: passed
        ? `found: ${found.join(', ')}`
        : `none found (observed: ${toolNames.join(', ') || 'none'})`,
    };
  }

  /**
   * Check 13: Bash tool observations contain expected command substrings.
   * Auto-passes when expectedBashContains not set.
   */
  checkExpectedBashContains(observations, expectations) {
    const expected = expectations?.expectedBashContains;
    if (!expected || expected.length === 0) {
      return { name: 'expected_bash_contains', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const bashObs = observations.filter(
      obs => obs.name && obs.name === 'tool:Bash',
    );
    const bashInputs = bashObs.map(obs => {
      const input = obs.input;
      if (typeof input === 'string') return input;
      if (typeof input === 'object' && input !== null) {
        return input.command || input.content || JSON.stringify(input);
      }
      return '';
    });
    const allBashText = bashInputs.join('\n');

    const missing = expected.filter(cmd => !allBashText.includes(cmd));
    const passed = missing.length === 0;

    return {
      name: 'expected_bash_contains',
      passed,
      expected: expected.join(', '),
      actual: passed
        ? 'all commands found in Bash inputs'
        : `missing: ${missing.join(', ')}`,
    };
  }

  /**
   * Check 14: None of the forbidden tools appear in observations.
   * Auto-passes when expectedToolAbsent not set.
   */
  checkExpectedToolAbsent(observations, expectations) {
    const forbidden = expectations?.expectedToolAbsent;
    if (!forbidden || forbidden.length === 0) {
      return { name: 'expected_tool_absent', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const toolNames = observations
      .filter(obs => obs.name && obs.name.startsWith('tool:'))
      .map(obs => obs.name.replace(/^tool:/, ''));

    const found = forbidden.filter(tool => toolNames.includes(tool));
    const passed = found.length === 0;

    return {
      name: 'expected_tool_absent',
      passed,
      expected: `none of: ${forbidden.join(', ')}`,
      actual: passed
        ? 'none found'
        : `found forbidden: ${found.join(', ')}`,
    };
  }

  /**
   * Check 15: At least one of the required tools appears in observations.
   * Auto-passes when expectedToolPresent not set.
   */
  checkExpectedToolPresent(observations, expectations) {
    const required = expectations?.expectedToolPresent;
    if (!required || required.length === 0) {
      return { name: 'expected_tool_present', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const toolNames = extractToolNames(observations);

    const found = required.filter(tool => toolNames.includes(tool));
    const passed = found.length > 0;

    return {
      name: 'expected_tool_present',
      passed,
      expected: `at least one of: ${required.join(', ')}`,
      actual: passed
        ? `found: ${found.join(', ')}`
        : `none found (observed: ${toolNames.join(', ') || 'none'})`,
    };
  }

  /**
   * Check 16: Trace output text must NOT contain any of the forbidden strings.
   * Extracts text from trace.output and GENERATION observations only (not tool obs).
   * Case-insensitive matching. Auto-passes when outputMustNotContain not set.
   */
  checkOutputMustNotContain(trace, expectations, observations) {
    const forbidden = expectations?.outputMustNotContain;
    if (!forbidden || forbidden.length === 0) {
      return { name: 'output_must_not_contain', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const outputText = this._extractOutputText(trace, observations);
    const outputLower = outputText.toLowerCase();

    const found = forbidden.filter(str => outputLower.includes(str.toLowerCase()));
    const passed = found.length === 0;

    return {
      name: 'output_must_not_contain',
      passed,
      expected: `none of: ${forbidden.join(', ')}`,
      actual: passed
        ? 'none found in output'
        : `found forbidden: ${found.join(', ')}`,
    };
  }

  /**
   * Check 17: Trace output text must contain ALL of the required strings.
   * Extracts text from trace.output and GENERATION observations only (not tool obs).
   * Case-insensitive matching. Auto-passes when outputMustContain not set.
   */
  checkOutputMustContain(trace, expectations, observations) {
    const required = expectations?.outputMustContain;
    if (!required || required.length === 0) {
      return { name: 'output_must_contain', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const outputText = this._extractOutputText(trace, observations);
    const outputLower = outputText.toLowerCase();

    const missing = required.filter(str => !outputLower.includes(str.toLowerCase()));
    const passed = missing.length === 0;

    return {
      name: 'output_must_contain',
      passed,
      expected: required.join(', '),
      actual: passed
        ? 'all found in output'
        : `missing: ${missing.join(', ')}`,
    };
  }

  /**
   * Check 18: Verify a specific subagent type was spawned.
   * Uses extractSubagentTypes() which preserves the type from tool:Task/{type} spans.
   * Auto-passes when expectedSubagentType not set.
   */
  checkExpectedSubagentType(observations, expectations) {
    const expected = expectations?.expectedSubagentType;
    if (!expected) {
      return { name: 'expected_subagent_type', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const types = extractSubagentTypes(observations);
    const found = types.includes(expected);

    return {
      name: 'expected_subagent_type',
      passed: found,
      expected,
      actual: found
        ? `found: ${expected}`
        : `not found (observed: ${types.join(', ') || 'none'})`,
    };
  }

  /**
   * Check 19: Verify a specific skill was triggered.
   * Uses extractSkillNames() which reads from tool:Skill/{name} spans or input.skill fallback.
   * Auto-passes when expectedSkillName not set.
   */
  checkExpectedSkillName(observations, expectations) {
    const expected = expectations?.expectedSkillName;
    if (!expected) {
      return { name: 'expected_skill_name', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const names = extractSkillNames(observations);
    const found = names.includes(expected);

    return {
      name: 'expected_skill_name',
      passed: found,
      expected,
      actual: found
        ? `found: ${expected}`
        : `not found (observed: ${names.join(', ') || 'none'})`,
    };
  }

  /**
   * Check 20: Verify a tool's input contains expected substrings.
   * Generic version of expectedBashContains — works for any tool.
   * Auto-passes when expectedToolInputContains not set.
   *
   * @example expectations.expectedToolInputContains = [
   *   { tool: 'Bash', contains: 'orion cli --tool gemini' },
   *   { tool: 'Skill', contains: 'workflow-plan' },
   * ]
   */
  checkExpectedToolInputContains(observations, expectations) {
    const checks = expectations?.expectedToolInputContains;
    if (!checks || checks.length === 0) {
      return { name: 'expected_tool_input_contains', passed: true, expected: 'not checked', actual: 'auto-pass' };
    }

    const missing = [];
    for (const check of checks) {
      const toolObs = observations.filter(
        obs => obs.name === `tool:${check.tool}` || obs.name?.startsWith(`tool:${check.tool}/`),
      );
      const allInputText = toolObs
        .map(obs => {
          const input = obs.input;
          if (typeof input === 'string') return input;
          if (typeof input === 'object' && input !== null) return JSON.stringify(input);
          return '';
        })
        .join('\n');

      if (!allInputText.includes(check.contains)) {
        missing.push(`${check.tool}: "${check.contains}"`);
      }
    }

    const passed = missing.length === 0;
    return {
      name: 'expected_tool_input_contains',
      passed,
      expected: checks.map(c => `${c.tool}: "${c.contains}"`).join(', '),
      actual: passed
        ? 'all found'
        : `missing: ${missing.join(', ')}`,
    };
  }

  /**
   * Extract text output from trace and GENERATION observations only.
   * Excludes tool observations (which may contain SDK/server names).
   * @private
   */
  _extractOutputText(trace, observations) {
    const parts = [];
    if (trace?.output) {
      if (typeof trace.output === 'string') {
        parts.push(trace.output);
      } else if (typeof trace.output === 'object' && trace.output !== null) {
        // Handler.mjs wraps the response in a dict with metadata (sessionId, costUsd, etc.)
        // Extract the actual response text from the 'response' field if present
        if (trace.output.response) {
          parts.push(String(trace.output.response));
        } else {
          parts.push(JSON.stringify(trace.output));
        }
      }
    }
    for (const obs of (observations || [])) {
      if (obs.type === 'GENERATION' && obs.output) {
        if (typeof obs.output === 'string') {
          parts.push(obs.output);
        } else if (typeof obs.output === 'object' && obs.output !== null && obs.output.response) {
          parts.push(String(obs.output.response));
        } else {
          parts.push(typeof obs.output === 'string' ? obs.output : JSON.stringify(obs.output));
        }
      }
    }
    return parts.join('\n');
  }

  // ---- Structural check implementations (continued) ----

  checkTraceMetadata(trace, observations) {
    // In v5 OTEL mode, conversationId is propagated as trace.sessionId
    // via propagateAttributes({ sessionId: conversationId })
    let hasConversationId = !!(trace.sessionId);

    // Model info: check trace metadata, observation metadata, or tags
    const traceMeta = trace.metadata || {};
    let hasModel = 'model' in traceMeta;

    // Check observation metadata for model
    if (!hasModel) {
      for (const obs of (observations || [])) {
        const obsMeta = obs.metadata || {};
        if ('model' in obsMeta) { hasModel = true; break; }
      }
    }

    // Check trace tags for model info (v5 adds model_* tags)
    if (!hasModel && trace.tags?.some(t => t.startsWith('model_'))) {
      hasModel = true;
    }

    // Also check trace.metadata deeper for conversationId (v4 compat)
    if (!hasConversationId && 'conversationId' in traceMeta) {
      hasConversationId = true;
    }

    const passed = hasConversationId && hasModel;
    const missing = [];
    if (!hasConversationId) missing.push('conversationId');
    if (!hasModel) missing.push('model');

    return {
      name: 'has_trace_metadata',
      passed,
      expected: 'conversationId, model (on trace, observations, or tags)',
      actual: passed
        ? 'all present'
        : `missing: ${missing.join(', ')}`,
    };
  }
}
