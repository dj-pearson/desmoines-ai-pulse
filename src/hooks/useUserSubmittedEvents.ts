import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from '@/integrations/supabase/types';
import { createLogger } from '@/lib/logger';
import { useAuth } from "./useAuth";
import { handleError } from "@/lib/errorHandler";
import { formatEventPart } from "@/lib/timezone";
import { SubmissionNotDeletedError, SubmissionNotEditableError } from "@/lib/submissionActions";
import { notifySubmissionDecision } from "@/lib/submissionNotify";

const log = createLogger('useUserSubmittedEvents');

/** The columns UserSubmittedEvent declares; the table also has triage fields. */
const SUBMITTED_EVENT_COLUMNS =
  'id, user_id, title, description, date, start_time, end_time, venue, location, address, price, category, website_url, contact_email, contact_phone, image_url, tags, status, admin_notes, admin_reviewed_by, admin_reviewed_at, submitted_at, created_at, updated_at';

/**
 * What the organizer's own list reads: the declared columns plus the two triage
 * stamps the timeline shows. quality_score and triage_reasons stay server-side;
 * they are the reviewer's notes on the organizer, not the organizer's data.
 */
const OWN_SUBMISSION_COLUMNS = `${SUBMITTED_EVENT_COLUMNS}, triaged_at, auto_decided`;

export interface UserSubmittedEvent {
  id: string;
  user_id: string;
  title: string;
  description?: string;
  date?: string;
  start_time?: string;
  end_time?: string;
  venue?: string;
  location?: string;
  address?: string;
  price?: string;
  category?: string;
  website_url?: string;
  contact_email?: string;
  contact_phone?: string;
  image_url?: string;
  tags?: string[];
  status: 'pending' | 'approved' | 'rejected' | 'needs_revision';
  admin_notes?: string;
  admin_reviewed_by?: string;
  admin_reviewed_at?: string;
  submitted_at: string;
  created_at: string;
  updated_at: string;
  /** When the automatic check ran (triage-event-submission). Own list only. */
  triaged_at?: string | null;
  /** True when the automatic check made the decision itself. Own list only. */
  auto_decided?: boolean | null;
  /**
   * The published events row's id, when this submission has a visible listing
   * (WEB-ADS-008). Hydrated by useUserSubmittedEvents from a second query, not
   * a column. Null while pending, while hidden pending a re-review, and
   * everywhere 20260920000001 has not been applied.
   */
  live_event_id?: string | null;
  /** events.view_count of that listing, from the same second query. */
  live_view_count?: number | null;
  /** Hydrated by useAllSubmittedEvents from a separate profiles query. */
  profiles?: {
    first_name: string | null;
    last_name: string | null;
    email: string | null;
  } | null;
}

/**
 * Fire-and-forget notification to the edge function.
 * Errors are logged but never block the UI flow.
 */
async function sendEventNotification(payload: {
  notificationType: string;
  eventId: string;
  eventTitle: string;
  eventDate?: string;
  eventVenue?: string;
  eventCategory?: string;
  submitterEmail?: string;
  submitterName?: string;
  adminNotes?: string;
}) {
  try {
    await supabase.functions.invoke('notify-event-submission', {
      body: payload,
    });
  } catch (err) {
    // Best-effort – don't block the user
    if (import.meta.env.DEV) {
      console.warn('Event notification failed (non-blocking):', err);
    }
  }
}

/**
 * Sends a pending submission for review: the notice to the admins and the
 * automatic check, which publishes, declines or queues it. Neither is waited
 * for. The organizer's list is read again once the check settles, so the
 * dashboard shows the decision without a reload.
 */
function requestSubmissionReview(
  submission: Pick<UserSubmittedEvent, 'id' | 'title' | 'date' | 'venue' | 'category'>,
  user: NonNullable<ReturnType<typeof useAuth>['user']>,
  queryClient: QueryClient,
): void {
  void sendEventNotification({
    notificationType: 'event_submitted',
    eventId: submission.id,
    eventTitle: submission.title,
    eventDate: formatEventPart(submission, 'MMM d, yyyy') ?? undefined,
    eventVenue: submission.venue || undefined,
    eventCategory: submission.category || undefined,
    submitterEmail: user.email || undefined,
    submitterName: user.user_metadata?.full_name || user.email || undefined,
  });

  void supabase.functions
    .invoke('triage-event-submission', { body: { submissionId: submission.id } })
    .catch((err) => {
      if (import.meta.env.DEV) console.error('triage-event-submission failed', err);
    })
    .then(() => queryClient.invalidateQueries({ queryKey: ['user-submitted-events'] }));
}

export function useUserSubmittedEvents() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ['user-submitted-events', user?.id],
    queryFn: async (): Promise<UserSubmittedEvent[]> => {
      if (!user) throw new Error('User not authenticated');

      const { data, error} = await supabase
        .from('user_submitted_events')
        .select(OWN_SUBMISSION_COLUMNS)
        .eq('user_id', user.id)
        .order('submitted_at', { ascending: false });

      if (error) throw error;
      const submissions = (data || []) as UserSubmittedEvent[];
      if (submissions.length === 0) return submissions;

      // WEB-ADS-008 AC5: the live listing, so the dashboard can link an
      // organizer to their own event instead of telling them it is approved
      // and leaving them to search a thousand-row list for it.
      //
      // A SECOND QUERY RATHER THAN AN EMBED, deliberately. PostgREST embeds
      // resolve through FOREIGN KEYS and 20260920000001 adds none: a
      // submission can be deleted while its published listing stays up, which
      // an FK would either block or cascade. A PGRST200 here would fail the
      // WHOLE query and take the submissions list with it.
      //
      // Best-effort: before the migration is applied submission_id does not
      // exist and this 42703s, in which case no submission gets a link and the
      // list renders exactly as it does today.
      // THE BUILDER IS CAST, AND THE REASON IS COMPILE TIME, not style.
      // types.ts is generated from the DEPLOYED schema, so until
      // 20260920000001 is applied `submission_id` is not a column it knows:
      // PostgREST's typings resolve the select to
      // SelectQueryError<"column 'submission_id' does not exist on 'events'">,
      // and the .in()/.eq() after it get re-instantiated over that union until
      // tsc gives up with TS2589. unknownTable.ts measured the same shape at
      // 89s and 7.8M instantiations in one file. That helper cannot be used
      // here - check-unknown-tables fails it for a table types.ts DOES know -
      // so the chain is typed at its edges instead, which is also the only
      // place the row shape is worth stating.
      type LiveRow = { id: string; submission_id: string | null; view_count: number | null };
      const eventsBySubmission = supabase.from('events') as unknown as {
        select(columns: string): {
          in(column: string, values: string[]): {
            eq(
              column: string,
              value: boolean,
            ): {
              is(
                column: string,
                value: null,
              ): PromiseLike<{ data: LiveRow[] | null; error: { message: string } | null }>;
            };
          };
        };
      };

      const { data: published, error: publishedError } = await eventsBySubmission
        .select('id, submission_id, view_count')
        .in('submission_id', submissions.map((s) => s.id))
        .eq('is_hidden', false)
        // BOTH unpublish switches. A moderator hiding a row and the agent
        // sweep retiring an expired one are different facts, and a reader that
        // honours one would link an organizer to a listing that is gone
        // (check-event-unpublish-filters, which caught exactly this).
        .is('archived_at', null);

      if (publishedError) {
        if (import.meta.env.DEV) console.error('published listing lookup failed', publishedError);
        return submissions;
      }

      const liveById = new Map(
        (published ?? [])
          .filter((row) => row.submission_id)
          .map((row) => [row.submission_id as string, row]),
      );
      return submissions.map((s) => {
        const live = liveById.get(s.id);
        return {
          ...s,
          live_event_id: live?.id ?? null,
          live_view_count: typeof live?.view_count === 'number' ? live.view_count : null,
        };
      });
    },
    enabled: !!user,
  });
}

export function useSubmitEvent() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async (eventData: Omit<UserSubmittedEvent, 'id' | 'user_id' | 'status' | 'submitted_at' | 'created_at' | 'updated_at'>) => {
      if (!user) throw new Error('User not authenticated');

      const { data, error } = await supabase
        .from('user_submitted_events')
        .insert([
          {
            ...eventData,
            user_id: user.id,
          }
        ])
        .select()
        .single();

      if (error) throw error;

      requestSubmissionReview(data as UserSubmittedEvent, user, queryClient);

      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-submitted-events'] });
    },
  });
}

/**
 * What saving an edit did to the published listing: "hidden" took a live one
 * down, "not_live" means there was none to take down, and "failed" means it may
 * still be up with the old details.
 */
export type ListingTakedown = 'hidden' | 'not_live' | 'failed';

export function useUpdateEvent() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    // TYPED AS THE TABLE'S OWN Update ROW, not Partial<UserSubmittedEvent>.
    // That interface now carries `profiles`, which is hydrated from a separate
    // query and is not a column - passing it here would be PGRST204 and the
    // whole update would be lost, which is the class WEB-QA-034 is about.
    mutationFn: async ({
      id,
      ...eventData
    }: Database['public']['Tables']['user_submitted_events']['Update'] & { id: string }) => {
      // maybeSingle, not single: RLS answers an update it refuses with ZERO
      // rows and no error. The owner's UPDATE policy matches only editable
      // states, so zero rows means "this left an editable state", and the
      // form says exactly that instead of "Failed to submit event".
      const { data, error } = await supabase
        .from('user_submitted_events')
        .update(eventData)
        .eq('id', id)
        .select(SUBMITTED_EVENT_COLUMNS)
        .maybeSingle();

      if (error) throw error;
      if (!data) throw new SubmissionNotEditableError();

      // WEB-ADS-008 AC3: an edit after approval UNPUBLISHES until it is
      // re-approved.
      //
      // EventSubmissionForm already sets status back to 'pending' on an edit,
      // which was the right half. The other half was missing: the published
      // listing stayed up, unchanged, so an organizer correcting a wrong date
      // left the wrong date on the site with no way to take it down. Pushing
      // the edit straight through instead would give anyone who has had one
      // event approved a publish button for untriaged text.
      //
      // Best-effort: the edit itself is committed and must not be rolled back
      // because a listing could not be hidden, so the caller is told instead.
      // The RPC answers true only when it hid a live row. `as never` until the
      // types are regenerated with 20260920000001.
      let listing: ListingTakedown = 'not_live';
      if (eventData.status === 'pending') {
        const { data: hidden, error: unpublishError } = await supabase.rpc(
          'unpublish_submission' as never,
          { p_submission_id: id } as never,
        );
        if (unpublishError) {
          listing = 'failed';
          log.error('unpublish', 'unpublish_submission failed', { error: unpublishError.message });
        } else if ((hidden as unknown) === true) {
          listing = 'hidden';
        }
        // After the unpublish, never beside it: the check can publish within
        // seconds, and a late unpublish would hide the approved listing again.
        if (user) requestSubmissionReview(data as UserSubmittedEvent, user, queryClient);
      }

      return { submission: data as UserSubmittedEvent, listing };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-submitted-events'] });
    },
  });
}

export function useDeleteEvent() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async (id: string) => {
      if (!user) throw new Error('User not authenticated');

      // .select('id') makes PostgREST return what it deleted. Without it a
      // delete that RLS refused and a delete that worked look identical (204,
      // no error), which is how the dashboard toasted "Event deleted
      // successfully" over a row that was still there. Zero rows back is the
      // refusal, and it throws.
      const { data, error } = await supabase
        .from('user_submitted_events')
        .delete()
        .eq('id', id)
        .eq('user_id', user.id)
        .select('id');

      if (error) throw error;
      if (!data || data.length === 0) throw new SubmissionNotDeletedError();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-submitted-events'] });
    },
  });
}

// For admin use - get all submitted events
export function useAllSubmittedEvents() {
  // WEB-SEC-031. Every other submission query here is keyed by user; this one
  // returns EVERY submission, with the submitter's name and email joined in,
  // and was keyed by nothing. On a shared browser the cached admin result
  // outlived the admin's session.
  const { user } = useAuth();

  return useQuery({
    queryKey: ['all-submitted-events', user?.id ?? 'anonymous'],
    queryFn: async (): Promise<UserSubmittedEvent[]> => {
      // NO EMBED, AND THE HINT IT USED NAMED A CONSTRAINT THAT DOES NOT EXIST.
      // `profiles!user_submitted_events_user_id_fkey(...)` asks PostgREST to
      // join through that foreign key by name; user_submitted_events has no
      // foreign keys at all in the generated schema, so the answer was PGRST200
      // and the WHOLE query failed - this admin list has always thrown, and
      // EventReviewSystem has always rendered its error state (WEB-QA-034).
      const { data, error } = await supabase
        .from('user_submitted_events')
        .select(SUBMITTED_EVENT_COLUMNS)
        .order('submitted_at', { ascending: false });

      if (error) throw error;
      const rows = (data || []) as UserSubmittedEvent[];

      // Submitter names in one extra request, keyed on profiles.USER_ID.
      // user_submitted_events.user_id is an auth user id and profiles.id is the
      // profile row's own PK; keying by it returns zero rows silently, which is
      // the WEB-SEC-023 failure this repo has hit four times.
      const userIds = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
      if (userIds.length === 0) return rows;

      // Best-effort by design: a failure costs the submitter names and the
      // submissions still render, so it is logged rather than thrown.
      const { data: profiles, error: profileError } = await supabase
        .from('profiles')
        .select('user_id, first_name, last_name, email')
        .in('user_id', userIds);
      if (profileError) {
        log.warn('allSubmitted', 'Submitter lookup failed', { error: profileError.message });
      }

      const byUserId = new Map((profiles ?? []).map((p) => [p.user_id, p]));
      return rows.map((row) => ({
        ...row,
        profiles: byUserId.get(row.user_id) ?? null,
      }));
    },
  });
}

// For admin use - approve/reject events
// When approved, also publishes the event to the main events table
export function useReviewEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      status,
      admin_notes
    }: {
      id: string;
      status: 'approved' | 'rejected' | 'needs_revision';
      admin_notes?: string;
    }) => {
      // APPROVING PUBLISHES THROUGH publish_submission, the RPC the
      // /admin/event-submissions queue and triage-event-submission already use
      // (WEB-FEAT-083). This hook used to insert the events row itself,
      // and that copy had defects of its own: events.date was the organizer's
      // browser midnight, so a 7 PM show left the /events hub at 2 AM on its
      // own day; the submitted start_time was dropped, so the listing read
      // 12:00 AM; and with no submission_id a re-approval inserted a second
      // listing. The RPC maps every field, writes date as the start instant,
      // is idempotent on submission_id and sets status = 'approved' itself, so
      // a failed publish leaves the submission pending rather than approved
      // with nothing live.
      if (status === 'approved') {
        // `as never` until types.ts is regenerated with the RPC, the pattern
        // EventSubmissionsManager uses for the same call.
        const { error: publishError } = await supabase.rpc('publish_submission' as never, {
          p_submission_id: id,
          p_admin_notes: admin_notes ?? null,
        } as never);
        if (publishError) {
          handleError(publishError, {
            component: 'useReviewEvent',
            action: 'publishApprovedSubmission',
          });
          throw new Error(`Publishing the submission failed: ${publishError.message}`);
        }
      }

      const { data, error } = status === 'approved'
        ? await supabase
            .from('user_submitted_events')
            .select(SUBMITTED_EVENT_COLUMNS)
            .eq('id', id)
            .single()
        : await supabase
            .from('user_submitted_events')
            .update({
              status,
              admin_notes,
              admin_reviewed_at: new Date().toISOString(),
            })
            .eq('id', id)
            .select(SUBMITTED_EVENT_COLUMNS)
            .single();

      if (error) throw error;

      // TELL THE SUBMITTER (WEB-FEAT-085). This used to look the address up
      // with supabase.auth.admin.getUserById from the browser, an admin API the
      // anon client cannot call; the .catch() turned that into "no address" and
      // no approved/rejected/needs-revision mail was ever sent from this
      // screen. notify-event-submission takes the submission id, checks the
      // caller is an admin and reads the recipient, title and notes from the
      // row the code above just wrote, the same call /admin/event-submissions
      // and triage-event-submission make.
      const notified = await notifySubmissionDecision(id, status, admin_notes);

      return { submission: data as UserSubmittedEvent, notified };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['all-submitted-events'] });
      queryClient.invalidateQueries({ queryKey: ['user-submitted-events'] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    },
  });
}
