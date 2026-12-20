import { describe, it, expect, beforeAll } from 'vitest';
import { pathToFileURL } from 'url';
import { join } from 'path';

const EVALS_DIR = join(process.cwd(), 'evals', 'langfuse', 'scenarios');

// Dynamic import helper for .mjs files
async function importMjs(relativePath: string) {
  const fullPath = join(EVALS_DIR, relativePath);
  return import(pathToFileURL(fullPath).href);
}

// Every field is optional — trace-verifier.mjs defaults / auto-passes missing ones.
interface Expectations {
  minGenerationSpans?: number;
  maxGenerationSpans?: number;
  minToolSpans?: number;
  maxToolSpans?: number;
  requiredTags?: string[];
  hasThinking?: boolean | null;
  hasOutput?: boolean;
  maxDurationMs?: number;
  tolerateToolErrors?: boolean;
}

interface Scenario {
  id: string;
  name: string;
  category: string;
  prompt: string;
  options: Record<string, unknown>;
  expectations: Expectations;
}

describe('Langfuse Eval Scenarios', () => {
  let simpleQuestionScenarios: Scenario[];
  let fileOperationScenarios: Scenario[];
  let multiToolScenarios: Scenario[];
  let errorCaseScenarios: Scenario[];
  let allScenarios: Scenario[];
  let getScenariosByCategory: (category: string) => Scenario[];
  let getScenarioById: (id: string) => Scenario | undefined;
  let categories: string[];

  beforeAll(async () => {
    const simpleModule = await importMjs('simple-question.mjs');
    simpleQuestionScenarios = simpleModule.simpleQuestionScenarios;

    const fileModule = await importMjs('file-operations.mjs');
    fileOperationScenarios = fileModule.fileOperationScenarios;

    const multiModule = await importMjs('multi-tool.mjs');
    multiToolScenarios = multiModule.multiToolScenarios;

    const errorModule = await importMjs('error-cases.mjs');
    errorCaseScenarios = errorModule.errorCaseScenarios;

    const indexModule = await importMjs('index.mjs');
    allScenarios = indexModule.allScenarios;
    getScenariosByCategory = indexModule.getScenariosByCategory;
    getScenarioById = indexModule.getScenarioById;
    categories = indexModule.categories;
  });

  describe('scenario structure validation', () => {
    it('every scenario has required fields with correct types', async () => {
      for (const scenario of allScenarios) {
        expect(scenario.id, `Scenario missing id`).toBeTypeOf('string');
        expect(scenario.id.length, `Scenario id is empty`).toBeGreaterThan(0);
        expect(scenario.name, `${scenario.id} missing name`).toBeTypeOf('string');
        expect(scenario.category, `${scenario.id} missing category`).toBeTypeOf('string');
        expect(scenario.prompt, `${scenario.id} missing prompt`).toBeTypeOf('string');
        expect(scenario.prompt.length, `${scenario.id} prompt is empty`).toBeGreaterThan(0);
        expect(scenario.options, `${scenario.id} missing options`).toBeTypeOf('object');
        expect(scenario.expectations, `${scenario.id} missing expectations`).toBeTypeOf('object');
      }
    });

    it('every scenario has valid expectation fields', async () => {
      for (const scenario of allScenarios) {
        const e = scenario.expectations;
        // Fields are optional; type-check each one only when present.
        for (const key of ['minGenerationSpans', 'maxGenerationSpans', 'minToolSpans', 'maxToolSpans', 'maxDurationMs'] as const) {
          if (e[key] !== undefined) {
            expect(e[key], `${scenario.id} ${key}`).toBeTypeOf('number');
          }
        }
        if (e.requiredTags !== undefined) {
          expect(e.requiredTags, `${scenario.id} requiredTags`).toBeInstanceOf(Array);
        }
        for (const key of ['hasOutput', 'tolerateToolErrors'] as const) {
          if (e[key] !== undefined) {
            expect(e[key], `${scenario.id} ${key}`).toBeTypeOf('boolean');
          }
        }
        // hasThinking, when present, can be null or boolean
        if (e.hasThinking !== undefined) {
          expect(
            e.hasThinking === null || typeof e.hasThinking === 'boolean',
            `${scenario.id} hasThinking must be null or boolean`,
          ).toBe(true);
        }
      }
    });

    it('min values do not exceed max values in expectations', async () => {
      for (const scenario of allScenarios) {
        const e = scenario.expectations;
        // Compare only when both bounds are set.
        if (e.minGenerationSpans !== undefined && e.maxGenerationSpans !== undefined) {
          expect(
            e.minGenerationSpans <= e.maxGenerationSpans,
            `${scenario.id}: minGenerationSpans (${e.minGenerationSpans}) > maxGenerationSpans (${e.maxGenerationSpans})`,
          ).toBe(true);
        }
        if (e.minToolSpans !== undefined && e.maxToolSpans !== undefined) {
          expect(
            e.minToolSpans <= e.maxToolSpans,
            `${scenario.id}: minToolSpans (${e.minToolSpans}) > maxToolSpans (${e.maxToolSpans})`,
          ).toBe(true);
        }
      }
    });

    it('all scenario ids are unique', async () => {
      const ids = allScenarios.map(s => s.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size, `Duplicate scenario ids: ${ids.filter((id, i) => ids.indexOf(id) !== i).join(', ')}`).toBe(ids.length);
    });

    it('maxDurationMs is reasonable (between 5s and 600s)', async () => {
      for (const scenario of allScenarios) {
        if (scenario.expectations.maxDurationMs === undefined) continue;
        // Long research / orchestration scenarios deliberately allow up to 10 min.
        expect(
          scenario.expectations.maxDurationMs,
          `${scenario.id}: maxDurationMs too low`,
        ).toBeGreaterThanOrEqual(5000);
        expect(
          scenario.expectations.maxDurationMs,
          `${scenario.id}: maxDurationMs too high`,
        ).toBeLessThanOrEqual(600000);
      }
    });
  });

  describe('simple-question scenarios', () => {
    it('exports a non-empty array', () => {
      expect(simpleQuestionScenarios).toBeInstanceOf(Array);
      expect(simpleQuestionScenarios.length).toBeGreaterThanOrEqual(3);
    });

    it('all scenarios have category "simple-question"', () => {
      for (const s of simpleQuestionScenarios) {
        expect(s.category).toBe('simple-question');
      }
    });

    it('expects zero tool spans for all simple questions', () => {
      for (const s of simpleQuestionScenarios) {
        expect(s.expectations.minToolSpans, `${s.id} should have minToolSpans=0`).toBe(0);
        expect(s.expectations.maxToolSpans, `${s.id} should have maxToolSpans=0`).toBe(0);
      }
    });

    it('expects at least 1 generation span', () => {
      for (const s of simpleQuestionScenarios) {
        expect(s.expectations.minGenerationSpans, `${s.id}`).toBeGreaterThanOrEqual(1);
      }
    });

    it('expects output from all simple questions', () => {
      for (const s of simpleQuestionScenarios) {
        expect(s.expectations.hasOutput, `${s.id}`).toBe(true);
      }
    });

    it('has hasThinking set to null for all scenarios', () => {
      for (const s of simpleQuestionScenarios) {
        expect(s.expectations.hasThinking, `${s.id}`).toBeNull();
      }
    });
  });

  describe('file-operations scenarios', () => {
    it('exports a non-empty array', () => {
      expect(fileOperationScenarios).toBeInstanceOf(Array);
      expect(fileOperationScenarios.length).toBeGreaterThanOrEqual(3);
    });

    it('all scenarios have category "file-operations"', () => {
      for (const s of fileOperationScenarios) {
        expect(s.category).toBe('file-operations');
      }
    });

    it('expects at least 1 tool span for file operations', () => {
      for (const s of fileOperationScenarios) {
        expect(s.expectations.minToolSpans, `${s.id}`).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('multi-tool scenarios', () => {
    it('exports a non-empty array', () => {
      expect(multiToolScenarios).toBeInstanceOf(Array);
      expect(multiToolScenarios.length).toBeGreaterThanOrEqual(3);
    });

    it('all scenarios have category "multi-tool"', () => {
      for (const s of multiToolScenarios) {
        expect(s.category).toBe('multi-tool');
      }
    });

    it('expects 2+ tool spans for multi-tool scenarios', () => {
      for (const s of multiToolScenarios) {
        expect(s.expectations.minToolSpans, `${s.id}`).toBeGreaterThanOrEqual(2);
      }
    });

    it('has longer maxDurationMs than simple scenarios', () => {
      for (const s of multiToolScenarios) {
        expect(s.expectations.maxDurationMs, `${s.id}`).toBeGreaterThanOrEqual(30000);
      }
    });
  });

  describe('error-cases scenarios', () => {
    it('exports a non-empty array', () => {
      expect(errorCaseScenarios).toBeInstanceOf(Array);
      expect(errorCaseScenarios.length).toBeGreaterThanOrEqual(2);
    });

    it('all scenarios have category "error-cases"', () => {
      for (const s of errorCaseScenarios) {
        expect(s.category).toBe('error-cases');
      }
    });

    it('expects output and tolerates tool errors', () => {
      for (const s of errorCaseScenarios) {
        expect(s.expectations.hasOutput, `${s.id} hasOutput`).toBe(true);
        expect(s.expectations.tolerateToolErrors, `${s.id} tolerateToolErrors`).toBe(true);
      }
    });
  });

  describe('index barrel export', () => {
    it('allScenarios contains all scenarios from every category', () => {
      const expectedTotal = categories.reduce(
        (sum, c) => sum + getScenariosByCategory(c).length,
        0,
      );
      expect(allScenarios.length).toBe(expectedTotal);
      expect(new Set(allScenarios.map(s => s.id)).size).toBe(allScenarios.length);
    });

    it('has at least 12 total scenarios', () => {
      expect(allScenarios.length).toBeGreaterThanOrEqual(12);
    });

    it('getScenariosByCategory returns correct results', () => {
      const simple = getScenariosByCategory('simple-question');
      expect(simple.length).toBe(simpleQuestionScenarios.length);
      for (const s of simple) {
        expect(s.category).toBe('simple-question');
      }
    });

    it('getScenariosByCategory returns empty array for unknown category', () => {
      const unknown = getScenariosByCategory('nonexistent-category');
      expect(unknown).toEqual([]);
    });

    it('getScenarioById returns correct scenario', () => {
      const first = allScenarios[0];
      const found = getScenarioById(first.id);
      expect(found).toBeDefined();
      expect(found?.id).toBe(first.id);
      expect(found?.prompt).toBe(first.prompt);
    });

    it('getScenarioById returns undefined for unknown id', () => {
      const found = getScenarioById('nonexistent-scenario-id');
      expect(found).toBeUndefined();
    });

    it('categories includes the 4 original categories', () => {
      expect(categories).toContain('simple-question');
      expect(categories).toContain('file-operations');
      expect(categories).toContain('multi-tool');
      expect(categories).toContain('error-cases');
      expect(new Set(categories).size).toBe(categories.length);
    });
  });
});
