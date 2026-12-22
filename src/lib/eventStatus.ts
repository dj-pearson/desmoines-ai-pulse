/**
 * Cancelled and postponed events on the site (WEB-BE-082). The rule itself is
 * the scrapers', in supabase/functions/_shared/eventStatus.ts.
 */
import { eventStatusOf, type EventStatus } from '../../supabase/functions/_shared/eventStatus';

export { eventStatusOf, splitTitleStatus, schemaEventStatus } from '../../supabase/functions/_shared/eventStatus';
export type { EventStatus };

type StatusFields = Parameters<typeof eventStatusOf>[0];

/** "Cancelled", "Postponed", or null for an event that is on. */
export function eventStatusLabel(status: EventStatus): 'Cancelled' | 'Postponed' | null {
  if (status === 'cancelled') return 'Cancelled';
  return status === 'postponed' ? 'Postponed' : null;
}

/** The sentence the detail page and the crawler shell lead with. */
export function eventStatusNotice(status: EventStatus): string | null {
  if (status === 'cancelled') return 'This event has been cancelled, according to its listing.';
  if (status === 'postponed') {
    return 'This event has been postponed, according to its listing. The date below is the original one.';
  }
  return null;
}

/** schema.org eventStatus for an Event node. */
export function eventStatusSchemaUrl(event: StatusFields): string {
  const name = { scheduled: 'EventScheduled', cancelled: 'EventCancelled', postponed: 'EventPostponed' };
  return `https://schema.org/${name[eventStatusOf(event)]}`;
}
