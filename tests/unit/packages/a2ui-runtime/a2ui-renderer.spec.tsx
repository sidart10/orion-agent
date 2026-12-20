/**
 * A2UI Renderer + Component Tests
 *
 * Tests the A2UIRenderer, resolveBinding, and all 5 component renderers:
 * Text, Button, ChoicePicker, TextField, Card.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

import type { SurfaceUpdate, UserAction, ContentBinding } from '@a2ui-runtime/core/types';
import { a2uiRegistry } from '@a2ui-runtime/core/registry';

// Side-effect: registers all component renderers
import '@a2ui-runtime/renderer/components';
import { A2UIRenderer, resolveBinding } from '@a2ui-runtime/renderer/A2UIRenderer';

// ──────────────────────────────────────────────────────────────
// resolveBinding
// ──────────────────────────────────────────────────────────────

describe('resolveBinding', () => {
  it('resolves a literal string binding', () => {
    const binding: ContentBinding = { literalString: 'Hello world' };
    expect(resolveBinding(binding, {})).toBe('Hello world');
  });

  it('resolves a path binding from state', () => {
    const binding: ContentBinding = { path: '/name' };
    expect(resolveBinding(binding, { name: 'Orion' })).toBe('Orion');
  });

  it('returns empty string for missing path', () => {
    const binding: ContentBinding = { path: '/missing' };
    expect(resolveBinding(binding, {})).toBe('');
  });

  it('resolves nested path', () => {
    const binding: ContentBinding = { path: '/user/email' };
    const state = { user: { email: 'test@example.com' } };
    expect(resolveBinding(binding, state)).toBe('test@example.com');
  });
});

// ──────────────────────────────────────────────────────────────
// Component Registration
// ──────────────────────────────────────────────────────────────

describe('Component Registration', () => {
  it('registers all 4 component types (Card pruned — D10, PLAN-askuserquestion-v2 1a.5)', () => {
    const types = a2uiRegistry.types();
    expect(types).toContain('Text');
    expect(types).toContain('Button');
    expect(types).toContain('ChoicePicker');
    expect(types).toContain('TextField');
    expect(types).not.toContain('Card');
  });
});

// ──────────────────────────────────────────────────────────────
// A2UIRenderer
// ──────────────────────────────────────────────────────────────

describe('A2UIRenderer', () => {
  const onAction = vi.fn();

  beforeEach(() => {
    onAction.mockClear();
  });

  it('renders a surface with a Text component', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'test-1',
      components: [
        {
          id: 'text-1',
          component: { Text: { text: { literalString: 'Hello' }, variant: 'body' } },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    expect(screen.getByText('Hello')).toBeDefined();
  });

  it('renders multiple components', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'test-2',
      components: [
        { id: 'text-1', component: { Text: { text: { literalString: 'Title' }, variant: 'h1' } } },
        {
          id: 'text-2',
          component: { Text: { text: { literalString: 'Body text' }, variant: 'body' } },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    expect(screen.getByText('Title')).toBeDefined();
    expect(screen.getByText('Body text')).toBeDefined();
  });

  it('passes className to wrapper', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'test-3',
      components: [],
      displayMode: 'anchor',
    };

    const { container } = render(
      <A2UIRenderer surface={surface} onAction={onAction} className="mt-4" />,
    );
    expect(container.firstElementChild?.className).toContain('mt-4');
  });

  it('skips unknown component types gracefully', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'test-4',
      components: [{ id: 'unknown-1', component: { UnknownWidget: { foo: 'bar' } } as never }],
      displayMode: 'anchor',
    };

    // Should not throw
    const { container } = render(<A2UIRenderer surface={surface} onAction={onAction} />);
    expect(container.firstElementChild?.children.length).toBe(0);
  });
});

// ──────────────────────────────────────────────────────────────
// A2UIText
// ──────────────────────────────────────────────────────────────

describe('A2UIText', () => {
  const onAction = vi.fn();

  it('renders body variant with correct classes', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'text-test',
      components: [
        {
          id: 't1',
          component: { Text: { text: { literalString: 'Body text' }, variant: 'body' } },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const el = screen.getByText('Body text');
    expect(el.className).toContain('text-[14px]');
    expect(el.className).toContain('font-sans');
    expect(el.className).toContain('text-orion-fg');
  });

  it('renders h1 variant with sans font', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'text-h1',
      components: [
        { id: 't1', component: { Text: { text: { literalString: 'Heading' }, variant: 'h1' } } },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const el = screen.getByText('Heading');
    expect(el.className).toContain('text-xl');
    expect(el.className).toContain('font-sans');
  });

  it('renders caption variant with muted text', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'text-caption',
      components: [
        { id: 't1', component: { Text: { text: { literalString: 'Small' }, variant: 'caption' } } },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const el = screen.getByText('Small');
    expect(el.className).toContain('text-[10px]');
    expect(el.className).toContain('text-orion-fg-muted');
  });

  it('resolves text from state binding', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'text-binding',
      components: [
        { id: 't1', component: { Text: { text: { path: '/title' }, variant: 'body' } } },
      ],
      initialState: { title: 'Dynamic Title' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    expect(screen.getByText('Dynamic Title')).toBeDefined();
  });
});

// ──────────────────────────────────────────────────────────────
// A2UIButton
// ──────────────────────────────────────────────────────────────

describe('A2UIButton', () => {
  const onAction = vi.fn();

  beforeEach(() => {
    onAction.mockClear();
  });

  it('renders a primary button', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'btn-test',
      components: [
        {
          id: 'b1',
          component: {
            Button: {
              label: { literalString: 'Submit' },
              variant: 'primary',
              action: { event: { name: 'submit' } },
            },
          },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const btn = screen.getByRole('button', { name: 'Submit' });
    expect(btn).toBeDefined();
  });

  it('fires onAction with event name on click', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'btn-action',
      components: [
        {
          id: 'b1',
          component: {
            Button: {
              label: { literalString: 'Go' },
              variant: 'primary',
              action: { event: { name: 'confirm', context: { key: 'value' } } },
            },
          },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onAction).toHaveBeenCalledWith({ name: 'confirm', context: { key: 'value' } });
  });

  it('renders disabled button', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'btn-disabled',
      components: [
        {
          id: 'b1',
          component: {
            Button: {
              label: { literalString: 'Disabled' },
              variant: 'primary',
              action: { event: { name: 'noop' } },
              disabled: true,
            },
          },
        },
      ],
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const btn = screen.getByRole('button', { name: 'Disabled' });
    expect(btn).toHaveProperty('disabled', true);
  });

  it('resolves DataBinding values in action context against state', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'btn-binding-ctx',
      components: [
        {
          id: 'b1',
          component: {
            Button: {
              label: { literalString: 'Send' },
              variant: 'primary',
              action: {
                event: {
                  name: 'send',
                  context: { selection: { path: '/chosen' } as unknown },
                },
              },
            },
          },
        },
      ],
      initialState: { chosen: 'option-a' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAction).toHaveBeenCalledWith({ name: 'send', context: { selection: 'option-a' } });
  });
});

// ──────────────────────────────────────────────────────────────
// A2UIChoicePicker
// ──────────────────────────────────────────────────────────────

describe('A2UIChoicePicker', () => {
  const onAction = vi.fn();

  beforeEach(() => {
    onAction.mockClear();
  });

  function makeSurface(maxSelections?: number, initialSelections: string[] = []): SurfaceUpdate {
    return {
      surfaceId: 'choice-test',
      components: [
        {
          id: 'cp1',
          component: {
            ChoicePicker: {
              options: [
                { label: 'Alpha', value: 'a' },
                { label: 'Beta', value: 'b' },
                { label: 'Gamma', value: 'c' },
              ],
              selections: { path: '/selections' },
              ...(maxSelections !== undefined ? { maxAllowedSelections: maxSelections } : {}),
            },
          },
        },
      ],
      initialState: { selections: initialSelections },
      displayMode: 'anchor',
    };
  }

  it('renders all options', () => {
    render(<A2UIRenderer surface={makeSurface()} onAction={onAction} />);
    expect(screen.getByText('Alpha')).toBeDefined();
    expect(screen.getByText('Beta')).toBeDefined();
    expect(screen.getByText('Gamma')).toBeDefined();
  });

  it('renders a radio/checkbox indicator glyph per option', () => {
    // Numbered 01/02/03 badges were replaced by radio (single) / checkbox
    // (multi) glyphs — one indicator per option row.
    render(<A2UIRenderer surface={makeSurface()} onAction={onAction} />);
    expect(screen.getAllByTestId('choice-indicator')).toHaveLength(3);
  });

  it('single-select: clicking option selects it without auto-firing confirm', () => {
    // Single-select no longer auto-fires confirm on click — it only sets the
    // selection. Confirmation is a deliberate Submit click (mockup + AI-WITH-YOU).
    render(<A2UIRenderer surface={makeSurface(1)} onAction={onAction} />);
    fireEvent.click(screen.getByText('Beta'));
    // No confirm action is dispatched from the picker itself
    expect(onAction).not.toHaveBeenCalled();
    // The clicked option is now marked selected
    const options = screen.getAllByRole('radio');
    expect(options[1].getAttribute('aria-checked')).toBe('true');
  });

  it('multi-select: clicking toggles selection without auto-submit', () => {
    render(<A2UIRenderer surface={makeSurface()} onAction={onAction} />);
    fireEvent.click(screen.getByText('Alpha'));
    // No auto-submit in multi-select
    expect(onAction).not.toHaveBeenCalled();
  });

  it('uses role="radiogroup" for single-select', () => {
    render(<A2UIRenderer surface={makeSurface(1)} onAction={onAction} />);
    expect(screen.getByRole('radiogroup')).toBeDefined();
  });

  it('uses role="group" for multi-select', () => {
    render(<A2UIRenderer surface={makeSurface()} onAction={onAction} />);
    expect(screen.getByRole('group')).toBeDefined();
  });

  it('renders pre-selected items with selected styling', () => {
    render(<A2UIRenderer surface={makeSurface(undefined, ['a'])} onAction={onAction} />);
    // The first option should be marked as checked
    const options = screen.getAllByRole('checkbox');
    expect(options[0].getAttribute('aria-checked')).toBe('true');
    expect(options[1].getAttribute('aria-checked')).toBe('false');
  });

  it('keyboard Escape does NOT fire skip from the picker (D5 1a.3 — window guard is the single Esc owner)', () => {
    render(<A2UIRenderer surface={makeSurface()} onAction={onAction} />);
    const group = screen.getByRole('group');
    fireEvent.keyDown(group, { key: 'Escape' });
    // The former component-level Escape branch double-fired skip alongside
    // the window-level listener in A2UIQuestionSurface. Removed in 1a.3.
    expect(onAction).not.toHaveBeenCalled();
  });
});

// ──────────────────────────────────────────────────────────────
// A2UITextField
// ──────────────────────────────────────────────────────────────

describe('A2UITextField', () => {
  const onAction = vi.fn();

  it('renders an input with placeholder', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'tf-test',
      components: [
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/name' },
              placeholder: 'Enter name',
            },
          },
        },
      ],
      initialState: { name: '' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const input = screen.getByPlaceholderText('Enter name');
    expect(input).toBeDefined();
  });

  it('renders label when provided', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'tf-label',
      components: [
        {
          id: 'tf1',
          component: {
            TextField: {
              label: { literalString: 'Your Name' },
              text: { path: '/name' },
            },
          },
        },
      ],
      initialState: { name: '' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    expect(screen.getByPlaceholderText('Your Name')).toBeDefined();
  });

  it('binds input value to state', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'tf-value',
      components: [
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/name' },
              placeholder: 'Type here',
            },
          },
        },
      ],
      initialState: { name: 'Initial' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const input = screen.getByPlaceholderText('Type here') as HTMLInputElement;
    expect(input.value).toBe('Initial');
  });

  it('updates state on input change', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'tf-change',
      components: [
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/name' },
              placeholder: 'Type here',
            },
          },
        },
      ],
      initialState: { name: '' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const input = screen.getByPlaceholderText('Type here') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'New value' } });
    expect(input.value).toBe('New value');
  });

  it('has correct styling classes', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'tf-style',
      components: [
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/val' },
              placeholder: 'styled',
            },
          },
        },
      ],
      initialState: { val: '' },
      displayMode: 'anchor',
    };

    render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const input = screen.getByPlaceholderText('styled');
    expect(input.className).toContain('bg-transparent');
    expect(input.className).toContain('font-sans');
    expect(input.className).toContain('text-orion-fg');
  });
});

// ──────────────────────────────────────────────────────────────
// Design Token Compliance
// ──────────────────────────────────────────────────────────────

describe('Design Token Compliance', () => {
  const onAction = vi.fn();

  it('no component uses plain Tailwind rounded-* classes (carve-out radius classes are allowed)', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'token-check',
      components: [
        { id: 't1', component: { Text: { text: { literalString: 'Text' }, variant: 'body' } } },
        {
          id: 'b1',
          component: {
            Button: {
              label: { literalString: 'Click' },
              variant: 'primary',
              action: { event: { name: 'click' } },
            },
          },
        },
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/val' },
              placeholder: 'input',
            },
          },
        },
      ],
      initialState: { val: '' },
      displayMode: 'anchor',
    };

    const { container } = render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const allElements = container.querySelectorAll('*');
    // Carve-out radius classes are the ONLY working radius mechanism (globals.css
    // attribute selectors); plain Tailwind rounded-* utilities are silently
    // stripped/zeroed, so they remain banned.
    const ALLOWED_RADIUS = new Set([
      'rounded-none',
      'rounded-card',
      'rounded-pill',
      'rounded-dot',
      'rounded-2',
      'rounded-4',
      'rounded-6',
      'rounded-10',
      'rounded-12',
      'rounded-userbubble',
    ]);
    for (const el of allElements) {
      const className = (el as HTMLElement).className;
      if (typeof className === 'string') {
        const matches = className.match(/rounded-[\w-]+/g) ?? [];
        const banned = matches.filter((m) => !ALLOWED_RADIUS.has(m));
        expect(banned).toEqual([]);
      }
    }
  });

  it('no component uses dark: variant classes', () => {
    const surface: SurfaceUpdate = {
      surfaceId: 'dark-check',
      components: [
        { id: 't1', component: { Text: { text: { literalString: 'Text' }, variant: 'body' } } },
        {
          id: 'tf1',
          component: {
            TextField: {
              text: { path: '/val' },
              placeholder: 'input',
            },
          },
        },
      ],
      initialState: { val: '' },
      displayMode: 'anchor',
    };

    const { container } = render(<A2UIRenderer surface={surface} onAction={onAction} />);
    const allElements = container.querySelectorAll('*');
    for (const el of allElements) {
      const className = (el as HTMLElement).className;
      if (typeof className === 'string') {
        expect(className).not.toMatch(/dark:/);
      }
    }
  });
});
