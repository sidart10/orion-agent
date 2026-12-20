/**
 * Pi Model Resolver Tests
 *
 * resolvePiModelRoute() is the fail-closed Pi-only resolver: every input maps
 * to a Pi route or throws PiModelRouteError. It never returns engine 'sdk'.
 *
 * Contract (Spec 3 brief §3):
 *   - missing/non-string/empty  -> DEFAULT_MODEL -> orion-anthropic route
 *   - trailing '[1m]'           -> stripped, wants1M: true (resolver OWNS the
 *     strip: cron/autopilot/ccw/memory-distillation never pre-strip)
 *   - 'claude' / 'claude-*'     -> provider 'orion-anthropic'
 *   - 'pi:provider/model'       -> Pi passthrough; malformed 'pi:' THROWS
 *   - 'provider/model' known    -> Pi passthrough (PI_PROVIDERS + orion-anthropic)
 *   - unknown provider / bare non-claude id -> THROWS (no silent SDK fallback)
 */

import { describe, it, expect } from 'vitest';

import {
  resolvePiModelRoute,
  PiModelRouteError,
} from '../../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';
import { DEFAULT_MODEL } from '../../../../src-tauri/sidecar/config/constants.mjs';

describe('pi-model-resolver', () => {
  describe('bare claude ids -> orion-anthropic', () => {
    it('routes claude-sonnet-4-6 to orion-anthropic', () => {
      expect(resolvePiModelRoute('claude-sonnet-4-6')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      });
    });

    it('routes claude-opus-4-8 to orion-anthropic', () => {
      expect(resolvePiModelRoute('claude-opus-4-8')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-opus-4-8',
        wants1M: false,
      });
    });

    it('routes claude-haiku-4-5-20251001 (runtime-only cron default) to orion-anthropic', () => {
      expect(resolvePiModelRoute('claude-haiku-4-5-20251001')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-haiku-4-5-20251001',
        wants1M: false,
      });
    });

    it('routes bare "claude" to orion-anthropic with DEFAULT_MODEL', () => {
      expect(resolvePiModelRoute('claude')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: DEFAULT_MODEL,
        wants1M: false,
      });
    });
  });

  describe('[1m] suffix — resolver owns the strip', () => {
    it('strips [1m] and sets wants1M on interactive-style ids', () => {
      expect(resolvePiModelRoute('claude-sonnet-4-6[1m]')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: true,
      });
    });

    it('strips [1m] on cron-style raw unstripped input (claude-opus-4-8[1m])', () => {
      // cron/autopilot/ccw/memory-distillation never pre-strip — the resolver
      // must handle the raw suffixed id itself.
      expect(resolvePiModelRoute('claude-opus-4-8[1m]')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-opus-4-8',
        wants1M: true,
      });
    });

    it('THROWS for [1m] on a non-1M-capable claude id (haiku)', () => {
      // Fail closed (verify finding 2): the bundled claude-haiku descriptor
      // is 200K with NO compat.forceAdaptiveThinking — a [1m] clone would
      // clobber pi-ai's interleaved-thinking beta with the context-1m beta,
      // send it to a 200K model, and report a 1M gauge against 200K wire
      // reality. The resolver rejects the request instead.
      expect(() => resolvePiModelRoute('claude-haiku-4-5-20251001[1m]')).toThrow(
        PiModelRouteError,
      );
      let caught: unknown;
      try {
        resolvePiModelRoute('claude-haiku-4-5-20251001[1m]');
      } catch (error) {
        caught = error;
      }
      expect((caught as { code: string }).code).toBe('PI_MODEL_ROUTE_INVALID');
    });

    it('THROWS for [1m] on a non-capable id via the orion-anthropic passthrough too', () => {
      expect(() => resolvePiModelRoute('orion-anthropic/claude-haiku-4-5-20251001[1m]')).toThrow(
        PiModelRouteError,
      );
    });

    it('carries wants1M inertly on non-orion-anthropic routes', () => {
      // wants1M is only CONSUMED on the orion-anthropic path; elsewhere it is
      // carried-but-inert so downstream destructurers see a stable shape.
      expect(resolvePiModelRoute('google/gemini-3-pro-preview[1m]')).toEqual({
        engine: 'pi',
        provider: 'google',
        modelId: 'gemini-3-pro-preview',
        wants1M: true,
      });
    });
  });

  describe('missing input -> DEFAULT_MODEL (absent = default, garbage = throw)', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['empty string', ''],
      ['whitespace-only string', '   '],
      ['number', 42],
    ])('maps %s to the DEFAULT_MODEL orion-anthropic route', (_label, input) => {
      expect(resolvePiModelRoute(input as unknown as string)).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: DEFAULT_MODEL,
        wants1M: false,
      });
    });
  });

  describe('pi: prefix passthrough', () => {
    it('routes pi:openai/gpt-4o', () => {
      expect(resolvePiModelRoute('pi:openai/gpt-4o')).toEqual({
        engine: 'pi',
        provider: 'openai',
        modelId: 'gpt-4o',
        wants1M: false,
      });
    });

    it('keeps embedded slashes in the modelId (first-slash split)', () => {
      expect(resolvePiModelRoute('pi:openrouter/meta-llama/llama-3.1-70b')).toEqual({
        engine: 'pi',
        provider: 'openrouter',
        modelId: 'meta-llama/llama-3.1-70b',
        wants1M: false,
      });
    });

    it.each([
      ['no slash', 'pi:openai'],
      ['empty model', 'pi:openai/'],
      ['empty provider', 'pi:/gpt-4o'],
      ['empty rest', 'pi:'],
    ])('THROWS PiModelRouteError for malformed pi: input (%s)', (_label, input) => {
      expect(() => resolvePiModelRoute(input)).toThrow(PiModelRouteError);
    });
  });

  describe('provider/model passthrough', () => {
    it('routes google/gemini-3-pro-preview', () => {
      expect(resolvePiModelRoute('google/gemini-3-pro-preview')).toEqual({
        engine: 'pi',
        provider: 'google',
        modelId: 'gemini-3-pro-preview',
        wants1M: false,
      });
    });

    it('routes openrouter ids with embedded slashes', () => {
      expect(resolvePiModelRoute('openrouter/meta-llama/llama-4-scout')).toEqual({
        engine: 'pi',
        provider: 'openrouter',
        modelId: 'meta-llama/llama-4-scout',
        wants1M: false,
      });
    });

    it('routes anthropic/claude-sonnet-4-6 to the EXPLICIT anthropic OAuth provider (not orion-anthropic)', () => {
      // D2: the explicit anthropic/ OAuth route is deliberately untouched —
      // only BARE claude ids rewrite to orion-anthropic.
      expect(resolvePiModelRoute('anthropic/claude-sonnet-4-6')).toEqual({
        engine: 'pi',
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      });
    });

    it('accepts orion-anthropic/<id> input (routed strings are idempotent on re-entry)', () => {
      expect(resolvePiModelRoute('orion-anthropic/claude-sonnet-4-6')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      });
    });
  });

  describe('fail-closed throws (present-but-garbage)', () => {
    it('THROWS for unknown provider (huggingface/gpt2)', () => {
      expect(() => resolvePiModelRoute('huggingface/gpt2')).toThrow(PiModelRouteError);
    });

    it('THROWS for bare non-claude id (gpt-4o)', () => {
      expect(() => resolvePiModelRoute('gpt-4o')).toThrow(PiModelRouteError);
    });

    it('THROWS for arbitrary junk (unknown)', () => {
      expect(() => resolvePiModelRoute('unknown')).toThrow(PiModelRouteError);
    });

    it('does not treat "claudette/v1" as Claude — unknown provider throws', () => {
      expect(() => resolvePiModelRoute('claudette/v1')).toThrow(PiModelRouteError);
    });

    it('error carries code PI_MODEL_ROUTE_INVALID and the original input', () => {
      let caught: unknown;
      try {
        resolvePiModelRoute('gpt-4o');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(PiModelRouteError);
      expect(caught).toBeInstanceOf(Error);
      const err = caught as Error & { code: string; model: string };
      expect(err.code).toBe('PI_MODEL_ROUTE_INVALID');
      expect(err.model).toBe('gpt-4o');
      expect(err.name).toBe('PiModelRouteError');
    });
  });

  describe('edge cases', () => {
    it('trims whitespace before classification', () => {
      expect(resolvePiModelRoute('  google/gemini-3-pro-preview  ')).toEqual({
        engine: 'pi',
        provider: 'google',
        modelId: 'gemini-3-pro-preview',
        wants1M: false,
      });
    });

    it('trims whitespace around a suffixed claude id', () => {
      expect(resolvePiModelRoute('  claude-opus-4-8[1m]  ')).toEqual({
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-opus-4-8',
        wants1M: true,
      });
    });

    it('NEVER returns engine sdk for any input class', () => {
      const inputs = [
        'claude-sonnet-4-6',
        'claude-sonnet-4-6[1m]',
        'claude',
        'pi:openai/gpt-4o',
        'google/gemini-3-pro-preview',
        'orion-anthropic/claude-opus-4-8',
        undefined,
        null,
        '',
      ];
      for (const input of inputs) {
        const route = resolvePiModelRoute(input as unknown as string);
        expect(route.engine, `input=${String(input)}`).toBe('pi');
      }
    });
  });
});
