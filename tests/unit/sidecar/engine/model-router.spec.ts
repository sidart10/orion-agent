/**
 * Model Router Tests
 *
 * Task 5 collapses the routing choke point onto the fail-closed Pi resolver.
 * Every valid descriptor is Pi; bare Claude ids use Orion's Credits/BYOK
 * transport while explicit anthropic ids retain subscription OAuth semantics.
 */

import { describe, expect, it } from 'vitest';

import {
  routeModel,
  isOpenAiResponsesModel,
  OPENAI_RESPONSES_API_PROVIDERS,
} from '../../../../src-tauri/sidecar/engine/model-router.mjs';
import { PiModelRouteError } from '../../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';
import { DEFAULT_MODEL } from '../../../../src-tauri/sidecar/config/constants.mjs';

describe('model-router', () => {
  it.each([
    [
      'bare Claude',
      'claude-sonnet-4-6',
      {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      },
    ],
    [
      'Claude 1M variant',
      'claude-opus-4-6[1m]',
      {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-opus-4-6',
        wants1M: true,
      },
    ],
    [
      'explicit Anthropic subscription',
      'anthropic/claude-sonnet-4-6',
      {
        engine: 'pi',
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      },
    ],
    [
      'non-Anthropic provider',
      'google/gemini-3-pro-preview',
      {
        engine: 'pi',
        provider: 'google',
        modelId: 'gemini-3-pro-preview',
        wants1M: false,
      },
    ],
  ])('routes %s through Pi with provider/model/context semantics intact', (_label, id, expected) => {
    expect(routeModel(id)).toEqual(expected);
  });

  it('is unconditional — every claude model routes through Pi', () => {
    expect(routeModel('claude-sonnet-4-6')).toEqual({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-sonnet-4-6',
      wants1M: false,
    });
  });

  it('maps missing input to the default bare-Claude Pi route', () => {
    expect(routeModel(undefined as unknown as string)).toEqual({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: DEFAULT_MODEL,
      wants1M: false,
    });
  });

  it.each(['gpt-4o', 'unknown', 'huggingface/gpt2', 'pi:openai'])(
    'fails closed for an unroutable model string: %s',
    (id) => {
      expect(() => routeModel(id)).toThrow(PiModelRouteError);
    },
  );
});

describe('isOpenAiResponsesModel', () => {
  it.each([
    'openai/gpt-4o',
    'openai-codex/gpt-5.4',
    'azure-openai-responses/gpt-4o',
  ])('recognizes strict Responses-API route %s', (id) => {
    expect(isOpenAiResponsesModel(routeModel(id))).toBe(true);
  });

  it.each([
    'claude-sonnet-4-6',
    'anthropic/claude-sonnet-4-6',
    'google/gemini-2.5-flash',
    'openrouter/openai/gpt-4o-mini',
  ])('does not classify non-Responses Pi route %s as strict', (id) => {
    expect(isOpenAiResponsesModel(routeModel(id))).toBe(false);
  });

  it.each([null, undefined, {}, { engine: 'pi' }, 42, 'openai/gpt-4o'])(
    'returns false for malformed descriptor %j',
    (descriptor) => {
      expect(isOpenAiResponsesModel(descriptor as never)).toBe(false);
    },
  );

  it('contains exactly the three documented strict-validator providers', () => {
    expect([...OPENAI_RESPONSES_API_PROVIDERS]).toEqual([
      'openai',
      'openai-codex',
      'azure-openai-responses',
    ]);
  });
});
