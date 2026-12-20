/**
 * AgentWorkspace — the inline workspace for the selected agent (studio-home /
 * studio-skill-workspace pattern).
 *
 * The header meta strip (Visibility / Model / Tools) is READ-ONLY — a quick
 * glance. Editing happens when config.yaml is open: a Visual view (model picker,
 * visibility segmented, tools) over the parsed config, or a Raw YAML editor.
 * Both write through the same merge-safe saveAgentConfigField /
 * saveAgentConfigYaml paths, which also sync the DB-derived columns so the agent
 * list updates immediately.
 *
 * Markdown bodies (AGENTS.md/SOUL.md/MEMORY.md) are inline-editable raw text
 * with debounced autosave (flush-on-switch so an edit is never dropped).
 *
 * Vault agents are editable; built-in agents are read-only with a
 * "Duplicate to vault to edit" seam. File tree + content come from Tauri IPC.
 */

"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Bot, Pencil, Lock, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { useStudioStore } from "@/stores/studioStore";
import { AgentFileTree } from "./AgentFileTree";
import { StudioEmptyState } from "./StudioEmptyState";
import { StudioMetaStrip, MetaField, MetaChip } from "./StudioMetaStrip";
import { Segmented } from "./Segmented";
import { AgentModelSelect } from "./AgentModelSelect";
import { CapabilityFileViewer } from "@/components/markdown/CapabilityFileViewer";
import {
  readAgentFile,
  saveAgentBody,
  isEditableAgentFile,
  customizeBuiltinInVault,
  parseAgentConfig,
  saveAgentConfigField,
  saveAgentConfigYaml,
  type AgentVisibilityValue,
} from "@/lib/studio/agentEdit";
import type { StudioAgent } from "./agentIdentity";

const SAVE_DEBOUNCE_MS = 800;
type SaveState = "idle" | "saving" | "saved" | "error";
type ConfigView = "visual" | "raw";

const VISIBILITY_OPTS: { id: AgentVisibilityValue; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "subagent", label: "Subagent" },
  { id: "both", label: "Both" },
];

/** Semantic chip tone for a visibility value (mirrors VBADGE_STYLES). */
function visibilityTone(v: AgentVisibilityValue): "gold" | "info" | "success" {
  return v === "both" ? "gold" : v === "subagent" ? "info" : "success";
}

interface AgentWorkspaceProps {
  agent: StudioAgent | null;
}

export function AgentWorkspace({ agent }: AgentWorkspaceProps) {
  const slug = agent?.slug ?? null;
  const editableAgent = agent?.editable ?? false;
  const selectAgent = useStudioStore((s) => s.selectAgent);

  // ── Markdown body editing state ──
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [draft, setDraft] = useState<string>(""); // in-editor body text
  const [loading, setLoading] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [duplicating, setDuplicating] = useState(false);

  // ── config.yaml + meta state ──
  const [configText, setConfigText] = useState<string>("");
  const [configView, setConfigView] = useState<ConfigView>("visual");
  const [toolInput, setToolInput] = useState<string>("");
  const [configSaveState, setConfigSaveState] = useState<SaveState>("idle");

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef<{ slug: string; file: string; content: string } | null>(null);
  const configTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const parsed = useMemo(() => parseAgentConfig(configText), [configText]);

  // ── Body persist (+ flush so a refetch never drops a pending edit) ──
  const persist = useCallback((s: string, file: string, text: string) => {
    setSaveState("saving");
    saveAgentBody(s, file, text)
      .then(() => {
        setSaveState("saved");
      })
      .catch((err) => {
        setSaveState("error");
        toast.error(err instanceof Error ? err.message : "Couldn't save the change.");
      });
  }, []);

  const flushSave = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const p = pendingSave.current;
    if (p) {
      pendingSave.current = null;
      persist(p.slug, p.file, p.content);
    }
  }, [persist]);

  const loadFile = useCallback(
    (s: string, file: string) => {
      flushSave();
      setLoading(true);
      setSaveState("idle");
      setActiveFile(file);
      readAgentFile(s, file)
        .then((c) => {
          setDraft(typeof c === "string" ? c : "");
        })
        .catch(() => {
          setDraft("");
        })
        .finally(() => setLoading(false));
    },
    [flushSave],
  );

  // ── config.yaml load (drives the meta strip; loaded for built-ins too) ──
  const loadConfig = useCallback((s: string) => {
    readAgentFile(s, "config.yaml")
      .then((t) => {
        setConfigText(typeof t === "string" ? t : "");
      })
      .catch(() => {
        setConfigText("");
      });
  }, []);

  // On agent change: open AGENTS.md (folder-aware) + load config.yaml.
  useEffect(() => {
    if (!slug) return;
    setConfigView("visual");
    setConfigSaveState("idle");
    setToolInput("");
    loadFile(slug, "AGENTS.md");
    loadConfig(slug);
    return flushSave;
  }, [slug, loadFile, loadConfig, flushSave]);

  const handleFileSelect = useCallback(
    (relativePath: string) => {
      if (!slug) return;
      if (relativePath === "config.yaml") {
        flushSave();
        setActiveFile("config.yaml");
        setLoading(false);
      } else {
        loadFile(slug, relativePath);
      }
    },
    [slug, loadFile, flushSave],
  );

  const handleDraftChange = useCallback(
    (next: string) => {
      setDraft(next);
      if (!slug || !activeFile) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (activeFile === "AGENTS.md" && !next.trim()) {
        pendingSave.current = null;
        setSaveState("idle");
        return;
      }
      pendingSave.current = { slug, file: activeFile, content: next };
      setSaveState("saving");
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        const p = pendingSave.current;
        if (p) {
          pendingSave.current = null;
          persist(p.slug, p.file, p.content);
        }
      }, SAVE_DEBOUNCE_MS);
    },
    [slug, activeFile, persist],
  );

  // ── Config field save (structured merge) + re-read for parity ──
  const refreshConfigText = useCallback((s: string) => {
    readAgentFile(s, "config.yaml")
      .then((t) => setConfigText(typeof t === "string" ? t : ""))
      .catch(() => {});
  }, []);

  const saveField = useCallback(
    (s: string, patch: Parameters<typeof saveAgentConfigField>[1]) => {
      setConfigSaveState("saving");
      saveAgentConfigField(s, patch)
        .then(() => {
          setConfigSaveState("saved");
          refreshConfigText(s);
        })
        .catch((err) => {
          setConfigSaveState("error");
          toast.error(err instanceof Error ? err.message : "Couldn't update config.");
        });
    },
    [refreshConfigText],
  );

  const handleVisibility = useCallback(
    (v: AgentVisibilityValue) => {
      if (slug) saveField(slug, { visibility: v });
    },
    [slug, saveField],
  );

  // Inherit = empty string (present-but-empty; treated as inherited by the UI
  // parser + Pi loader — never key-absence).
  const handleModelSelect = useCallback(
    (model: string | null) => {
      if (slug) saveField(slug, { model: model ?? "" });
    },
    [slug, saveField],
  );

  const handleAddTool = useCallback(() => {
    const t = toolInput.trim();
    if (!t || !slug) return;
    if (parsed.tools.includes(t)) {
      setToolInput("");
      return;
    }
    saveField(slug, { tools: [...parsed.tools, t] });
    setToolInput("");
  }, [toolInput, slug, parsed.tools, saveField]);

  const handleRemoveTool = useCallback(
    (t: string) => {
      if (slug) saveField(slug, { tools: parsed.tools.filter((x) => x !== t) });
    },
    [slug, parsed.tools, saveField],
  );

  // ── Raw config.yaml edit (verbatim save) ──
  const handleConfigChange = useCallback(
    (next: string) => {
      setConfigText(next);
      if (!slug) return;
      if (configTimer.current) clearTimeout(configTimer.current);
      if (!next.trim()) {
        setConfigSaveState("idle");
        return;
      }
      setConfigSaveState("saving");
      configTimer.current = setTimeout(() => {
        configTimer.current = null;
        saveAgentConfigYaml(slug, next)
          .then(() => {
            setConfigSaveState("saved");
          })
          .catch((err) => {
            setConfigSaveState("error");
            toast.error(err instanceof Error ? err.message : "Couldn't save config.yaml.");
          });
      }, SAVE_DEBOUNCE_MS);
    },
    [slug],
  );

  const handleCustomize = useCallback(() => {
    if (!agent || duplicating) return;
    setDuplicating(true);
    customizeBuiltinInVault(agent.slug, agent.name)
      .then(({ slug: s, name }) => {
        toast.success(`“${name}” is now editable — saved to your vault.`);
        selectAgent(s);
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : "Couldn't make this agent editable.",
        );
      })
      .finally(() => setDuplicating(false));
  }, [agent, duplicating, selectAgent]);

  if (!agent) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-orion-bg">
        <StudioEmptyState
          icon={Bot}
          title="Select an agent"
          hint="Choose an agent on the left to open its workspace — files, configuration, and what it can do."
        />
      </div>
    );
  }

  const isConfig = activeFile === "config.yaml";
  const bodyEditable = editableAgent && isEditableAgentFile(activeFile ?? "");
  const configEditable = editableAgent && isConfig;

  return (
    <div className="flex h-full min-h-0 flex-col bg-orion-bg">
      {/* ── Identity + description ── */}
      <div className="px-8 pt-6">
        <div className="flex items-center gap-2.5">
          <span
            className="shrink-0 rounded-dot"
            style={{ width: 10, height: 10, backgroundColor: agent.identityColor }}
            aria-hidden="true"
          />
          <h1 className="font-serif text-[26px] leading-none tracking-[-0.01em] text-orion-fg">
            {agent.name}
          </h1>
          {!editableAgent && (
            <span className="ml-1 inline-flex items-center gap-1 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[10px] font-medium text-orion-fg-muted">
              <Lock className="h-2.5 w-2.5" strokeWidth={2} />
              Built-in
            </span>
          )}
        </div>
        <p
          className="mb-4 mt-2.5 line-clamp-2 text-[13.5px] leading-relaxed text-orion-fg-muted"
          style={{ maxWidth: 640 }}
          title={agent.description}
        >
          {agent.description}
        </p>
      </div>

      {/* ── Meta strip (read-only; edit in the config.yaml Visual view) ── */}
      <StudioMetaStrip>
        <MetaField label="Visibility">
          <MetaChip tone={visibilityTone(parsed.visibility)}>
            {parsed.visibility}
          </MetaChip>
        </MetaField>

        <MetaField label="Model">
          <span className="text-[12.5px] text-orion-fg-muted">
            {parsed.model ?? "Inherited (engine default)"}
          </span>
        </MetaField>

        <MetaField label="Tools">
          {parsed.tools.length > 0 ? (
            parsed.tools.map((t) => (
              <MetaChip key={t} tone="muted">
                {t}
              </MetaChip>
            ))
          ) : (
            <span className="text-[11px] text-orion-fg-subtle">Default set</span>
          )}
        </MetaField>
      </StudioMetaStrip>

      {/* ── Tree + content ── */}
      <div
        className="min-h-0 flex-1"
        style={{ display: "grid", gridTemplateColumns: "200px 1fr" }}
      >
        <div className="min-h-0 overflow-y-auto border-r border-orion-border-subtle bg-orion-bg-secondary">
          <AgentFileTree
            slug={agent.slug}
            activeFile={activeFile}
            onSelect={handleFileSelect}
          />
        </div>

        <div className="flex min-h-0 flex-col">
          {!activeFile ? null : isConfig ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Visual / Raw toggle */}
              <div className="flex items-center justify-between gap-3 border-b border-orion-border-subtle px-8 py-2">
                <Segmented
                  size="sm"
                  options={[
                    { id: "visual", label: "Visual" },
                    { id: "raw", label: "Raw" },
                  ]}
                  value={configView}
                  onChange={(v) => setConfigView(v as ConfigView)}
                  ariaLabel="config.yaml view"
                />
                <SaveIndicator state={configSaveState} />
              </div>

              {configView === "visual" ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
                  <div className="flex max-w-xl flex-col gap-5">
                    {/* Model */}
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
                        Model
                      </span>
                      <div>
                        <AgentModelSelect
                          value={parsed.model}
                          onChange={handleModelSelect}
                          disabled={!configEditable}
                        />
                      </div>
                      <p className="text-[11px] leading-relaxed text-orion-fg-subtle">
                        Default model — used when this agent runs as a subagent or
                        automation; in chat, the session model is used.
                      </p>
                    </div>

                    {/* Visibility */}
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
                        Visibility
                      </span>
                      {configEditable ? (
                        <div>
                          <Segmented
                            size="sm"
                            options={VISIBILITY_OPTS}
                            value={parsed.visibility}
                            onChange={(v) =>
                              handleVisibility(v as AgentVisibilityValue)
                            }
                            ariaLabel="Visibility"
                          />
                        </div>
                      ) : (
                        <div>
                          <MetaChip tone={visibilityTone(parsed.visibility)}>
                            {parsed.visibility}
                          </MetaChip>
                        </div>
                      )}
                    </div>

                    {/* Tools */}
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
                        Tools
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {parsed.tools.map((t) =>
                          configEditable ? (
                            <span
                              key={t}
                              className="inline-flex items-center gap-1 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[11px] text-orion-fg-muted"
                            >
                              {t}
                              <button
                                type="button"
                                onClick={() => handleRemoveTool(t)}
                                aria-label={`Remove ${t}`}
                                className="text-orion-fg-faint transition-colors hover:text-orion-error"
                              >
                                <X className="h-2.5 w-2.5" strokeWidth={2.5} />
                              </button>
                            </span>
                          ) : (
                            <MetaChip key={t} tone="muted">
                              {t}
                            </MetaChip>
                          ),
                        )}
                        {parsed.tools.length === 0 && !configEditable && (
                          <span className="text-[11px] text-orion-fg-subtle">
                            Default set
                          </span>
                        )}
                        {configEditable && (
                          <input
                            type="text"
                            value={toolInput}
                            onChange={(e) => setToolInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleAddTool();
                              }
                            }}
                            placeholder="+ add tool"
                            className="w-28 rounded-pill border border-dashed border-orion-border bg-transparent px-2.5 py-0.5 text-[11px] text-orion-fg outline-none transition-colors placeholder:text-orion-fg-subtle focus:border-orion-gold"
                          />
                        )}
                      </div>
                    </div>

                    {/* Built-in: duplicate-to-vault seam */}
                    {!editableAgent && (
                      <div>
                        <DuplicateButton
                          onClick={handleCustomize}
                          duplicating={duplicating}
                          label="Duplicate to edit"
                        />
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <CapabilityFileViewer
                  fileName="config.yaml"
                  content={configText}
                  editable={configEditable}
                  onChange={handleConfigChange}
                  emptyHint="Open this agent in the desktop app to view its files."
                  rightSlot={
                    configEditable ? (
                      <SaveIndicator state={configSaveState} />
                    ) : !editableAgent ? (
                      <DuplicateButton
                        onClick={handleCustomize}
                        duplicating={duplicating}
                        label="Edit"
                      />
                    ) : null
                  }
                />
              )}
            </div>
          ) : (
            <CapabilityFileViewer
              fileName={activeFile}
              content={draft}
              editable={bodyEditable}
              onChange={handleDraftChange}
              loading={loading}
              emptyHint="Open this agent in the desktop app to view its files."
              rightSlot={
                !editableAgent ? (
                  <DuplicateButton
                    onClick={handleCustomize}
                    duplicating={duplicating}
                    label="Edit"
                  />
                ) : bodyEditable ? (
                  <SaveIndicator state={saveState} />
                ) : null
              }
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Built-in "duplicate into vault to edit" affordance. */
function DuplicateButton({
  onClick,
  duplicating,
  label,
}: {
  onClick: () => void;
  duplicating: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={duplicating}
      title="Creates an editable copy in your vault that overrides this built-in agent."
      className="inline-flex items-center gap-1.5 rounded-6 border border-orion-border-subtle px-2.5 py-1 text-[10.5px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold hover:text-orion-fg disabled:opacity-60"
    >
      {duplicating ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Pencil className="h-3 w-3" strokeWidth={2} />
      )}
      {label}
    </button>
  );
}

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[10.5px] text-orion-fg-subtle">
        <Loader2 className="h-3 w-3 animate-spin" />
        Saving…
      </span>
    );
  }
  if (state === "saved") {
    return <span className="text-[10.5px] text-orion-success">Saved</span>;
  }
  if (state === "error") {
    return <span className="text-[10.5px] text-orion-error">Save failed</span>;
  }
  return <span className="text-[10px] text-orion-fg-faint">Editable</span>;
}
