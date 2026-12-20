/**
 * Shared helpers for the v3 Library Contacts surface (chunk 2).
 * Data model: `para_contacts` row + freeform `metadata` JSON + the contact
 * YAML file at `contact.path` (vault `Resources/contacts/<slug>.yaml`).
 */

import type { ParaContact } from "@/db/schema";

export interface ContactMeta {
  phone?: string;
  company?: string;
  role?: string;
  notes?: string;
  location?: string;
  tags?: string[];
  [key: string]: unknown;
}

export function parseContactMeta(metadata: string | null): ContactMeta {
  if (!metadata) return {};
  try {
    const parsed = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
    return parsed && typeof parsed === "object" ? (parsed as ContactMeta) : {};
  } catch {
    return {};
  }
}

/** Vault-relative pin path for a contact (`Resources/contacts/<file>.yaml`). */
export function contactPinPath(contact: ParaContact): string {
  const normalized = contact.path.replace(/\\/g, "/");
  const m = normalized.match(/(Resources|Archive)\/.*$/);
  return m ? m[0] : normalized;
}

/** Initials for the avatar — first letters of the first two words. */
export function contactInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/** "Apr 14" style short date from an ISO timestamp. */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** Group contacts by first letter (A–Z, '#' for non-alpha), sorted. */
export function groupByLetter(
  contacts: ParaContact[],
): { letter: string; contacts: ParaContact[] }[] {
  const groups = new Map<string, ParaContact[]>();
  for (const c of contacts) {
    const first = c.name.trim()[0]?.toUpperCase() ?? "#";
    const letter = /[A-Z]/.test(first) ? first : "#";
    const list = groups.get(letter) ?? [];
    list.push(c);
    groups.set(letter, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([letter, list]) => ({
      letter,
      contacts: list.sort((a, b) => a.name.localeCompare(b.name)),
    }));
}

export const AZ = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

/** The hero/dialog avatar gradient. */
export const AVATAR_GRADIENT =
  "linear-gradient(135deg, #2a1f3d 0%, #5c3a6b 100%)";
