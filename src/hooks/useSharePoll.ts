import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { captureHandledError } from "@/lib/errorHandler";
import { storage } from "@/lib/safeStorage";

/**
 * "Who's in?" polls (WEB-SHARE-005, migration 20261220000020_share_polls.sql).
 *
 * A signed-in user creates a poll for an event or one of their trip plans and
 * shares its code; friends vote In / Maybe / Out without an account. All three
 * calls go through SECURITY DEFINER RPCs, because anon has no table access.
 *
 * The voter is identified by a random token generated once per browser and
 * kept in safeStorage, so changing a vote updates the same row. Names come
 * back as plain text: render them as text nodes, never as HTML.
 */

export type SharePollChoice = "in" | "maybe" | "out";
export type SharePollTargetType = "event" | "trip";

export const SHARE_POLL_CHOICES: readonly SharePollChoice[] = ["in", "maybe", "out"];
export const SHARE_POLL_VOTER_TOKEN_KEY = "dmi_share_poll_voter_token";
export const SHARE_POLL_VOTER_NAME_KEY = "dmi_share_poll_voter_name";
export const SHARE_POLL_NAME_MAX = 40;
export const SHARE_POLL_TITLE_MAX = 120;

/** Mirrors the server's check in cast_share_poll_vote. */
const VOTER_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Same cleanup the server does (share_poll_clean_text): drop control and
 * invisible characters, collapse whitespace, trim, cap. The server is the
 * authority; this lets the form show what will be stored.
 */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const STRIP_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

export function normalizeSharePollText(value: string | null | undefined, max: number): string {
  return (value ?? "").replace(STRIP_RE, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

export function normalizeVoterName(value: string | null | undefined): string {
  return normalizeSharePollText(value, SHARE_POLL_NAME_MAX);
}

function randomToken(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  if (c && typeof c.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // No Web Crypto at all (very old engines). Not secret, only needs to be
  // unlikely to collide within one poll.
  let s = "";
  while (s.length < 32) s += Math.random().toString(36).slice(2);
  return s.slice(0, 32);
}

/** The browser's voter token, created on first use and reused afterwards. */
export function getSharePollVoterToken(): string {
  const saved = storage.getString(SHARE_POLL_VOTER_TOKEN_KEY);
  if (saved && VOTER_TOKEN_RE.test(saved)) return saved;
  const token = randomToken();
  storage.setString(SHARE_POLL_VOTER_TOKEN_KEY, token);
  return token;
}

/** The name this browser last voted with, to prefill the form. */
export function getSavedVoterName(): string {
  return normalizeVoterName(storage.getString(SHARE_POLL_VOTER_NAME_KEY));
}

export interface SharePoll {
  code: string;
  title: string;
  targetType: SharePollTargetType;
  targetId: string;
  createdAt: string;
  expiresAt: string;
  isExpired: boolean;
  counts: Record<SharePollChoice, number>;
  /** First names, oldest vote first, at most 50 per choice. Plain text. */
  names: Record<SharePollChoice, string[]>;
  myChoice: SharePollChoice | null;
  myName: string | null;
}

interface SharePollRow {
  code: string;
  title: string;
  target_type: SharePollTargetType;
  target_id: string;
  created_at: string;
  expires_at: string;
  is_expired: boolean;
  in_count: number | null;
  maybe_count: number | null;
  out_count: number | null;
  in_names: string[] | null;
  maybe_names: string[] | null;
  out_names: string[] | null;
  my_choice: SharePollChoice | null;
  my_name: string | null;
}

function toSharePoll(data: unknown): SharePoll | null {
  const row = (Array.isArray(data) ? data[0] : data) as SharePollRow | null | undefined;
  if (!row || !row.code) return null;
  const names = (list: string[] | null) => (list ?? []).map(String);
  return {
    code: row.code,
    title: row.title,
    targetType: row.target_type,
    targetId: row.target_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    isExpired: Boolean(row.is_expired),
    counts: {
      in: Number(row.in_count) || 0,
      maybe: Number(row.maybe_count) || 0,
      out: Number(row.out_count) || 0,
    },
    names: {
      in: names(row.in_names),
      maybe: names(row.maybe_names),
      out: names(row.out_names),
    },
    myChoice: row.my_choice ?? null,
    myName: row.my_name ?? null,
  };
}

export type SharePollErrorKind =
  | "not_found"
  | "expired"
  | "full"
  | "invalid"
  | "auth"
  | "rate_limited"
  | "unavailable"
  | "unknown";

interface RpcError {
  message?: string;
  code?: string;
  details?: string | null;
}

/** The migration raises named messages; this maps them for the UI. */
export function sharePollErrorKind(error: RpcError | null | undefined): SharePollErrorKind {
  const message = error?.message ?? "";
  if (message.includes("share_poll_not_found")) return "not_found";
  if (message.includes("share_poll_expired")) return "expired";
  if (message.includes("share_poll_full")) return "full";
  if (message.includes("share_poll_invalid")) return "invalid";
  if (message.includes("share_poll_auth") || error?.code === "42501") return "auth";
  if (message.includes("share_poll_rate")) return "rate_limited";
  // The migration is not applied yet: PostgREST cannot find the function.
  if (error?.code === "PGRST202" || error?.code === "42883") return "unavailable";
  return "unknown";
}

export class SharePollError extends Error {
  readonly kind: SharePollErrorKind;
  readonly code?: string;
  readonly details?: string | null;

  constructor(error: RpcError, action: string) {
    super(error.message || "Share poll request failed");
    this.name = "SharePollError";
    this.kind = sharePollErrorKind(error);
    this.code = error.code;
    this.details = error.details;
    if (this.kind === "unknown") {
      captureHandledError(this, { component: "useSharePoll", action, metadata: { code: error.code } });
    }
  }
}

export const sharePollQueryKey = (code: string | null | undefined) => ["share-poll", code ?? null] as const;

/**
 * Read a poll by code. Resolves to null for an unknown code. Passes this
 * browser's voter token so `myChoice` / `myName` reflect an earlier vote.
 */
export function useSharePoll(code: string | null | undefined) {
  const trimmed = (code ?? "").trim().toLowerCase();
  return useQuery({
    queryKey: sharePollQueryKey(trimmed || null),
    enabled: trimmed.length > 0,
    staleTime: 30 * 1000,
    retry: false,
    queryFn: async (): Promise<SharePoll | null> => {
      const { data, error } = await supabase.rpc("get_share_poll" as never, {
        p_code: trimmed,
        p_voter_token: getSharePollVoterToken(),
      } as never);
      if (error) throw new SharePollError(error, "get");
      return toSharePoll(data);
    },
  });
}

export interface CreateSharePollInput {
  targetType: SharePollTargetType;
  targetId: string;
  title: string;
}

/** Create a poll (signed-in users only). Resolves to the poll's code. */
export function useCreateSharePoll() {
  return useMutation({
    mutationFn: async ({ targetType, targetId, title }: CreateSharePollInput): Promise<string> => {
      const { data, error } = await supabase.rpc("create_share_poll" as never, {
        p_target_type: targetType,
        p_target_id: targetId,
        p_title: normalizeSharePollText(title, SHARE_POLL_TITLE_MAX),
      } as never);
      if (error) throw new SharePollError(error, "create");
      if (typeof data !== "string" || !data) {
        throw new SharePollError({ message: "create_share_poll returned no code" }, "create");
      }
      return data;
    },
  });
}

export interface CastSharePollVoteInput {
  choice: SharePollChoice;
  name: string;
}

/**
 * Vote, or change this browser's vote, on a poll. The server returns the
 * updated poll, which replaces the cached read so counts move at once.
 */
export function useCastSharePollVote(code: string | null | undefined) {
  const queryClient = useQueryClient();
  const trimmed = (code ?? "").trim().toLowerCase();

  return useMutation({
    mutationFn: async ({ choice, name }: CastSharePollVoteInput): Promise<SharePoll | null> => {
      const voterName = normalizeVoterName(name);
      if (!trimmed || !voterName || !SHARE_POLL_CHOICES.includes(choice)) {
        throw new SharePollError({ message: "share_poll_invalid", code: "22023" }, "vote");
      }
      const { data, error } = await supabase.rpc("cast_share_poll_vote" as never, {
        p_code: trimmed,
        p_voter_token: getSharePollVoterToken(),
        p_voter_name: voterName,
        p_choice: choice,
      } as never);
      if (error) throw new SharePollError(error, "vote");
      storage.setString(SHARE_POLL_VOTER_NAME_KEY, voterName);
      return toSharePoll(data);
    },
    onSuccess: (poll) => {
      if (poll) queryClient.setQueryData(sharePollQueryKey(trimmed), poll);
      else queryClient.invalidateQueries({ queryKey: sharePollQueryKey(trimmed) });
    },
  });
}
