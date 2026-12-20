/**
 * ContactEditDialog — the v3 contact edit/create modal:
 * 620px dialog over a dimmed backdrop, avatar
 * header, labeled field grid (gold focus ring), tag chips input, short-note
 * textarea, warn strip with the REAL save path, Cancel + gold Save footer.
 *
 * Save path ported from the v2 ContactEdit (dual-write invariant):
 * `write_yaml_file` IPC to the vault YAML + para_contacts DB row.
 *
 * Grounded deviations from the mockup: no Timezone select and no
 * Referred-by select (neither exists in the data model yet); no suggested-
 * tag chips (no tag index to suggest from); no kbd hint line in the footer
 * (no-keyboard-shortcut-hints — Esc/⌘Enter still WORK, they're just not
 * advertised).
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import { X, Mail, Phone, Check } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { ParaContact } from "@/db/schema";
import { cn } from "@/lib/utils";
import { db } from "@/db";
import { logger } from "@/lib/logger";
import { getResourcesDir } from "@/lib/path-service";
import { RESOURCES_CONTACTS_DIR } from "@/lib/para/resources";
import {
  AVATAR_GRADIENT,
  contactInitials,
  parseContactMeta,
} from "./contact-utils";

export interface ContactEditDialogProps {
  /** Existing contact, or null = create mode. */
  contact: ParaContact | null;
  /** Parsed YAML of the existing contact (extra keys survive the save). */
  yamlData: Record<string, unknown> | null;
  onClose: () => void;
  /** Called after a successful save (caller refreshes + closes). */
  onSaved: () => void;
}

interface FormState {
  name: string;
  role: string;
  company: string;
  location: string;
  email: string;
  phone: string;
  relationship: string;
  tags: string[];
  notes: string;
}

function generateContactId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "cont_";
  for (let i = 0; i < 12; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

function nameToSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "unnamed-contact"
  );
}

function FieldLabel({
  text,
  required,
  hint,
}: {
  text: string;
  required?: boolean;
  hint?: string;
}) {
  return (
    <label className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-orion-fg-subtle">
      {text}
      {required && <span className="text-orion-gold">·</span>}
      {hint && (
        <span className="ml-auto text-[11px] font-normal normal-case tracking-normal text-orion-fg-faint">
          {hint}
        </span>
      )}
    </label>
  );
}

const inputClass =
  "rounded-6 w-full border border-orion-border bg-orion-bg-secondary px-3 py-[9px] text-[13px] text-orion-fg outline-hidden transition-colors hover:border-orion-border focus:border-orion-gold focus:bg-orion-bg placeholder:text-orion-fg-faint";

export function ContactEditDialog({
  contact,
  yamlData,
  onClose,
  onSaved,
}: ContactEditDialogProps) {
  const isCreate = contact === null;
  const meta = useMemo(
    () => (contact ? parseContactMeta(contact.metadata) : {}),
    [contact],
  );

  const [form, setForm] = useState<FormState>(() => ({
    name: contact?.name ?? "",
    role: meta.role ?? "",
    company: meta.company ?? "",
    location: meta.location ?? "",
    email: contact?.email ?? "",
    phone: meta.phone ?? "",
    relationship: contact?.relationship ?? "",
    tags: meta.tags ?? [],
    notes: meta.notes ?? "",
  }));
  const [tagDraft, setTagDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const addTag = (raw: string) => {
    const tag = raw.trim().replace(/^#+/, "");
    if (!tag) return;
    const norm = `#${tag}`;
    if (!form.tags.includes(norm)) set("tags", [...form.tags, norm]);
    setTagDraft("");
  };

  const savePath = useMemo(() => {
    if (contact?.path) return contact.path;
    const slug = nameToSlug(form.name || "unnamed-contact");
    return `${getResourcesDir()}/${RESOURCES_CONTACTS_DIR}/${slug}.yaml`;
  }, [contact, form.name]);

  const handleSave = async () => {
    if (!form.name.trim() || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const now = new Date().toISOString();
      const id = contact?.id ?? generateContactId();
      const type = contact?.type ?? "person";

      const yamlContent: Record<string, unknown> = {
        ...(yamlData ?? {}),
        id,
        name: form.name,
        type,
        ...(form.email ? { email: form.email } : {}),
        ...(form.phone ? { phone: form.phone } : {}),
        ...(form.relationship ? { relationship: form.relationship } : {}),
        ...(form.company ? { company: form.company } : {}),
        ...(form.location ? { location: form.location } : {}),
        ...(form.role ? { role: form.role } : {}),
        ...(form.notes ? { notes: form.notes } : {}),
        ...(form.tags.length ? { tags: form.tags } : {}),
        ...(isCreate ? { created_at: now } : {}),
        updated_at: now,
      };
      await invoke("write_yaml_file", { path: savePath, content: yamlContent });

      const metadata = JSON.stringify({
        phone: form.phone || undefined,
        company: form.company || undefined,
        role: form.role || undefined,
        location: form.location || undefined,
        notes: form.notes || undefined,
        tags: form.tags.length ? form.tags : undefined,
      });

      if (isCreate) {
        await db.execute(
          `INSERT OR REPLACE INTO para_contacts (id, name, type, email, relationship, path, metadata, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            form.name,
            type,
            form.email || null,
            form.relationship || null,
            savePath,
            metadata,
            now,
            now,
          ],
        );
      } else {
        await db.execute(
          `UPDATE para_contacts SET name = ?, email = ?, relationship = ?, metadata = ?, updated_at = ? WHERE id = ?`,
          [
            form.name,
            form.email || null,
            form.relationship || null,
            metadata,
            now,
            id,
          ],
        );
      }
      onSaved();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(message);
      logger.error("[Library/ContactEdit] save failed:", err);
    } finally {
      setSaving(false);
    }
  };

  // Esc closes, ⌘Enter saves (bindings work; not advertised in the UI).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void handleSave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
     
  }, [form, saving]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55"
      style={{ padding: 40 }}
      onClick={onClose}
      data-testid="contact-edit-dialog"
    >
      <div
        className="rounded-card flex w-full flex-col overflow-hidden border border-orion-border bg-orion-surface shadow-2xl"
        style={{ maxWidth: 620, maxHeight: "86vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header
          className="flex items-center border-b border-orion-border"
          style={{ padding: "24px 32px 20px", gap: 14 }}
        >
          <div
            className="flex shrink-0 items-center justify-center font-serif"
            style={{
              width: 44,
              height: 44,
              borderRadius: "50%",
              background: AVATAR_GRADIENT,
              fontSize: 16,
              color: "#e8e6e3",
            }}
          >
            {contactInitials(form.name || "?")}
          </div>
          <div className="min-w-0 flex-1">
            <div
              className="font-serif text-orion-fg"
              style={{ fontSize: 22, lineHeight: 1.15, letterSpacing: "-0.005em" }}
            >
              {isCreate ? "New contact" : "Edit contact"}
            </div>
            <div className="mt-0.5 truncate text-[11.5px] text-orion-fg-subtle">
              {savePath.split("/").slice(-1)[0]} · Library / Contacts
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded-6 flex items-center justify-center border border-orion-border bg-orion-bg-tertiary text-orion-fg-subtle hover:text-orion-fg"
            style={{ width: 32, height: 32 }}
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </header>

        {/* Body */}
        <div
          className="flex flex-1 flex-col overflow-y-auto"
          style={{ padding: "24px 32px", gap: 20 }}
        >
          {saveError && (
            <div className="border border-orion-error/30 bg-orion-error/10 px-4 py-3">
              <p className="text-[12px] text-orion-error">{saveError}</p>
            </div>
          )}

          <div className="grid grid-cols-2" style={{ gap: 14 }}>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Name" required />
              <input
                className={inputClass}
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                data-testid="contact-field-name"
              />
            </div>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Title" />
              <input
                className={inputClass}
                value={form.role}
                onChange={(e) => set("role", e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2" style={{ gap: 14 }}>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Company" />
              <input
                className={inputClass}
                value={form.company}
                onChange={(e) => set("company", e.target.value)}
              />
            </div>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Location" />
              <input
                className={inputClass}
                value={form.location}
                placeholder="City, State"
                onChange={(e) => set("location", e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col" style={{ gap: 6 }}>
            <FieldLabel
              text="Email"
              hint="Primary — used for intros + calendar matching"
            />
            <div className="relative flex items-center">
              <Mail
                className="pointer-events-none absolute h-3.5 w-3.5 text-orion-fg-subtle"
                style={{ left: 11 }}
                strokeWidth={1.8}
              />
              <input
                className={inputClass}
                style={{ paddingLeft: 34 }}
                type="email"
                value={form.email}
                onChange={(e) => set("email", e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2" style={{ gap: 14 }}>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Phone" />
              <div className="relative flex items-center">
                <Phone
                  className="pointer-events-none absolute h-3.5 w-3.5 text-orion-fg-subtle"
                  style={{ left: 11 }}
                  strokeWidth={1.8}
                />
                <input
                  className={inputClass}
                  style={{ paddingLeft: 34 }}
                  type="tel"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-col" style={{ gap: 6 }}>
              <FieldLabel text="Relationship" />
              <input
                className={inputClass}
                value={form.relationship}
                placeholder="Customer, investor, friend…"
                onChange={(e) => set("relationship", e.target.value)}
              />
            </div>
          </div>

          {/* Tags */}
          <div className="flex flex-col" style={{ gap: 6 }}>
            <FieldLabel text="Tags" hint="Press Enter to add" />
            <div
              className="rounded-6 flex flex-wrap items-center border border-orion-border bg-orion-bg-secondary focus-within:border-orion-gold focus-within:bg-orion-bg"
              style={{ gap: 6, padding: "7px 10px", minHeight: 40 }}
            >
              {form.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-pill inline-flex items-center border border-orion-border bg-orion-bg-tertiary text-[11.5px] text-orion-fg"
                  style={{ gap: 5, padding: "3px 4px 3px 10px" }}
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove ${tag}`}
                    onClick={() =>
                      set("tags", form.tags.filter((t) => t !== tag))
                    }
                    className="rounded-dot flex h-4 w-4 items-center justify-center text-orion-fg-subtle hover:bg-orion-bg-tertiary hover:text-orion-fg"
                  >
                    <X className="h-[9px] w-[9px]" strokeWidth={2.5} />
                  </button>
                </span>
              ))}
              <input
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTag(tagDraft);
                  } else if (
                    e.key === "Backspace" &&
                    !tagDraft &&
                    form.tags.length
                  ) {
                    set("tags", form.tags.slice(0, -1));
                  }
                }}
                placeholder="Add tag…"
                className="min-w-[100px] flex-1 bg-transparent px-1 py-[3px] text-[12.5px] text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
              />
            </div>
          </div>

          {/* Short note */}
          <div className="flex flex-col" style={{ gap: 6 }}>
            <FieldLabel text="Short note" hint="What do you want to remember first?" />
            <textarea
              className={cn(inputClass, "resize-y")}
              style={{ minHeight: 80, lineHeight: 1.55 }}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="One-line context…"
            />
          </div>

          {/* Save-path strip */}
          <div
            className="rounded-card flex items-start border border-orion-gold/25 bg-orion-gold/[0.12] text-[11.5px] leading-[1.5] text-orion-fg-muted"
            style={{ gap: 10, padding: "10px 14px" }}
          >
            <span>
              Changes save to{" "}
              <strong className="font-medium text-orion-fg">{savePath}</strong>
            </span>
          </div>
        </div>

        {/* Footer */}
        <footer
          className="flex items-center justify-end border-t border-orion-border bg-orion-bg-secondary"
          style={{ padding: "18px 32px", gap: 10 }}
        >
          <button
            type="button"
            onClick={onClose}
            className="rounded-6 border border-orion-border bg-transparent px-[18px] py-[9px] text-[12.5px] text-orion-fg-muted hover:text-orion-fg"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!form.name.trim() || saving}
            data-testid="contact-save"
            className="rounded-6 flex items-center bg-orion-gold px-5 py-[9px] text-[12.5px] font-medium text-[#1A1A1A] disabled:opacity-50"
            style={{ gap: 7 }}
          >
            <Check className="h-[13px] w-[13px]" strokeWidth={2} />
            {saving ? "Saving…" : "Save changes"}
          </button>
        </footer>
      </div>
    </div>
  );
}
