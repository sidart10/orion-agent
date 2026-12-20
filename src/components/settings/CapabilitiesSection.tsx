'use client';

/**
 * CapabilitiesSection — Privacy & Security
 *
 * Editorial transparency page. Factual, not decorative.
 * Sections:
 *  1. Trust banner — local-first data philosophy
 *  2. What Orion Stores — conversations, memory, files with Open links
 *  3. What Leaves Your Device — API calls, connected services
 *  4. Capabilities — inline status badges (clickable to change)
 */

import { useState, useEffect, useCallback } from 'react';
import { ExternalLink } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { getOrionRoot, isPathServiceReady } from '@/lib/path-service';
import { getPreference, setPreference } from '@/lib/ipc/preferences';
import { logger } from '@/lib/logger';

// =============================================================================
// Types & Constants
// =============================================================================

/**
 * #587 Phase B (D4): File Editing is two-state on the Pi runtime — Editable or
 * Read-only. The persisted enum values are unchanged for N/N-1 compatibility:
 * `auto_accept` = Editable, `read_only` = Read-only. The legacy `prompt`
 * ("Ask each time") value can still be READ from older installs and displays
 * as Editable; the UI never writes it again. Prompts come from the access
 * profile (Sandboxed / Unrestricted), not from this toggle.
 */
type FileEditMode = 'prompt' | 'auto_accept' | 'read_only';
type FileEditDisplayMode = 'auto_accept' | 'read_only';

const FILE_EDIT_OPTIONS: { value: FileEditDisplayMode; label: string }[] = [
  { value: 'auto_accept', label: 'Editable' },
  { value: 'read_only', label: 'Read-only' },
];

function toFileEditDisplayMode(value: string): FileEditDisplayMode {
  return value === 'read_only' ? 'read_only' : 'auto_accept';
}

// =============================================================================
// Sub-components
// =============================================================================

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps mb-5">
      {children}
    </h3>
  );
}

function InfoRow({
  title,
  description,
  onOpen,
  testId,
}: {
  title: string;
  description: string;
  onOpen: () => void;
  testId?: string;
}) {
  return (
    <button
      data-testid={testId}
      onClick={onOpen}
      className="w-full flex items-center justify-between py-4 group text-left"
    >
      <div className="pr-4">
        <p className="text-base font-medium">{title}</p>
        <p className="text-sm text-orion-fg-muted mt-1 leading-relaxed">{description}</p>
      </div>
      <span className="text-orion-fg-muted group-hover:text-orion-gold transition-colors shrink-0 flex items-center gap-1.5 text-sm">
        Manage
        <ExternalLink className="w-3.5 h-3.5" />
      </span>
    </button>
  );
}

/** Click-to-cycle capability control — matches ChatInput's model/mode selectors */
function CapabilityRow({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  testId?: string;
}) {
  const currentIdx = options.findIndex((o) => o.value === value);
  const currentLabel = options[currentIdx]?.label ?? options[0]?.label ?? value;

  const cycle = () => {
    const nextIdx = (currentIdx + 1) % options.length;
    onChange(options[nextIdx].value);
  };

  // Color by state: permissive → emerald, cautious → gold, restrictive → muted
  const colorClass =
    value === 'enabled' || value === 'sandboxed' || value === 'auto_accept'
      ? 'text-orion-success'
      : value === 'prompt'
        ? 'text-orion-gold'
        : 'text-orion-fg-muted';

  return (
    <div className="flex items-center justify-between py-3" data-testid={testId}>
      <span className="text-base text-orion-fg-secondary">{label}</span>
      <button
        type="button"
        onClick={cycle}
        className={`text-[11px] uppercase font-bold tracking-wider transition-colors duration-state cursor-pointer hover:opacity-80 ${colorClass}`}
        aria-label={`${label}: ${currentLabel}. Click to change.`}
        data-testid={testId ? `${testId}-toggle` : undefined}
      >
        {currentLabel}
      </button>
    </div>
  );
}

function DisclosureItem({ title, description }: { title: string; description: string }) {
  return (
    <div className="py-4">
      <p className="text-base font-medium">{title}</p>
      <p className="text-sm text-orion-fg-muted mt-1 leading-relaxed">{description}</p>
    </div>
  );
}

// =============================================================================
// Main Component
// =============================================================================

export function CapabilitiesSection() {
  // ---- Paths ----
  const [appData, setAppData] = useState<string | null>(null);
  const orionRoot = isPathServiceReady() ? getOrionRoot() : null;

  // ---- Capability preferences ----
  const [webSearch, setWebSearch] = useState('enabled');
  const [fileEdit, setFileEdit] = useState<FileEditMode>('prompt');
  const [codeExec, setCodeExec] = useState('sandboxed');

  // ---- Load on mount ----
  useEffect(() => {
    async function init() {
      try {
        const dir = await appDataDir();
        setAppData(dir);
      } catch {
        // Tauri API unavailable in tests or web context
      }

      try {
        const [ws, fe, ce] = await Promise.all([
          getPreference('web_search_enabled'),
          getPreference('file_edit_mode'),
          getPreference('code_execution_mode'),
        ]);
        if (ws) setWebSearch(ws);
        if (fe) setFileEdit(fe as FileEditMode);
        if (ce) setCodeExec(ce);
      } catch (err) {
        logger.error('Failed to load capability preferences:', err);
      }
    }
    init();
  }, []);

  // ---- Handlers ----
  const openPath = useCallback(async (path: string | null) => {
    if (!path) return;
    try {
      await invoke('reveal_in_finder', { path });
    } catch (err) {
      logger.error('Failed to open path:', err);
    }
  }, []);

  const updatePref = useCallback(async (key: string, value: string) => {
    try {
      await setPreference(key, value);
      if (key === 'web_search_enabled') setWebSearch(value);
      if (key === 'file_edit_mode') setFileEdit(value as FileEditMode);
      if (key === 'code_execution_mode') setCodeExec(value);
    } catch (err) {
      logger.error('Failed to update preference:', err);
    }
  }, []);

  return (
    <div className="space-y-8">
      {/* ================================================================= */}
      {/* Trust Banner                                                       */}
      {/* ================================================================= */}
      <div data-testid="trust-banner">
        <p className="text-base leading-relaxed text-orion-fg-secondary">
          Everything stays on your device. Conversations, memory, and files are stored locally —
          never sent to external servers for storage.
        </p>
      </div>

      {/* ================================================================= */}
      {/* Capabilities — the actionable controls come first                  */}
      {/* ================================================================= */}
      <div className="border-t border-orion-border pt-6">
        <SectionHeader>Capabilities</SectionHeader>

        <div>
          <CapabilityRow
            label="Web Search"
            value={webSearch}
            options={[
              { value: 'enabled', label: 'Enabled' },
              { value: 'disabled', label: 'Disabled' },
            ]}
            onChange={(v) => updatePref('web_search_enabled', v)}
            testId="cap-web-search"
          />
          <CapabilityRow
            label="File Editing"
            value={toFileEditDisplayMode(fileEdit)}
            options={FILE_EDIT_OPTIONS}
            onChange={(v) => updatePref('file_edit_mode', v)}
            testId="cap-file-edit"
          />
          <CapabilityRow
            label="Code Execution"
            value={codeExec}
            options={[
              { value: 'sandboxed', label: 'Enabled' },
              { value: 'disabled', label: 'Disabled' },
            ]}
            onChange={(v) => updatePref('code_execution_mode', v)}
            testId="cap-code-exec"
          />
        </div>

        <p className="text-sm text-orion-fg-muted mt-4">
          Automations run with their own permission settings, configured per-automation.
        </p>
      </div>

      {/* ================================================================= */}
      {/* What Orion Stores                                                  */}
      {/* ================================================================= */}
      <div className="border-t border-orion-border pt-6">
        <SectionHeader>What Orion Stores</SectionHeader>

        <div className="divide-y divide-orion-border/50">
          <InfoRow
            title="Conversations"
            description="All chat history is stored in a local database on this Mac."
            onOpen={() => openPath(appData)}
            testId="open-conversations"
          />
          <InfoRow
            title="Memory"
            description="Orion learns from your conversations to provide better context over time. All memory is stored locally and never leaves this device."
            onOpen={() => openPath(orionRoot)}
            testId="open-memory"
          />
          <InfoRow
            title="Files & Notes"
            description={`Your projects, areas, and resources live in ${orionRoot || '~/Orion'} on this Mac.`}
            onOpen={() => openPath(orionRoot)}
            testId="open-files"
          />
        </div>
      </div>

      {/* ================================================================= */}
      {/* What Leaves Your Device                                            */}
      {/* ================================================================= */}
      <div className="border-t border-orion-border pt-6">
        <SectionHeader>What Leaves Your Device</SectionHeader>

        <div className="divide-y divide-orion-border/50">
          <DisclosureItem
            title="API Calls"
            description="Messages are sent to Anthropic's API to generate responses. Anthropic does not store or train on your data."
          />
          <DisclosureItem
            title="Connected Services"
            description="When you use integrations like Gmail, Calendar, or Slack, Orion connects through MCP servers and CLI tools configured on your device. Credentials are managed by each tool's own authentication flow."
          />
        </div>
      </div>

      {/* Telemetry moved to Settings → Privacy & Data (settings-v3 Phase 1);
          this page keeps capability toggles only. */}
    </div>
  );
}
