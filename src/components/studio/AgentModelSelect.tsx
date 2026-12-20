/**
 * AgentModelSelect — grouped agent model picker bound to saveAgentConfigField
 * (via the caller's onChange). NOT a native <select>: it uses the app's blessed
 * popover pattern (ComposerMenu MenuShell/MenuHeader/MenuItem — gold ✓, provider
 * groups, capability tags) so it matches the chat ModelPicker. NOT the
 * Settings ModelPicker (which persists to user_preferences). Reuses
 * useAvailableModels (→ MODEL_REGISTRY + credential flags) for the option list.
 * Empty selection = Inherit (persisted as an empty model value, treated as
 * inherited — never asserts key-absence).
 */

"use client";

import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  useAvailableModels,
  type AvailableModel,
} from "@/hooks/useAvailableModels";
import {
  MenuShell,
  MenuHeader,
  MenuItem,
  usePopoverDismiss,
} from "@/components/chat/ComposerMenu";

interface AgentModelSelectProps {
  /** Current config.yaml model string, or null when inherited. */
  value: string | null;
  /** Called with the chosen model id, or null for Inherit. */
  onChange: (model: string | null) => void;
  disabled?: boolean;
}

/** Capability tag shown beside each model, keyed by model tier. */
const TIER_TAG: Record<string, string> = {
  premium: "Most capable",
  balanced: "Balanced",
  cheap: "Fastest",
};

export function AgentModelSelect({
  value,
  onChange,
  disabled,
}: AgentModelSelectProps) {
  const { models, loading } = useAvailableModels();
  const [open, setOpen] = useState(false);
  const ref = usePopoverDismiss(open, () => setOpen(false));

  // Group the credential-aware model list by provider, preserving registry order.
  const groups = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of models) {
      const list = byProvider.get(m.providerLabel) ?? [];
      list.push(m);
      byProvider.set(m.providerLabel, list);
    }
    return Array.from(byProvider.entries());
  }, [models]);

  const selected = value ? models.find((m) => m.id === value) : null;
  // Keep an out-of-registry current value selectable (custom/legacy model).
  const known = !value || !!selected;

  const triggerName = !value ? "Inherit" : selected ? selected.label : value;
  const triggerSub = !value
    ? "engine default"
    : selected
      ? selected.providerLabel
      : "custom";

  // Built-in / read-only agents: render a static, non-interactive display.
  if (disabled) {
    return (
      <div className="inline-flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-secondary px-3 py-2 opacity-70">
        <span className="text-[13px] font-medium text-orion-fg">
          {triggerName}
        </span>
        <span className="text-[11px] text-orion-fg-subtle">{triggerSub}</span>
      </div>
    );
  }

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-2 rounded-6 border border-orion-border bg-orion-bg-secondary px-3 py-2 transition-colors hover:border-orion-fg-subtle focus:border-orion-gold focus:outline-none"
      >
        <span className="text-[13px] font-medium text-orion-fg">
          {triggerName}
        </span>
        <span className="text-[11px] text-orion-fg-subtle">{triggerSub}</span>
        <ChevronDown
          className="ml-0.5 h-3 w-3 text-orion-fg-subtle"
          strokeWidth={2}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-[calc(100%+6px)] z-50">
          <MenuShell minWidth={280} className="max-h-[340px] overflow-y-auto">
            <MenuItem
              label="Inherit (engine default)"
              selected={!value}
              onSelect={() => {
                onChange(null);
                setOpen(false);
              }}
            />
            {value && !known && (
              <MenuItem
                label={`${value} (custom)`}
                selected
                onSelect={() => setOpen(false)}
              />
            )}
            {groups.map(([label, list]) => (
              <div key={label}>
                <MenuHeader label={label} />
                {list.map((m) => (
                  <MenuItem
                    key={m.id}
                    label={m.label}
                    selected={m.id === value}
                    meta={
                      !loading && !m.available
                        ? "needs key"
                        : TIER_TAG[m.tier]
                    }
                    onSelect={() => {
                      onChange(m.id);
                      setOpen(false);
                    }}
                  />
                ))}
              </div>
            ))}
          </MenuShell>
        </div>
      )}
    </div>
  );
}
