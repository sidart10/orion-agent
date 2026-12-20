/**
 * A2UI Text Component
 *
 * Renders text with variant-based typography mapping to Orion tokens.
 */
import type { ComponentRendererProps } from '@a2ui-runtime/core/types';
import { getComponentProps } from '@a2ui-runtime/core/types';
import type { ContentBinding } from '@a2ui-runtime/core/types';
import { a2uiRegistry } from '@a2ui-runtime/core/registry';
import { resolveBinding } from '@a2ui-runtime/renderer/A2UIRenderer';
import { renderInlineMarkdown } from '@a2ui-runtime/renderer/inline-markdown';
import { cn } from '@/lib/utils';

interface TextProps {
  text: ContentBinding;
  variant: 'h1' | 'h2' | 'h3' | 'body' | 'caption';
}

// Inter (font-sans) throughout — Cardo scope is H1 + brand only (design lock),
// and in-surface prompts/headings are neither. Body is the question prompt.
const VARIANT_CLASSES: Record<TextProps['variant'], string> = {
  h1: 'text-xl font-sans font-semibold text-orion-fg',
  h2: 'text-lg font-sans font-semibold text-orion-fg',
  h3: 'text-base font-sans font-medium text-orion-fg',
  body: 'text-[14px] font-sans text-orion-fg leading-relaxed',
  caption: 'text-[10px] uppercase tracking-[0.14em] font-medium text-orion-fg-muted',
};

const VARIANT_TAG: Record<TextProps['variant'], string> = {
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  body: 'p',
  caption: 'span',
};

function A2UIText({ component, state }: ComponentRendererProps) {
  const props = getComponentProps<TextProps>(component.component);
  const variant = props.variant ?? 'body';
  const Tag = VARIANT_TAG[variant] as keyof React.JSX.IntrinsicElements;
  const content = resolveBinding(props.text, state);

  // Models emit inline markdown in prompts despite instructions — render
  // **bold** / *em* / `code` as styled spans instead of literal markers
  // (PLAN-askuserquestion-v2 follow-up; single-line copy, not a document).
  return <Tag className={cn(VARIANT_CLASSES[variant])}>{renderInlineMarkdown(content)}</Tag>;
}

a2uiRegistry.register('Text', A2UIText);
