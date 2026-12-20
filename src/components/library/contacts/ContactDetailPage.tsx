/**
 * ContactDetailPage — the v3 contact detail:
 * breadcrumb topbar with Edit action, hero (avatar + name + role +
 * pills + round pin button), Details card (icon rows — only fields with
 * real values), Notes (rendered markdown), linked Projects.
 *
 * Grounded deviations from the mockup: "Start chat" / "Archive" actions and
 * the "Related sessions" section wait until their backends exist; the
 * Details card renders only populated fields; notes come from the contact's
 * metadata (there is no separate notes.md yet).
 */

"use client";

import {
  Mail,
  Phone,
  Building2,
  MapPin,
  BriefcaseBusiness,
  Users,
  Tags,
  Pin,
  Pencil,
  Folder,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import { useContactDetail } from "@/hooks/useContactDetail";
import { useLibraryStore } from "@/stores/libraryStore";
import {
  AVATAR_GRADIENT,
  contactInitials,
  contactPinPath,
  parseContactMeta,
} from "./contact-utils";

export interface ContactDetailPageProps {
  contactId: string;
  onBack: () => void;
  onEdit: () => void;
}

function SectionHeading({
  text,
  trailing,
}: {
  text: string;
  trailing?: string;
}) {
  return (
    <div
      className="flex items-baseline gap-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle"
      style={{ margin: "24px 0 14px" }}
    >
      {text}
      <span className="h-px flex-1 bg-orion-border" />
      {trailing && (
        <span className="text-[11px] normal-case tracking-normal text-orion-fg-faint">
          {trailing}
        </span>
      )}
    </div>
  );
}

function FmRow({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className="flex items-center border-t border-orion-border first:border-t-0"
      style={{ padding: "12px 18px", gap: 14 }}
    >
      <Icon className="h-[18px] w-[18px] shrink-0 text-orion-fg-subtle" strokeWidth={1.8} />
      <span
        className="shrink-0 text-[11.5px] font-medium uppercase tracking-[0.06em] text-orion-fg-subtle"
        style={{ width: 110 }}
      >
        {label}
      </span>
      <span className="flex-1 text-[12.5px] text-orion-fg">{children}</span>
    </div>
  );
}

function TagPill({ text }: { text: string }) {
  return (
    <span className="rounded-pill bg-orion-bg-tertiary px-2.5 py-[3px] text-[10.5px] font-medium text-orion-fg-muted">
      {text}
    </span>
  );
}

export function ContactDetailPage({
  contactId,
  onBack,
  onEdit,
}: ContactDetailPageProps) {
  const { contact, yamlData, linkedProjects, loading } = useContactDetail(contactId);
  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);

  if (loading || !contact) {
    return (
      <div className="flex justify-center pt-12">
        <div className="rounded-dot h-6 w-6 animate-spin border-2 border-orion-gold border-t-transparent" />
      </div>
    );
  }

  const meta = parseContactMeta(contact.metadata);
  const pinRel = contactPinPath(contact);
  const pinned = isPinned("contact", pinRel);
  const roleLine = [meta.role || contact.relationship, meta.company]
    .filter(Boolean)
    .join(" · ");
  const tags = meta.tags ?? [];
  const dossierBody =
    typeof yamlData?.__body === "string" ? yamlData.__body.trim() : "";

  return (
    <div data-testid="contact-detail-page">
      {/* Topbar: crumbs + actions */}
      <nav
        className="sticky top-0 z-10 flex items-center border-b border-orion-border bg-orion-bg"
        style={{ height: 44, gap: 18 }}
      >
        <div className="flex items-center gap-2 text-[12.5px]">
          <button
            type="button"
            onClick={onBack}
            className="text-orion-fg-subtle hover:text-orion-fg-muted"
          >
            Contacts
          </button>
          <span className="text-orion-fg-faint">/</span>
          <span className="font-medium text-orion-fg">{contact.name}</span>
        </div>
        <div className="ml-auto">
          <button
            type="button"
            onClick={onEdit}
            data-testid="contact-edit-btn"
            className="rounded-6 flex items-center gap-1.5 border border-orion-border bg-orion-bg-tertiary px-3 py-1.5 text-[11.5px] text-orion-fg-muted hover:border-orion-border hover:text-orion-fg"
          >
            <Pencil className="h-3 w-3" strokeWidth={1.8} />
            Edit
          </button>
        </div>
      </nav>

      <div style={{ maxWidth: 860 }}>
        {/* Hero */}
        <section className="flex items-start" style={{ gap: 24, padding: "40px 0 28px" }}>
          <div
            className="flex shrink-0 items-center justify-center font-serif"
            style={{
              width: 96,
              height: 96,
              borderRadius: "50%",
              background: AVATAR_GRADIENT,
              fontSize: 36,
              color: "#e8e6e3",
            }}
          >
            {contactInitials(contact.name)}
          </div>
          <div className="min-w-0 flex-1">
            <h1
              className="font-serif text-orion-fg"
              style={{ fontSize: 32, lineHeight: 1.1, letterSpacing: "-0.01em", marginBottom: 6 }}
            >
              {contact.name}
            </h1>
            {roleLine && (
              <div className="text-[15px] text-orion-fg-muted" style={{ marginBottom: 12 }}>
                {roleLine}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {contact.relationship && meta.role && (
                <span className="rounded-pill border border-orion-border bg-orion-bg-tertiary px-2.5 py-[3px] text-[10.5px] font-medium text-orion-fg-muted">
                  {contact.relationship}
                </span>
              )}
              {tags.map((t) => (
                <TagPill key={t} text={t.startsWith("#") ? t : `#${t}`} />
              ))}
            </div>
          </div>
          <button
            type="button"
            title={pinned ? "Unpin" : "Pin"}
            aria-pressed={pinned}
            data-testid="contact-detail-pin"
            onClick={() => void togglePin("contact", pinRel, !pinned)}
            className={cn(
              "flex shrink-0 items-center justify-center text-orion-gold",
              pinned
                ? "border-orion-gold/30 bg-orion-gold/[0.12]"
                : "border-orion-border bg-orion-bg-tertiary opacity-60 hover:opacity-100",
            )}
            style={{ width: 32, height: 32, borderRadius: "50%", borderWidth: 1, borderStyle: "solid" }}
          >
            <Pin className="h-3.5 w-3.5" fill={pinned ? "currentColor" : "none"} strokeWidth={1.5} />
          </button>
        </section>

        {/* Details */}
        <SectionHeading text="Details" />
        <div
          className="rounded-card overflow-hidden border border-orion-border bg-orion-bg-secondary"
          style={{ marginBottom: 36 }}
        >
          {contact.email && (
            <FmRow icon={Mail} label="Email">
              <a
                href={`mailto:${contact.email}`}
                className="text-orion-gold hover:underline"
              >
                {contact.email}
              </a>
            </FmRow>
          )}
          {meta.phone && (
            <FmRow icon={Phone} label="Phone">
              {meta.phone}
            </FmRow>
          )}
          {meta.company && (
            <FmRow icon={Building2} label="Company">
              {meta.company}
            </FmRow>
          )}
          {meta.location && (
            <FmRow icon={MapPin} label="Location">
              {meta.location}
            </FmRow>
          )}
          {meta.role && (
            <FmRow icon={BriefcaseBusiness} label="Title">
              {meta.role}
            </FmRow>
          )}
          {contact.relationship && (
            <FmRow icon={Users} label="Relationship">
              {contact.relationship}
            </FmRow>
          )}
          {tags.length > 0 && (
            <FmRow icon={Tags} label="Tags">
              <span className="flex flex-wrap gap-1.5">
                {tags.map((t) => (
                  <TagPill key={t} text={t.startsWith("#") ? t : `#${t}`} />
                ))}
              </span>
            </FmRow>
          )}
          {!contact.email &&
            !meta.phone &&
            !meta.company &&
            !meta.location &&
            !meta.role &&
            !contact.relationship &&
            tags.length === 0 && (
              <div
                className="text-[12.5px] text-orion-fg-subtle"
                style={{ padding: "12px 18px" }}
              >
                No details yet — add some with Edit.
              </div>
            )}
        </div>

        {/* Notes */}
        {meta.notes && (
          <>
            <SectionHeading text="Notes" />
            <div className="prose prose-sm" style={{ maxWidth: 640 }}>
              <MarkdownView source={meta.notes} />
            </div>
          </>
        )}

        {dossierBody && (
          <>
            <SectionHeading text="Dossier" />
            <div className="prose prose-sm" style={{ maxWidth: 720 }}>
              <MarkdownView source={dossierBody} />
            </div>
          </>
        )}

        {/* Linked projects (real relation data) */}
        {linkedProjects.length > 0 && (
          <>
            <SectionHeading
              text="Projects"
              trailing={String(linkedProjects.length)}
            />
            <div className="flex flex-col" style={{ gap: 6 }}>
              {linkedProjects.map((p) => (
                <div
                  key={p.id}
                  className="rounded-card flex items-center border border-orion-border bg-orion-bg-secondary"
                  style={{ gap: 14, padding: "12px 16px" }}
                >
                  <span
                    className="rounded-card flex shrink-0 items-center justify-center bg-orion-bg-tertiary text-orion-fg-muted"
                    style={{ width: 34, height: 34 }}
                  >
                    <Folder className="h-4 w-4" strokeWidth={1.8} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-orion-fg">
                      {p.name}
                    </div>
                    {p.description && (
                      <div className="truncate text-[11.5px] text-orion-fg-subtle">
                        {p.description}
                      </div>
                    )}
                  </div>
                  <span className="rounded-pill shrink-0 border border-orion-border bg-orion-bg-tertiary px-2 py-0.5 text-[10px] text-orion-fg-muted">
                    {p.status}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
