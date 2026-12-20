'use client';

/**
 * BugReportModal
 *
 * Collects category, description, and optional sanitized diagnostics
 * (version, platform) and opens a pre-filled GitHub Issue or copies
 * the formatted report to the clipboard — 100% local, zero proxy required.
 */

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

const GITHUB_ISSUES_URL = 'https://github.com/sidart10/orion-agent/issues/new';

const CATEGORIES = [
  'Bug/crash',
  'Feature not working',
  'Suggestion',
  'Other',
] as const;

type Category = (typeof CATEGORIES)[number];

interface BugReportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

async function buildDiagnosticsMarkdown(): Promise<string> {
  let appVersion = 'dev';
  try {
    if (typeof window !== 'undefined' && '__TAURI__' in window) {
      const { getVersion } = await import('@tauri-apps/api/app');
      appVersion = await getVersion();
    }
  } catch {
    // Non-Tauri environment
  }
  const platform = typeof navigator !== 'undefined' ? navigator.platform || 'unknown' : 'unknown';
  return `\n\n### Environment\n- **App Version:** ${appVersion}\n- **Platform:** ${platform}\n`;
}

export function BugReportModal({ open, onOpenChange }: BugReportModalProps) {
  const [category, setCategory] = useState<Category>('Bug/crash');
  const [description, setDescription] = useState('');
  const [includeDebug, setIncludeDebug] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCategory('Bug/crash');
      setDescription('');
      setIncludeDebug(true);
      setStatusMessage(null);
      setError(null);
    }
  }, [open]);

  const buildBody = async () => {
    const diag = includeDebug ? await buildDiagnosticsMarkdown() : '';
    return `### Category\n${category}\n\n### Description\n${description.trim()}${diag}`;
  };

  const handleOpenGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return;

    setSubmitting(true);
    setError(null);
    try {
      const body = await buildBody();
      const title = `[${category}] ${description.trim().slice(0, 72)}`;
      const url = `${GITHUB_ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;

      try {
        const { openUrl } = await import('@tauri-apps/plugin-opener');
        await openUrl(url);
      } catch {
        window.open(url, '_blank', 'noopener,noreferrer');
      }

      setStatusMessage('Opened a pre-filled GitHub Issue in your browser.');
      setTimeout(() => onOpenChange(false), 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open GitHub Issues.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyReport = async () => {
    if (!description.trim()) return;
    setError(null);
    try {
      const body = await buildBody();
      await navigator.clipboard.writeText(body);
      setStatusMessage('Report copied to clipboard.');
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !submitting && onOpenChange(v)}>
      <DialogContent className="max-w-[480px]" data-testid="bug-report-modal">
        <DialogHeader>
          <DialogTitle className="font-serif text-[20px] font-medium text-orion-fg">
            Report a Bug
          </DialogTitle>
          <DialogDescription className="text-sm text-orion-fg-muted">
            Draft an issue for Orion Agent on GitHub, or copy a sanitized report to your clipboard.
          </DialogDescription>
        </DialogHeader>

        {statusMessage ? (
          <div className="py-8 text-center">
            <p className="text-sm font-medium text-orion-success">{statusMessage}</p>
          </div>
        ) : (
          <form onSubmit={handleOpenGitHub} className="flex flex-col gap-4 mt-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] uppercase tracking-widest text-orion-fg-subtle font-semibold">
                Category
              </label>
              <div className="flex flex-wrap gap-2">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`px-3 py-1.5 text-[12px] font-medium border transition-colors ${
                      category === cat
                        ? 'border-orion-gold bg-orion-gold/20 text-orion-gold'
                        : 'border-orion-border bg-transparent text-orion-fg-muted hover:text-orion-fg hover:border-orion-fg-muted'
                    }`}
                    data-testid={`bug-category-${cat.toLowerCase().replace(/[^a-z]/g, '-')}`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] uppercase tracking-widest text-orion-fg-subtle font-semibold">
                Description
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Tell us what went wrong..."
                rows={4}
                className="px-4 py-3 text-[14px] bg-orion-surface border border-orion-border text-orion-fg placeholder:text-orion-fg-muted/60 focus:border-orion-gold focus:shadow-[0_0_0_2px_rgba(212,175,55,0.1)] focus:outline-hidden transition-colors resize-none"
                autoFocus
                maxLength={2000}
                data-testid="bug-description-input"
              />
              <span className="text-[10px] text-orion-fg-subtle text-right">
                {description.length}/2000
              </span>
            </div>

            <label className="flex items-start gap-3 cursor-pointer group">
              <input
                type="checkbox"
                checked={includeDebug}
                onChange={(e) => setIncludeDebug(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-orion-gold"
                data-testid="bug-include-debug"
              />
              <div>
                <span className="text-[13px] text-orion-fg group-hover:text-orion-fg transition-colors">
                  Include app version &amp; platform
                </span>
                <p className="text-[11px] text-orion-fg-subtle mt-0.5">
                  Adds version and OS platform only. No notes, files, or keys are ever included.
                </p>
              </div>
            </label>

            {error && (
              <div className="bg-orion-error/10 border border-orion-error/30 px-4 py-3">
                <p className="text-sm text-orion-error">{error}</p>
              </div>
            )}

            <DialogFooter className="gap-2 sm:gap-0 mt-2">
              <Button
                type="button"
                variant="tertiary"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleCopyReport()}
                disabled={submitting || !description.trim()}
              >
                Copy Report
              </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={submitting || !description.trim()}
              >
                {submitting ? 'Opening…' : 'Open GitHub Issue'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
