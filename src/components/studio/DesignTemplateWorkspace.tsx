'use client';

import { useCallback, useState } from 'react';
import { FileCode2, Layers, Loader2, Play } from 'lucide-react';
import { startDesignTemplateInChat } from '@/lib/studio/studioActions';
import type { StudioDesignTemplate } from '@/lib/studio/designTemplates';
import { StudioEmptyState } from './StudioEmptyState';
import { StudioMetaStrip, MetaChip, MetaField } from './StudioMetaStrip';

interface DesignTemplateWorkspaceProps {
  template: StudioDesignTemplate | null;
}

function labelForArtifactKind(kind: StudioDesignTemplate['artifactKind']): string {
  return kind.replace(/-/g, ' ');
}

export function DesignTemplateWorkspace({ template }: DesignTemplateWorkspaceProps) {
  const [usingTemplate, setUsingTemplate] = useState(false);

  const handleUse = useCallback(() => {
    if (!template || usingTemplate) return;
    setUsingTemplate(true);
    startDesignTemplateInChat(template).finally(() => setUsingTemplate(false));
  }, [template, usingTemplate]);

  if (!template) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-orion-bg">
        <StudioEmptyState
          icon={Layers}
          title="Select a resource"
          hint="Choose a template resource on the left to provide it to your next artifact chat."
        />
      </div>
    );
  }

  const sourceLabel = template.source === 'user' ? 'Yours' : 'Built-in';
  const kindLabel = labelForArtifactKind(template.artifactKind);

  return (
    <div className="flex h-full min-h-0 flex-col bg-orion-bg">
      <div className="px-8 pt-6">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-6 bg-orion-gold/10 text-orion-gold">
            <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.8} />
          </span>
          <h1 className="font-serif text-[26px] leading-none text-orion-fg">{template.name}</h1>
          <span className="ml-1 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[10px] font-medium text-orion-fg-muted">
            {sourceLabel}
          </span>
        </div>
        <p
          className="mb-4 mt-2.5 line-clamp-3 text-[13.5px] leading-relaxed text-orion-fg-muted"
          style={{ maxWidth: 720 }}
          title={template.description}
        >
          {template.description}
        </p>
      </div>

      <StudioMetaStrip>
        <MetaField label="Type">
          <MetaChip tone="gold">{kindLabel}</MetaChip>
        </MetaField>
        <MetaField label="Mode">
          <span className="text-[12.5px] text-orion-fg-muted">
            {template.facets.mode ?? 'template'}
          </span>
        </MetaField>
        <MetaField label="Delivery">
          <MetaChip tone="success">Provided on use</MetaChip>
        </MetaField>
        {template.tags.length > 0 && (
          <MetaField label="Tags">
            {template.tags.map((tag) => (
              <MetaChip key={tag} tone="muted">
                {tag}
              </MetaChip>
            ))}
          </MetaField>
        )}
      </StudioMetaStrip>

      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="flex max-w-[720px] flex-col gap-4">
          <div className="border border-orion-border-subtle bg-orion-bg-secondary p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-[14px] font-semibold text-orion-fg">Use this resource</h2>
                <p className="mt-1 text-[12.5px] leading-relaxed text-orion-fg-subtle">
                  Starts a chat and provides this artifact recipe only for that request.
                </p>
              </div>
              <button
                type="button"
                data-testid="use-design-template"
                onClick={handleUse}
                disabled={usingTemplate}
                className="inline-flex items-center gap-1.5 rounded-6 bg-orion-gold px-3 py-1.5 text-[12px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {usingTemplate ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" strokeWidth={2} />
                )}
                Use
              </button>
            </div>
            <p className="text-[11.5px] text-orion-fg-faint">Query-scoped resource · {kindLabel}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
