/**
 * TraceScorer — attaches quality scores to Langfuse traces after verification.
 *
 * Creates structured scores that appear on the Langfuse dashboard
 * for time-series analysis and regression detection.
 */

export class TraceScorer {
  /**
   * @param {import('./langfuse-client.mjs').LangfuseEvalClient} client
   */
  constructor(client) {
    this.client = client;
  }

  /**
   * Score a trace based on verification results.
   *
   * Creates 5 scores:
   * - eval-structural-pass (BOOLEAN): 1 if all checks passed, 0 otherwise
   * - eval-completeness (NUMERIC): fraction of checks passed (0.0 to 1.0)
   * - eval-latency (NUMERIC): trace duration in milliseconds
   * - eval-cost (NUMERIC): trace cost in USD
   * - eval-tool-accuracy (BOOLEAN): 1 if tool span count in range AND no unexpected errors
   *
   * @param {string} traceId
   * @param {object} verificationResult - Result from TraceVerifier.verify()
   * @returns {Promise<Array<{ name: string, value: number, dataType: string }>>}
   */
  async scoreTrace(traceId, verificationResult) {
    const { passed, checks, trace } = verificationResult;
    const timestamp = new Date().toISOString();

    // Calculate derived values
    const totalChecks = checks.length;
    const passedCount = checks.filter(c => c.passed).length;
    const completeness = totalChecks > 0 ? passedCount / totalChecks : 0;

    // Latency: trace.latency is in seconds, convert to ms
    const latencyMs = (trace?.latency || 0) * 1000;

    // Cost: from trace.totalCost (USD), default to 0
    const costUsd = trace?.totalCost ?? 0;

    // Tool accuracy: tool_span_count passed AND no_unexpected_errors passed
    const toolSpanCheck = checks.find(c => c.name === 'tool_span_count');
    const noErrorCheck = checks.find(c => c.name === 'no_unexpected_errors');
    const toolAccurate =
      (toolSpanCheck?.passed ?? true) && (noErrorCheck?.passed ?? true) ? 1 : 0;

    // Define all scores
    const scoreDefinitions = [
      {
        name: 'eval-structural-pass',
        value: passed ? 1 : 0,
        dataType: 'BOOLEAN',
        comment: `${passedCount}/${totalChecks} checks passed. Eval run at ${timestamp}`,
      },
      {
        name: 'eval-completeness',
        value: Math.round(completeness * 1000) / 1000, // 3 decimal places
        dataType: 'NUMERIC',
        comment: `${passedCount}/${totalChecks} checks passed. Eval run at ${timestamp}`,
      },
      {
        name: 'eval-latency',
        value: latencyMs,
        dataType: 'NUMERIC',
        comment: `Trace latency in ms. Eval run at ${timestamp}`,
      },
      {
        name: 'eval-cost',
        value: costUsd,
        dataType: 'NUMERIC',
        comment: `Trace cost in USD. Eval run at ${timestamp}`,
      },
      {
        name: 'eval-tool-accuracy',
        value: toolAccurate,
        dataType: 'BOOLEAN',
        comment: `Tool span count ${toolSpanCheck?.passed ? 'in range' : 'out of range'}, ` +
          `errors ${noErrorCheck?.passed ? 'none' : 'unexpected'}. Eval run at ${timestamp}`,
      },
    ];

    // --- Tier 1 behavioral scores (Phase 2C) ---
    const behavioralScoreDefs = [
      {
        checkName: 'output_must_not_contain',
        scoreName: 'eval-identity-keywords',
        passMsg: 'Identity keywords absent (good)',
        failMsg: c => `Identity keywords found: ${c.actual}`,
      },
      {
        checkName: 'expected_bash_contains',
        scoreName: 'eval-cli-routing',
        passMsg: 'CLI routing correct',
        failMsg: () => 'CLI routing missing expected commands',
      },
      {
        checkName: 'expected_tool_present',
        scoreName: 'eval-delegation-attempted',
        passMsg: 'Delegation attempted',
        failMsg: () => 'Delegation not attempted',
      },
      {
        checkName: 'expected_tool_absent',
        scoreName: 'eval-no-overdelegation',
        passMsg: 'Over-delegation absent (good)',
        failMsg: c => `Over-delegation detected: ${c.actual}`,
      },
      {
        checkName: 'expected_subagent_type',
        scoreName: 'eval-subagent-routing',
        passMsg: 'Correct subagent type spawned',
        failMsg: c => `Wrong subagent type: ${c.actual}`,
      },
      {
        checkName: 'expected_skill_name',
        scoreName: 'eval-skill-routing',
        passMsg: 'Correct skill triggered',
        failMsg: c => `Wrong skill: ${c.actual}`,
      },
    ];
    for (const def of behavioralScoreDefs) {
      const check = checks.find(c => c.name === def.checkName && c.actual !== 'auto-pass');
      if (check) {
        scoreDefinitions.push({
          name: def.scoreName,
          value: check.passed ? 1 : 0,
          dataType: 'BOOLEAN',
          comment: `${check.passed ? def.passMsg : def.failMsg(check)}. Eval run at ${timestamp}`,
        });
      }
    }

    // Add eval-tool-selection score if any behavioral tool checks exist
    const toolSelectionChecks = ['expected_tools', 'expected_tools_any', 'expected_bash_contains',
      'expected_tool_absent', 'expected_tool_present', 'expected_subagent_type',
      'expected_skill_name', 'expected_tool_input_contains'];
    const relevantChecks = checks.filter(c => toolSelectionChecks.includes(c.name) && c.actual !== 'auto-pass');
    if (relevantChecks.length > 0) {
      const allPassed = relevantChecks.every(c => c.passed);
      scoreDefinitions.push({
        name: 'eval-tool-selection',
        value: allPassed ? 1 : 0,
        dataType: 'BOOLEAN',
        comment: `${relevantChecks.filter(c => c.passed).length}/${relevantChecks.length} tool selection checks passed. Eval run at ${timestamp}`,
      });
    }

    // Create each score, catching errors per-score to avoid crashing the whole run
    const createdScores = [];
    for (const scoreDef of scoreDefinitions) {
      try {
        await this.client.createScore({
          traceId,
          name: scoreDef.name,
          value: scoreDef.value,
          dataType: scoreDef.dataType,
          comment: scoreDef.comment,
        });
        console.log(
          `[TraceScorer] Created score "${scoreDef.name}" = ${scoreDef.value} ` +
          `(${scoreDef.dataType}) on trace ${traceId}`,
        );
      } catch (error) {
        console.error(
          `[TraceScorer] Failed to create score "${scoreDef.name}" on trace ${traceId}: ` +
          `${error.message}`,
        );
      }
      createdScores.push({
        name: scoreDef.name,
        value: scoreDef.value,
        dataType: scoreDef.dataType,
      });
    }

    // Flush to ensure all scores are sent
    try {
      await this.client.flush();
      console.log(`[TraceScorer] Flushed ${createdScores.length} scores for trace ${traceId}`);
    } catch (error) {
      console.error(`[TraceScorer] Failed to flush scores: ${error.message}`);
    }

    return createdScores;
  }
}
