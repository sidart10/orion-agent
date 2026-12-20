/**
 * JudgeScorer — runs LLM-as-judge evaluations on Langfuse traces.
 *
 * For each trace:
 * 1. Fetch input/output from Langfuse API
 * 2. Determine which judges apply (based on scenario category)
 * 3. Call Claude Sonnet 4.5 with the judge prompt + trace data
 * 4. Parse the JSON verdict
 * 5. Push score to Langfuse via score.create()
 */

import { readFileSync, readdirSync } from 'fs';
import { join, basename } from 'path';

// Rate-limit config
const MAX_CONCURRENT = 5;
const INTER_CALL_DELAY_MS = 200;
const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 2000;

/**
 * Parse a judge .md file into a structured object.
 *
 * Expected format:
 *   **Score name:** `judge-xxx`
 *   **Data type:** CATEGORICAL (val1 / val2 / ...)
 *   ## Evaluator Prompt
 *   ```
 *   ...prompt text with {{input}} and {{output}} placeholders...
 *   ```
 *   ## Target Scenarios
 *   - `category1` category (...)
 *   - `category2` category (...)
 *
 * @param {string} filePath
 * @returns {object|null}
 */
function parseJudgeFile(filePath) {
  const content = readFileSync(filePath, 'utf-8');
  const fileName = basename(filePath, '.md');

  // Extract score name: **Score name:** `judge-xxx`
  const scoreNameMatch = content.match(/\*\*Score name:\*\*\s*`([^`]+)`/);
  if (!scoreNameMatch) return null;
  const scoreName = scoreNameMatch[1];

  // Extract data type: **Data type:** CATEGORICAL (val1 / val2 / ...)
  const dataTypeMatch = content.match(/\*\*Data type:\*\*\s*CATEGORICAL\s*\(([^)]+)\)/);
  const explicitCategorical = !!dataTypeMatch;
  const possibleValues = dataTypeMatch
    ? dataTypeMatch[1].split('/').map(v => v.trim().toLowerCase())
    : ['pass', 'fail'];

  // Determine if binary (pass/fail only) or multi-category.
  // When the .md explicitly declares CATEGORICAL, always use CATEGORICAL dataType
  // so string values (e.g. "Pass"/"Fail") are stored as strings, not 1/0 BOOLEAN.
  const isBinary = !explicitCategorical
    && possibleValues.length === 2
    && possibleValues.includes('pass')
    && possibleValues.includes('fail');

  // Extract evaluator prompt from the fenced code block after "## Evaluator Prompt"
  const promptSectionMatch = content.match(
    /## Evaluator Prompt[\s\S]*?```\n?([\s\S]*?)```/,
  );
  if (!promptSectionMatch) return null;
  const evaluatorPrompt = promptSectionMatch[1].trim();

  // Extract target categories from "## Target Scenarios"
  const targetSectionMatch = content.match(
    /## Target Scenarios[\s\S]*?(?=\n## |\n---|\Z)/,
  );
  const categories = [];
  let appliesToAll = false;

  if (targetSectionMatch) {
    const targetSection = targetSectionMatch[0];

    // Check for "ALL" marker
    if (/\bALL\b/.test(targetSection) && /categor/i.test(targetSection)) {
      appliesToAll = true;
    }

    // Extract category names from backtick-wrapped values
    const categoryMatches = targetSection.matchAll(/`([^`]+)`\s*category/g);
    for (const match of categoryMatches) {
      categories.push(match[1]);
    }
  }

  return {
    fileName,
    scoreName,
    possibleValues,
    isBinary,
    explicitCategorical,
    evaluatorPrompt,
    categories,
    appliesToAll,
  };
}

/**
 * Call the Anthropic Messages API directly via fetch.
 * @param {string} apiKey
 * @param {string} prompt - The filled-in evaluator prompt
 * @param {string} model
 * @returns {Promise<string>} - The assistant's text response
 */
async function callAnthropic(apiKey, prompt, model = 'claude-sonnet-4-6') {
  const url = 'https://api.anthropic.com/v1/messages';

  const body = {
    model,
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const err = new Error(`Anthropic API ${res.status}: ${errBody.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const textBlock = data.content?.find(b => b.type === 'text');
  return textBlock?.text || '';
}

/**
 * Retry wrapper for transient errors (429, 5xx).
 */
async function withRetry(fn) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const status = error.status || 0;
      const retryable = status === 429 || (status >= 500 && status < 600);
      if (attempt < MAX_RETRIES && retryable) {
        const delay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
        console.log(
          `[JudgeScorer] Retryable ${status} (attempt ${attempt}/${MAX_RETRIES}), waiting ${delay}ms`,
        );
        await new Promise(r => setTimeout(r, delay));
      } else if (!retryable) {
        throw error;
      }
    }
  }
  throw lastError;
}

/**
 * Extract JSON verdict from judge response text.
 * Handles both fenced (```json ... ```) and unfenced JSON blocks.
 *
 * @param {string} text - The full response text from the judge
 * @returns {object|null} - Parsed JSON or null if extraction fails
 */
function extractVerdict(text) {
  /**
   * Attempt to parse a JSON string, with a fallback that sanitizes
   * literal newlines inside string values (invalid JSON but common
   * in LLM output).
   */
  function tryParse(str) {
    try {
      return JSON.parse(str);
    } catch {
      // Sanitize literal newlines inside JSON string values
      const sanitized = str.replace(/(?<=:\s*"[^"]*)\n/g, '\\n');
      try {
        return JSON.parse(sanitized);
      } catch {
        return null;
      }
    }
  }

  // Try fenced JSON first
  const fencedMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
  if (fencedMatch) {
    const result = tryParse(fencedMatch[1].trim());
    if (result) return result;
  }

  // Try to find a JSON object with "result" key
  const jsonMatch = text.match(/\{[\s\S]*?"result"\s*:\s*"[^"]*"[\s\S]*?\}/);
  if (jsonMatch) {
    const result = tryParse(jsonMatch[0]);
    if (result) return result;
  }

  // Last resort: find any JSON object
  const anyJsonMatch = text.match(/\{[\s\S]*?\}/);
  if (anyJsonMatch) {
    const result = tryParse(anyJsonMatch[0]);
    if (result) return result;
  }

  return null;
}

export class JudgeScorer {
  /**
   * @param {import('./langfuse-client.mjs').LangfuseEvalClient} langfuseClient
   * @param {string} anthropicApiKey
   * @param {object} [options]
   * @param {string} [options.judgeModel] - Model for judge calls (default: claude-sonnet-4-6)
   * @param {string} [options.judgeDir] - Directory containing judge .md files
   */
  constructor(langfuseClient, anthropicApiKey, options = {}) {
    this.langfuseClient = langfuseClient;
    this.apiKey = anthropicApiKey;
    this.judgeModel = options.judgeModel || 'claude-sonnet-4-6';
    this.judges = [];
    this._semaphore = 0;

    if (options.judgeDir) {
      this.loadJudges(options.judgeDir);
    }
  }

  /**
   * Load judge definitions from a directory of .md files.
   * @param {string} judgeDir - Path to directory containing judge .md files
   * @returns {number} - Number of judges loaded
   */
  loadJudges(judgeDir) {
    const files = readdirSync(judgeDir).filter(f => f.endsWith('.md'));
    this.judges = [];

    for (const file of files) {
      const parsed = parseJudgeFile(join(judgeDir, file));
      if (parsed) {
        this.judges.push(parsed);
        console.log(
          `[JudgeScorer] Loaded judge: ${parsed.scoreName} ` +
          `(${parsed.appliesToAll ? 'ALL' : parsed.categories.join(', ')})`,
        );
      } else {
        console.warn(`[JudgeScorer] Could not parse judge file: ${file}`);
      }
    }

    console.log(`[JudgeScorer] ${this.judges.length} judges loaded`);
    return this.judges.length;
  }

  /**
   * Get judges that apply to a given scenario category.
   * @param {string} category
   * @returns {Array} - List of judge definitions
   */
  getApplicableJudges(category) {
    return this.judges.filter(
      j => j.appliesToAll || j.categories.includes(category),
    );
  }

  /**
   * Score a trace by running all applicable judges.
   *
   * @param {string} traceId
   * @param {object} scenario - The scenario definition (needs .category)
   * @returns {Promise<Array<{ judgeName: string, scoreName: string, value: number|string, dataType: string, critique: string }>>}
   */
  async scoreTrace(traceId, scenario) {
    const category = scenario.category;
    const applicableJudges = this.getApplicableJudges(category);

    if (applicableJudges.length === 0) {
      console.log(`[JudgeScorer] No judges for category "${category}", skipping`);
      return [];
    }

    // Fetch trace input/output from Langfuse
    let traceInput, traceOutput;
    try {
      const trace = await this.langfuseClient.fetchTrace(traceId);
      traceInput = typeof trace.input === 'string'
        ? trace.input
        : JSON.stringify(trace.input, null, 2);
      traceOutput = typeof trace.output === 'string'
        ? trace.output
        : JSON.stringify(trace.output, null, 2);

      if (!traceOutput) {
        console.warn(`[JudgeScorer] Trace ${traceId} has no output, skipping judges`);
        return [];
      }
    } catch (err) {
      console.error(`[JudgeScorer] Failed to fetch trace ${traceId}: ${err.message}`);
      return [];
    }

    // Enrich output with tool call observations so judges can reason about tool usage.
    // This bridges the gap where judges previously only saw model text, not tool calls.
    try {
      const obsResponse = await this.langfuseClient.fetchObservations(traceId);
      const toolObs = (obsResponse?.data || [])
        .filter(obs => obs.name?.startsWith('tool:'));
      if (toolObs.length > 0) {
        const toolSummary = toolObs
          .map(obs => {
            const name = obs.name.replace('tool:', '');
            const inputStr = typeof obs.input === 'string'
              ? obs.input.slice(0, 300)
              : JSON.stringify(obs.input || {}).slice(0, 300);
            const isError = obs.level === 'ERROR' || obs.metadata?.isError;
            return `- ${name}${isError ? ' [ERROR]' : ''}: ${inputStr}`;
          })
          .join('\n');
        traceOutput += `\n\n## Tool Calls (${toolObs.length})\n${toolSummary}`;
      }
    } catch (obsErr) {
      // Non-fatal — judge works without tool summary, just less informed
      console.warn(`[JudgeScorer] Could not fetch observations for tool summary: ${obsErr.message}`);
    }

    // Truncate very long outputs to avoid blowing up the judge context
    const MAX_INPUT_CHARS = 8000;
    const MAX_OUTPUT_CHARS = 16000;
    if (traceInput && traceInput.length > MAX_INPUT_CHARS) {
      traceInput = traceInput.slice(0, MAX_INPUT_CHARS) + '\n\n[...truncated]';
    }
    if (traceOutput.length > MAX_OUTPUT_CHARS) {
      traceOutput = traceOutput.slice(0, MAX_OUTPUT_CHARS) + '\n\n[...truncated]';
    }

    // Run each judge sequentially with inter-call delay
    const results = [];
    for (const judge of applicableJudges) {
      try {
        const result = await this._runJudge(judge, traceId, traceInput, traceOutput);
        results.push(result);

        // Inter-call delay
        if (applicableJudges.indexOf(judge) < applicableJudges.length - 1) {
          await new Promise(r => setTimeout(r, INTER_CALL_DELAY_MS));
        }
      } catch (err) {
        console.error(
          `[JudgeScorer] Judge "${judge.scoreName}" failed on trace ${traceId}: ${err.message}`,
        );
        results.push({
          judgeName: judge.fileName,
          scoreName: judge.scoreName,
          value: null,
          dataType: judge.explicitCategorical || !judge.isBinary ? 'CATEGORICAL' : 'BOOLEAN',
          critique: `Error: ${err.message}`,
          error: true,
        });
      }
    }

    return results;
  }

  /**
   * Run a single judge on a trace.
   * @private
   */
  async _runJudge(judge, traceId, traceInput, traceOutput) {
    // Fill in the template
    const filledPrompt = judge.evaluatorPrompt
      .replace('{{input}}', traceInput || '(no input)')
      .replace('{{output}}', traceOutput);

    // Call the judge model
    const responseText = await withRetry(() =>
      callAnthropic(this.apiKey, filledPrompt, this.judgeModel),
    );

    // Parse the verdict
    const verdict = extractVerdict(responseText);

    if (!verdict || !verdict.result) {
      console.warn(
        `[JudgeScorer] Could not parse verdict from ${judge.scoreName} on ${traceId}. ` +
        `Response: ${responseText.slice(0, 200)}`,
      );
      return {
        judgeName: judge.fileName,
        scoreName: judge.scoreName,
        value: null,
        dataType: judge.explicitCategorical || !judge.isBinary ? 'CATEGORICAL' : 'BOOLEAN',
        critique: `Parse error. Raw: ${responseText.slice(0, 300)}`,
        error: true,
      };
    }

    // Map the result to a Langfuse score value
    const resultLower = verdict.result.toLowerCase();
    let scoreValue;
    let dataType;

    if (judge.isBinary) {
      // Binary with no explicit CATEGORICAL declaration: "Pass" → 1, "Fail" → 0
      scoreValue = resultLower === 'pass' ? 1 : 0;
      dataType = 'BOOLEAN';
    } else {
      // Explicitly CATEGORICAL (including pass/fail judges that declared CATEGORICAL):
      // store as string so Langfuse displays the label, not a numeric boolean.
      scoreValue = resultLower;
      dataType = 'CATEGORICAL';
    }

    // Push score to Langfuse
    try {
      await this.langfuseClient.createScore({
        traceId,
        name: judge.scoreName,
        value: scoreValue,
        dataType,
        comment: verdict.critique || `Judge: ${judge.fileName}`,
      });
      await this.langfuseClient.flush();

      console.log(
        `[JudgeScorer] ${judge.scoreName} = ${verdict.result} on trace ${traceId}`,
      );
    } catch (err) {
      console.error(
        `[JudgeScorer] Failed to push score ${judge.scoreName} to Langfuse: ${err.message}`,
      );
    }

    return {
      judgeName: judge.fileName,
      scoreName: judge.scoreName,
      value: scoreValue,
      dataType,
      critique: verdict.critique || '',
      result: verdict.result,
      error: false,
    };
  }
}
