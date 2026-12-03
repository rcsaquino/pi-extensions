import { randomUUID } from "node:crypto";
import { ExpectedError } from "./errors.ts";
import { ENTRY_LIMIT, PROFILE_LIMIT } from "./text.ts";

export interface ProfileMemory {
  id: string;
  content: string;
  position: number;
  created_at: string;
  updated_at: string;
  revision: number;
}

export interface ProfileSnapshot {
  text: string;
  entries: ProfileMemory[];
  characters: number;
  remaining: number;
}

export interface ProfileAddResult extends ProfileSnapshot { memory: ProfileMemory; created: boolean; note?: string }
export interface ProfileEditResult extends ProfileSnapshot { memory: ProfileMemory }
export interface ProfileDeleteResult extends ProfileSnapshot { deleted: ProfileMemory }

/** The prompt sees facts only. IDs and positions remain storage metadata. */
export function renderProfileMemory(entries: Pick<ProfileMemory, "content">[]): string {
  return entries.map((entry) => `- ${entry.content}`).join("\n");
}

export function buildProfileSnapshot(entries: ProfileMemory[]): ProfileSnapshot {
  const text = renderProfileMemory(entries);
  return { text, entries, characters: text.length, remaining: PROFILE_LIMIT - text.length };
}

export function newProfileId(): string {
  return `p_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

interface CapacityEntry { id: string; characters: number; content: string }

function described(entry: ProfileMemory): CapacityEntry {
  return { id: entry.id, characters: `- ${entry.content}`.length, content: entry.content };
}

/**
 * Exact capacity diagnostics for a refused profile operation. Profile entries
 * are never evicted or archived: the caller must shorten or delete explicitly.
 */
export function profileCapacityError(reason: string, operation: string, current: ProfileMemory[], proposed: ProfileMemory[], entry: ProfileMemory): ExpectedError {
  const currentCharacters = renderProfileMemory(current).length;
  const proposedCharacters = renderProfileMemory(proposed).length;
  const details = {
    reason,
    operation,
    limit: PROFILE_LIMIT,
    entry_limit: ENTRY_LIMIT,
    current_characters: currentCharacters,
    proposed_characters: proposedCharacters,
    over_by: Math.max(0, proposedCharacters - PROFILE_LIMIT),
    remaining: Math.max(0, PROFILE_LIMIT - currentCharacters),
    proposed_entry: described(entry),
    entries: current.map(described).sort((left, right) => right.characters - left.characters || left.id.localeCompare(right.id)),
    unchanged: true,
    next_actions: [
      "Shorten the fact or delete a lower-value profile entry.",
      "Save one-off details in long-term SQLite memory instead.",
      "Profile memory never evicts automatically; every removal must be explicit.",
    ],
  };
  const prefix = reason === "entry_too_large"
    ? `A single profile entry is ${entry.content.length} characters, over the ${ENTRY_LIMIT}-character per-entry limit.`
    : `Profile memory would be ${details.over_by} characters over the ${PROFILE_LIMIT}-character limit.`;
  return new ExpectedError("profile_capacity", `${prefix} The transaction was rolled back and no rows changed. Shorten the entry, delete a profile entry, or use long-term memory.`, details);
}
