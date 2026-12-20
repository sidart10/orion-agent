/**
 * SkillWorkspace — the inline workspace for the selected skill (studio-skill-
 * workspace pattern). The skill analog of AgentWorkspace.
 *
 * A skill's structured config + instructions both live in SKILL.md (frontmatter
 * + body), so SKILL.md plays BOTH the role config.yaml plays for agents (the
 * meta source) AND the role of the primary editable doc. The meta strip
 * (Trigger / Tools) is a STRUCTURED editor over the parsed frontmatter; the
 * SKILL.md file view is a RAW editor. Both stay in parity: editing the meta
 * merges into the frontmatter (preserving the body + other keys) and re-reads;
 * editing SKILL.md raw re-derives the meta. Every write goes through the verbatim
 * `writeUserSkillFile` path so nothing is ever dropped.
 *
 * Nested files (scripts/, references/, …) are editable too for vault skills.
 * Vault skills are editable; built-ins are read-only with an "Edit" button that
 * copies them into the vault (faithful copy → same-slug override). NO AI bar
 * (Sid 2026-06-08: inline editing replaces the skill-driven AI bar in the
 * workspace).
 */

"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Sparkles, Pencil, Lock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useStudioStore } from "@/stores/studioStore";
import { useResourceConfigStore } from "@/stores/resourceConfigStore";
import { SkillFileTree } from "./SkillFileTree";
import { StudioEmptyState } from "./StudioEmptyState";
import { StudioMetaStrip, MetaField, MetaChip } from "./StudioMetaStrip";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { CapabilityFileViewer } from "@/components/markdown/CapabilityFileViewer";
import {
  readSkillFile,
  saveSkillFile,
  customizeBuiltinSkillInVault,
  parseSkillMd,
  isEditableSkillFile,
} from "@/lib/studio/skillEdit";
import type { StudioSkill } from "./skillIdentity";

const SAVE_DEBOUNCE_MS = 800;
type SaveState = "idle" | "saving" | "saved" | "error";

interface SkillWorkspaceProps {
  skill: StudioSkill | null;
}

export function SkillWorkspace({ skill }: SkillWorkspaceProps) {
  const slug = skill?.slug ?? null;
  const editable = skill?.editable ?? false;
  const selectSkill = useStudioStore((s) => s.selectSkill);
  const toggleSkill = useResourceConfigStore((s) => s.toggleSkill);

  // ── Active file (SKILL.md is the default + the meta source) ──
  const [activeFile, setActiveFile] = useState<string>("SKILL.md");
  const [skillMdText, setSkillMdText] = useState<string>(""); // SKILL.md (drives meta + raw editor)
  const [draft, setDraft] = useState<string>(""); // in-editor text (non-SKILL.md)
  const [loading, setLoading] = useState(false);

  const [skillMdSaveState, setSkillMdSaveState] = useState<SaveState>("idle");
  const [fileSaveState, setFileSaveState] = useState<SaveState>("idle");
  const [duplicating, setDuplicating] = useState(false);
  const [toggling, setToggling] = useState(false);

  const fileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filePending = useRef<{ slug: string; rel: string; content: string } | null>(null);
  const skillMdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skillMdPending = useRef<{ slug: string; content: string } | null>(null);

  const parsed = useMemo(() => parseSkillMd(skillMdText), [skillMdText]);
  const description = parsed.config.description || skill?.description || "";

  // ── SKILL.md persistence (verbatim) ──
  const persistSkillMd = useCallback((s: string, text: string) => {
    setSkillMdSaveState("saving");
    saveSkillFile(s, "SKILL.md", text)
      .then(() => {
        setSkillMdSaveState("saved");
      })
      .catch((err) => {
        setSkillMdSaveState("error");
        toast.error(err instanceof Error ? err.message : "Couldn't save SKILL.md.");
      });
  }, []);

  const flushSkillMd = useCallback(() => {
    if (skillMdTimer.current) {
      clearTimeout(skillMdTimer.current);
      skillMdTimer.current = null;
    }
    const p = skillMdPending.current;
    if (p) {
      skillMdPending.current = null;
      persistSkillMd(p.slug, p.content);
    }
  }, [persistSkillMd]);

  // ── Non-SKILL.md file persistence (verbatim) ──
  const persistFile = useCallback((s: string, rel: string, text: string) => {
    setFileSaveState("saving");
    saveSkillFile(s, rel, text)
      .then(() => {
        setFileSaveState("saved");
      })
      .catch((err) => {
        setFileSaveState("error");
        toast.error(err instanceof Error ? err.message : "Couldn't save the change.");
      });
  }, []);

  const flushFile = useCallback(() => {
    if (fileTimer.current) {
      clearTimeout(fileTimer.current);
      fileTimer.current = null;
    }
    const p = filePending.current;
    if (p) {
      filePending.current = null;
      persistFile(p.slug, p.rel, p.content);
    }
  }, [persistFile]);

  const flushAll = useCallback(() => {
    flushSkillMd();
    flushFile();
  }, [flushSkillMd, flushFile]);

  // ── Load SKILL.md on skill change (drives meta + the default view) ──
  const loadSkillMd = useCallback((s: string) => {
    readSkillFile(s, "SKILL.md")
      .then((t) => {
        const text = typeof t === "string" ? t : "";
        setSkillMdText(text);
      })
      .catch(() => {
        setSkillMdText("");
      });
  }, []);

  useEffect(() => {
    if (!slug) return;
    setActiveFile("SKILL.md");
    setSkillMdSaveState("idle");
    setFileSaveState("idle");
    setDraft("");
    loadSkillMd(slug);
    return flushAll;
  }, [slug, loadSkillMd, flushAll]);

  // ── Load a non-SKILL.md file ──
  const loadFile = useCallback(
    (s: string, rel: string) => {
      flushFile();
      setLoading(true);
      setFileSaveState("idle");
      setActiveFile(rel);
      readSkillFile(s, rel)
        .then((c) => {
          setDraft(typeof c === "string" ? c : "");
        })
        .catch(() => {
          setDraft("");
        })
        .finally(() => setLoading(false));
    },
    [flushFile],
  );

  const handleFileSelect = useCallback(
    (rel: string) => {
      if (!slug) return;
      if (rel === "SKILL.md") {
        flushFile();
        setActiveFile("SKILL.md");
        setLoading(false);
      } else {
        flushSkillMd();
        loadFile(slug, rel);
      }
    },
    [slug, loadFile, flushFile, flushSkillMd],
  );

  // ── SKILL.md raw edit (verbatim, debounced) ──
  const handleSkillMdChange = useCallback(
    (next: string) => {
      setSkillMdText(next);
      if (!slug) return;
      if (skillMdTimer.current) clearTimeout(skillMdTimer.current);
      if (!next.trim()) {
        skillMdPending.current = null;
        setSkillMdSaveState("idle");
        return;
      }
      skillMdPending.current = { slug, content: next };
      setSkillMdSaveState("saving");
      skillMdTimer.current = setTimeout(() => {
        skillMdTimer.current = null;
        const p = skillMdPending.current;
        if (p) {
          skillMdPending.current = null;
          persistSkillMd(p.slug, p.content);
        }
      }, SAVE_DEBOUNCE_MS);
    },
    [slug, persistSkillMd],
  );

  // ── Non-SKILL.md file edit (verbatim, debounced) ──
  const handleDraftChange = useCallback(
    (next: string) => {
      setDraft(next);
      if (!slug || activeFile === "SKILL.md") return;
      if (fileTimer.current) clearTimeout(fileTimer.current);
      filePending.current = { slug, rel: activeFile, content: next };
      setFileSaveState("saving");
      fileTimer.current = setTimeout(() => {
        fileTimer.current = null;
        const p = filePending.current;
        if (p) {
          filePending.current = null;
          persistFile(p.slug, p.rel, p.content);
        }
      }, SAVE_DEBOUNCE_MS);
    },
    [slug, activeFile, persistFile],
  );

  const handleCustomize = useCallback(() => {
    if (!skill || duplicating) return;
    setDuplicating(true);
    customizeBuiltinSkillInVault(skill.slug)
      .then(({ slug: s }) => {
        toast.success(`“${skill.name}” is now editable — saved to your vault.`);
        selectSkill(s);
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : "Couldn't make this skill editable.",
        );
      })
      .finally(() => setDuplicating(false));
  }, [skill, duplicating, selectSkill]);

  const handleEnabledChange = useCallback(
    (next: boolean) => {
      if (!skill || toggling) return;
      setToggling(true);
      toggleSkill(skill.slug, next).finally(() => setToggling(false));
    },
    [skill, toggling, toggleSkill],
  );

  if (!skill) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-orion-bg">
        <StudioEmptyState
          icon={Sparkles}
          title="Select a skill"
          hint="Choose a skill on the left to open its workspace — SKILL.md, its files, and what it can do."
        />
      </div>
    );
  }

  const isSkillMd = activeFile === "SKILL.md";
  const fileEditable = editable && (isSkillMd || isEditableSkillFile(activeFile));
  const editorValue = isSkillMd ? skillMdText : draft;
  const editorSaveState = isSkillMd ? skillMdSaveState : fileSaveState;

  return (
    <div className="flex h-full min-h-0 flex-col bg-orion-bg">
      {/* ── Identity + description ── */}
      <div className="px-8 pt-6">
        <div className="flex items-center gap-2.5">
          <span
            className="shrink-0 rounded-dot"
            style={{ width: 10, height: 10, backgroundColor: skill.identityColor }}
            aria-hidden="true"
          />
          <h1 className="font-serif text-[26px] leading-none tracking-[-0.01em] text-orion-fg">
            {skill.name}
          </h1>
          {!editable && (
            <span className="ml-1 inline-flex items-center gap-1 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[10px] font-medium text-orion-fg-muted">
              <Lock className="h-2.5 w-2.5" strokeWidth={2} />
              Built-in
            </span>
          )}
        </div>
        <p
          className="mb-4 mt-2.5 line-clamp-2 text-[13.5px] leading-relaxed text-orion-fg-muted"
          style={{ maxWidth: 640 }}
          title={description}
        >
          {description}
        </p>
      </div>

      {/* ── Meta strip (read-only; edit frontmatter in the SKILL.md editor) ── */}
      <StudioMetaStrip>
        <MetaField label="Trigger">
          <span className="text-[12.5px] text-orion-fg-muted">
            {parsed.config.trigger ?? `/${skill.slug}`}
          </span>
        </MetaField>

        <MetaField label="Status">
          <span
            data-testid="skill-enabled-state"
            className="text-[12.5px] text-orion-fg-muted"
          >
            {skill.enabled ? "Enabled" : "Disabled"}
          </span>
          <ToggleSwitch
            checked={skill.enabled}
            disabled={toggling}
            onChange={handleEnabledChange}
            label={`${skill.enabled ? "Disable" : "Enable"} ${skill.name}`}
            size="sm"
          />
        </MetaField>

        <MetaField label="Tools">
          {parsed.config.tools.length > 0 ? (
            parsed.config.tools.map((t) => (
              <MetaChip key={t} tone="muted">
                {t}
              </MetaChip>
            ))
          ) : (
            <span className="text-[11px] text-orion-fg-subtle">Default set</span>
          )}
        </MetaField>

        {parsed.config.version && (
          <MetaField label="Version">
            <span className="text-[12.5px] text-orion-fg-muted">
              {parsed.config.version}
            </span>
          </MetaField>
        )}
      </StudioMetaStrip>

      {/* ── Tree + content ── */}
      <div
        className="min-h-0 flex-1"
        style={{ display: "grid", gridTemplateColumns: "220px 1fr" }}
      >
        <div className="min-h-0 overflow-y-auto border-r border-orion-border-subtle bg-orion-bg-secondary">
          <SkillFileTree
            slug={skill.slug}
            activeFile={activeFile}
            onSelect={handleFileSelect}
          />
        </div>

        <CapabilityFileViewer
          fileName={activeFile}
          content={editorValue}
          editable={fileEditable}
          onChange={isSkillMd ? handleSkillMdChange : handleDraftChange}
          loading={loading}
          emptyHint="Open this skill in the desktop app to view its files."
          rightSlot={
            !editable ? (
              <button
                type="button"
                onClick={handleCustomize}
                disabled={duplicating}
                title="Creates an editable copy in your vault that overrides this built-in skill."
                className="inline-flex items-center gap-1.5 rounded-6 border border-orion-border-subtle px-2.5 py-1 text-[10.5px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold hover:text-orion-fg disabled:opacity-60"
              >
                {duplicating ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Pencil className="h-3 w-3" strokeWidth={2} />
                )}
                Edit
              </button>
            ) : fileEditable ? (
              <SaveIndicator state={editorSaveState} />
            ) : null
          }
        />
      </div>
    </div>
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
