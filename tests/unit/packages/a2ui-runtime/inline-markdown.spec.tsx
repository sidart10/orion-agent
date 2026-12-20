/**
 * Inline Markdown Tests — defensive rendering of model-authored strings
 * in the question card (PLAN-askuserquestion-v2 follow-up: "the bold and
 * all of that is weird").
 */

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import {
  renderInlineMarkdown,
  stripInlineMarkdown,
} from '@a2ui-runtime/renderer/inline-markdown';

describe('renderInlineMarkdown', () => {
  it('passes plain text through untouched (same string reference)', () => {
    const text = 'Which deployment target should I use?';
    expect(renderInlineMarkdown(text)).toBe(text);
  });

  it('renders **bold** as a semibold strong, no literal asterisks', () => {
    const { container } = render(<p>{renderInlineMarkdown('Use **staging** first')}</p>);
    expect(container.textContent).toBe('Use staging first');
    const strong = container.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong!.textContent).toBe('staging');
    expect(strong!.className).toContain('font-semibold');
  });

  it('renders *emphasis* as font-medium WITHOUT italics (design lock)', () => {
    const { container } = render(<p>{renderInlineMarkdown('This is *important* now')}</p>);
    expect(container.textContent).toBe('This is important now');
    expect(container.querySelector('em')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
    const span = container.querySelector('span.font-medium');
    expect(span).not.toBeNull();
    expect(span!.textContent).toBe('important');
  });

  it('renders `code` as an Inter chip, never mono (design lock)', () => {
    const { container } = render(<p>{renderInlineMarkdown('Delete `config.yaml`?')}</p>);
    expect(container.textContent).toBe('Delete config.yaml?');
    const code = container.querySelector('code');
    expect(code).not.toBeNull();
    expect(code!.className).toContain('font-sans');
    expect(code!.className).toContain('bg-orion-bg-tertiary');
  });

  it('renders __bold__ and _em_ underscore forms', () => {
    const { container } = render(<p>{renderInlineMarkdown('__Really__ do _this_')}</p>);
    expect(container.textContent).toBe('Really do this');
    expect(container.querySelector('strong')!.textContent).toBe('Really');
  });

  it('leaves math and stray markers alone', () => {
    expect(renderInlineMarkdown('2 * 3 = 6')).toBe('2 * 3 = 6');
    const { container } = render(<p>{renderInlineMarkdown('a ** dangling marker')}</p>);
    expect(container.textContent).toBe('a ** dangling marker');
  });

  it('handles multiple tokens in one string', () => {
    const { container } = render(
      <p>{renderInlineMarkdown('**Yes** — run `npm test` on *every* change')}</p>,
    );
    expect(container.textContent).toBe('Yes — run npm test on every change');
    expect(container.querySelectorAll('strong')).toHaveLength(1);
    expect(container.querySelectorAll('code')).toHaveLength(1);
  });
});

describe('stripInlineMarkdown', () => {
  it('passes plain text through untouched', () => {
    expect(stripInlineMarkdown('Pick a bundler')).toBe('Pick a bundler');
  });

  it('strips bold, emphasis, and code markers', () => {
    expect(stripInlineMarkdown('Use **staging** with `flags` *now*')).toBe(
      'Use staging with flags now',
    );
    expect(stripInlineMarkdown('__Really__ do _this_')).toBe('Really do this');
  });

  it('strips a leading ATX heading marker', () => {
    expect(stripInlineMarkdown('## Which option?')).toBe('Which option?');
  });

  it('leaves math and dangling markers alone', () => {
    expect(stripInlineMarkdown('2 * 3 = 6')).toBe('2 * 3 = 6');
    expect(stripInlineMarkdown('a ** dangling marker')).toBe('a ** dangling marker');
  });
});
