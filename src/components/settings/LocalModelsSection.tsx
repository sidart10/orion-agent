'use client';

/**
 * LocalModelsSection — Local Models (Ollama) Configuration
 *
 * Zero-config Ollama detection + hardware-aware recommendations + model pull UX.
 *
 * Renders one of three states based on `ollamaStore.status` and `models.length`:
 *  1. Not installed — hardware info, "Get Ollama" CTA linking to ollama.com.
 *  2. Connected with no models — RAM-filtered recommendations + custom pull input.
 *  3. Connected with models — installed model list + pull input + endpoint settings.
 *
 * Auto-probes on mount via `useOllamaStore().detect()`. Endpoint settings are
 * collapsed by default; users can override the default `http://localhost:11434`.
 *
 * IMPL-4: Models Settings Page + Ollama Integration
 */

import { useEffect, useMemo, useState, useCallback } from 'react';
import { ChevronDown, HardDrive, Cpu, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui';
import { Input } from '@/components/ui';
import { useOllamaStore } from '@/stores/ollamaStore';
import type { OllamaModel, SystemCapabilities } from '@/lib/ipc/ollama';
import { logger } from '@/lib/logger';

// =============================================================================
// Status Styles (per orion-component-standards.md)
// =============================================================================

const STATUS_STYLES = {
  connected: { bg: 'bg-orion-success/20', text: 'text-orion-success', dot: 'bg-orion-success' },
  notInstalled: {
    bg: 'bg-orion-fg-muted/20',
    text: 'text-orion-fg-muted',
    dot: 'bg-orion-fg-muted/50',
  },
  error: { bg: 'bg-orion-error/20', text: 'text-orion-error', dot: 'bg-orion-error' },
  unknown: { bg: 'bg-orion-fg-muted/20', text: 'text-orion-fg-muted', dot: 'bg-orion-fg-muted/50' },
} as const;

// =============================================================================
// Helpers
// =============================================================================

/**
 * Format bytes as "X.Y GB" or "NNN MB" — matches IMPL-5 picker format.
 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const gb = bytes / 1_073_741_824;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1_048_576).toFixed(0)} MB`;
}

/**
 * Parse an Ollama parameter size string (e.g. "8B", "32B", "70B") to a number of
 * billion parameters. Returns `null` when parsing fails — caller should keep the
 * model visible (don't hide on unknown size).
 */
function parseParamBillions(paramSize: string | undefined | null): number | null {
  if (!paramSize) return null;
  const match = paramSize.match(/([\d.]+)\s*([BM])/i);
  if (!match) return null;
  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  // "M" = millions of params → convert to billions for uniform comparison.
  return match[2].toUpperCase() === 'M' ? value / 1000 : value;
}

// Approximate disk size of an Ollama model (Q4 quantization, ~0.55 GB per 1B params).
function estimateDiskGb(paramBillions: number): number {
  return Math.max(0.5, paramBillions * 0.55);
}

/**
 * Recommended models shown in State 2 (connected, no models installed).
 * Curated list of well-known Ollama models spanning common size tiers.
 */
interface RecommendedModel {
  name: string;
  paramBillions: number;
  note: string;
}

const RECOMMENDED_MODELS: RecommendedModel[] = [
  { name: 'llama3.2:3b', paramBillions: 3, note: 'Fast & light' },
  { name: 'llama3.1:8b', paramBillions: 8, note: 'Balanced general-purpose' },
  { name: 'qwen2.5:14b', paramBillions: 14, note: 'Strong reasoning' },
  { name: 'gemma2:27b', paramBillions: 27, note: 'High quality' },
  { name: 'qwen2.5-coder:32b', paramBillions: 32, note: 'Code-optimized' },
  { name: 'llama3.1:70b', paramBillions: 70, note: 'Frontier quality' },
];

/**
 * Filter recommendations so we never suggest a model the machine cannot run.
 * Heuristic: a model needs ~1.2× its param-size-in-GB (Q4) as free RAM headroom.
 * If capabilities are unknown, show everything (safer than hiding).
 */
function filterRecommendations(
  recommendations: RecommendedModel[],
  caps: SystemCapabilities | null,
): RecommendedModel[] {
  if (!caps || !Number.isFinite(caps.totalRamGb) || caps.totalRamGb <= 0) {
    return recommendations;
  }
  return recommendations.filter((m) => estimateDiskGb(m.paramBillions) * 1.2 <= caps.totalRamGb);
}

async function openExternalLink(url: string): Promise<void> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } catch (err) {
    logger.warn('[LocalModelsSection] Failed to open external link:', err);
    // Fallback — harmless in browser; silently fails inside Tauri without opener plugin.
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}

// =============================================================================
// Sub-components
// =============================================================================

function SectionDivider({ title }: { title: string }) {
  return (
    <div className="mb-3">
      <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {title}
      </span>
    </div>
  );
}

function StatusBadge({
  style,
  label,
}: {
  style: (typeof STATUS_STYLES)[keyof typeof STATUS_STYLES];
  label: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-2 px-2 py-0.5 text-[10px] uppercase tracking-wider font-medium ${style.bg} ${style.text}`}
    >
      <span className={`w-2 h-2 shrink-0 ${style.dot}`} />
      {label}
    </span>
  );
}

function HardwareLine({ caps }: { caps: SystemCapabilities | null }) {
  if (!caps) {
    return <p className="text-xs text-orion-fg-muted">Detecting hardware capabilities…</p>;
  }
  const cpuLabel = caps.cpuBrand?.trim() || 'Unknown CPU';
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-orion-fg-muted flex items-center gap-2">
        <HardDrive className="w-3.5 h-3.5 shrink-0" />
        <span>
          Your machine: <span className="text-orion-fg font-medium">{caps.totalRamGb} GB RAM</span>
          {' · '}
          <span className="text-orion-fg">{cpuLabel}</span>
          {caps.isAppleSilicon && (
            <span className="ml-2 text-orion-fg-subtle">(Apple Silicon)</span>
          )}
        </span>
      </p>
      <p className="text-xs text-orion-fg-muted flex items-center gap-2">
        <Cpu className="w-3.5 h-3.5 shrink-0" />
        <span>
          Recommended models: up to{' '}
          <span className="text-orion-fg font-medium">{caps.recommendedMaxParams}</span> parameters
        </span>
      </p>
    </div>
  );
}

// =============================================================================
// Main Component
// =============================================================================

export function LocalModelsSection() {
  const status = useOllamaStore((s) => s.status);
  const endpoint = useOllamaStore((s) => s.endpoint);
  const models = useOllamaStore((s) => s.models);
  const capabilities = useOllamaStore((s) => s.systemCapabilities);
  const isPulling = useOllamaStore((s) => s.isPulling);
  const pullingModel = useOllamaStore((s) => s.pullingModel);
  const detect = useOllamaStore((s) => s.detect);
  const setEndpoint = useOllamaStore((s) => s.setEndpoint);
  const pullModel = useOllamaStore((s) => s.pullModel);

  // Auto-probe on mount — zero-config detection.
  useEffect(() => {
    void detect();
  }, [detect]);

  const recommendedForMachine = useMemo(
    () => filterRecommendations(RECOMMENDED_MODELS, capabilities),
    [capabilities],
  );

  const isConnected = status === 'connected';
  const isNotInstalled = status === 'not_installed' || status === 'error' || status === 'unknown';
  const hasModels = isConnected && models.length > 0;

  return (
    <div className="space-y-8">
      {/* Summary bar */}
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-orion-fg">
            Run AI models on your own machine — private, free, no API key needed.
          </p>
          <p className="text-xs text-orion-fg-muted mt-1">
            {isConnected &&
              `${models.length} local model${models.length === 1 ? '' : 's'} installed`}
            {isNotInstalled && 'Ollama not detected. Install Ollama to use local models.'}
          </p>
        </div>
        {isConnected && <StatusBadge style={STATUS_STYLES.connected} label="Connected" />}
        {status === 'not_installed' && (
          <StatusBadge style={STATUS_STYLES.notInstalled} label="Not detected" />
        )}
        {status === 'error' && <StatusBadge style={STATUS_STYLES.error} label="Error" />}
        {status === 'unknown' && <StatusBadge style={STATUS_STYLES.unknown} label="Checking…" />}
      </div>

      {/* ------------------------------------------------------------------- */}
      {/* State 1 — Not Installed / Error / Unknown                            */}
      {/* ------------------------------------------------------------------- */}
      {isNotInstalled && (
        <div>
          <SectionDivider title="Your Machine" />
          <div className="bg-orion-bg-tertiary border border-orion-border rounded-card px-4 py-4 space-y-4">
            <HardwareLine caps={capabilities} />
            <div className="flex flex-col gap-2">
              <Button
                variant="secondary"
                onClick={() => void openExternalLink('https://ollama.com')}
              >
                Get Ollama
              </Button>
              <p className="text-xs text-orion-fg-subtle">
                After installing, Orion will detect Ollama automatically.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------- */}
      {/* State 2 — Connected, No Models                                       */}
      {/* ------------------------------------------------------------------- */}
      {isConnected && !hasModels && (
        <div>
          <SectionDivider title="Get Started" />
          <div className="bg-orion-bg-tertiary border border-orion-border rounded-card px-4 py-4 space-y-4 mb-6">
            <HardwareLine caps={capabilities} />
            <p className="text-xs text-orion-fg-muted">
              Connected to <span className="text-orion-fg font-medium">{endpoint}</span>. No models
              installed yet. Pull one to get started:
            </p>
          </div>

          <RecommendationsTable
            items={recommendedForMachine}
            isPulling={isPulling}
            pullingModel={pullingModel}
            onPull={pullModel}
          />

          <div className="mt-6">
            <SectionDivider title="Pull Any Model" />
            <CustomPullInput isPulling={isPulling} pullingModel={pullingModel} onPull={pullModel} />
          </div>

          <div className="mt-6">
            <EndpointSettings
              endpoint={endpoint}
              onSave={setEndpoint}
              onTest={detect}
              isBusy={isPulling}
            />
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------- */}
      {/* State 3 — Connected With Models                                      */}
      {/* ------------------------------------------------------------------- */}
      {hasModels && (
        <div>
          <SectionDivider title="Installed Models" />
          <div className="border-t border-orion-border-subtle">
            {models.map((model) => (
              <InstalledModelRow key={model.name} model={model} />
            ))}
          </div>

          <div className="mt-6">
            <SectionDivider title="Pull A Model" />
            <CustomPullInput isPulling={isPulling} pullingModel={pullingModel} onPull={pullModel} />
          </div>

          <div className="mt-6">
            <EndpointSettings
              endpoint={endpoint}
              onSave={setEndpoint}
              onTest={detect}
              isBusy={isPulling}
            />
          </div>
        </div>
      )}

      {/* Global pull-in-progress banner */}
      {isPulling && pullingModel && (
        <div className="bg-orion-gold/10 border border-orion-gold/30 px-4 py-3 flex items-center gap-3">
          <Loader2 className="w-4 h-4 text-orion-gold animate-spin shrink-0" />
          <p className="text-sm text-orion-gold">
            Pulling <span className="font-medium">{pullingModel}</span>… This may take a while for
            large models.
          </p>
        </div>
      )}

      {/* Info note */}
      <div className="bg-orion-bg-tertiary px-4 py-3">
        <p className="text-xs text-orion-fg-muted leading-relaxed">
          Local models run entirely on your machine via Ollama. They appear in the chat model picker
          alongside cloud providers. Manage models outside Orion using{' '}
          <code className="text-orion-fg">ollama</code> in your terminal.
        </p>
      </div>
    </div>
  );
}

// =============================================================================
// Row / Table Components
// =============================================================================

function InstalledModelRow({ model }: { model: OllamaModel }) {
  const paramSize = model.details?.parameterSize?.trim() || '—';
  return (
    <div className="flex items-center justify-between gap-4 py-3 px-1 border-b border-orion-border-subtle last:border-b-0 hover:bg-orion-gold/[0.04] transition-colors duration-100">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-orion-fg truncate">{model.name}</p>
        <p className="text-xs text-orion-fg-muted mt-0.5">
          {paramSize} · {formatBytes(model.size)}
          {model.details?.quantizationLevel && (
            <span className="ml-2 text-orion-fg-subtle">{model.details.quantizationLevel}</span>
          )}
        </p>
      </div>
    </div>
  );
}

function RecommendationsTable({
  items,
  isPulling,
  pullingModel,
  onPull,
}: {
  items: RecommendedModel[];
  isPulling: boolean;
  pullingModel: string | null;
  onPull: (name: string) => Promise<void>;
}) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-orion-fg-muted px-1">
        No recommendations match your machine. Use "Pull Any Model" below to install a specific
        model.
      </p>
    );
  }
  return (
    <div className="border-t border-orion-border-subtle">
      {items.map((item) => {
        const sizeGb = estimateDiskGb(item.paramBillions);
        const isThisPulling = isPulling && pullingModel === item.name;
        return (
          <div
            key={item.name}
            className="flex items-center justify-between gap-4 py-3 px-1 border-b border-orion-border-subtle last:border-b-0"
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-orion-fg">{item.name}</p>
              <p className="text-xs text-orion-fg-muted mt-0.5">
                ~{sizeGb.toFixed(1)} GB · {item.note}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={isPulling}
              onClick={() => void onPull(item.name)}
              className="shrink-0"
            >
              {isThisPulling ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Pulling…
                </span>
              ) : (
                'Pull'
              )}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function CustomPullInput({
  isPulling,
  pullingModel,
  onPull,
}: {
  isPulling: boolean;
  pullingModel: string | null;
  onPull: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const trimmed = value.trim();
  const disabled = isPulling || trimmed.length === 0;

  const handleSubmit = useCallback(async () => {
    if (!trimmed) return;
    await onPull(trimmed);
    setValue('');
  }, [trimmed, onPull]);

  const isThisPulling = isPulling && pullingModel === trimmed && trimmed.length > 0;

  return (
    <div className="flex items-stretch gap-2">
      <Input
        placeholder="e.g. llama3.1:8b"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !disabled) {
            e.preventDefault();
            void handleSubmit();
          }
        }}
        disabled={isPulling}
        fullWidth
      />
      <Button
        variant="secondary"
        disabled={disabled}
        onClick={() => void handleSubmit()}
        className="shrink-0"
      >
        {isThisPulling ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Pulling…
          </span>
        ) : (
          'Pull'
        )}
      </Button>
    </div>
  );
}

function EndpointSettings({
  endpoint,
  onSave,
  onTest,
  isBusy,
}: {
  endpoint: string;
  onSave: (url: string) => Promise<void>;
  onTest: () => Promise<void>;
  isBusy: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(endpoint);
  const [testing, setTesting] = useState(false);

  // Keep draft in sync when endpoint changes from outside (e.g. initial load).
  useEffect(() => {
    setDraft(endpoint);
  }, [endpoint]);

  const dirty = draft.trim() !== endpoint && draft.trim().length > 0;

  const handleSave = useCallback(async () => {
    if (!dirty) return;
    await onSave(draft.trim());
  }, [dirty, draft, onSave]);

  const handleTest = useCallback(async () => {
    setTesting(true);
    try {
      await onTest();
    } finally {
      setTesting(false);
    }
  }, [onTest]);

  return (
    <div>
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between py-2 px-1 text-left hover:bg-orion-gold/[0.04] transition-colors duration-100"
      >
        <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
          Endpoint Settings
        </span>
        <ChevronDown
          className={`w-4 h-4 text-orion-fg-muted transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
        />
      </button>
      {expanded && (
        <div className="px-1 py-3 space-y-3">
          <div>
            <label className="block text-xs text-orion-fg-muted mb-1.5">Ollama base URL</label>
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="http://localhost:11434"
              disabled={isBusy}
              fullWidth
            />
            <p className="text-xs text-orion-fg-subtle mt-1.5">
              Default: <span className="text-orion-fg-muted">http://localhost:11434</span>. Use a
              remote URL only if you run Ollama on another machine.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!dirty || isBusy}
              onClick={() => void handleSave()}
            >
              Save
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              disabled={isBusy || testing}
              onClick={() => void handleTest()}
            >
              {testing ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Testing…
                </span>
              ) : (
                'Test Connection'
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
