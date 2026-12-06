/**
 * Form model for the team editor at /admin/teams (WEB-BE-055).
 *
 * public.teams backs /sports and /sports/:slug and was filled only by its seed
 * migration (20260228000003). RLS allows admin insert and update and no
 * delete, so the editor creates and edits.
 *
 * The slug is fixed once a team exists: it is the public URL, and TEAM_ALIASES
 * in useTeams is keyed by it.
 *
 * venue_id (a link to public.venues) is not on the form and is never written,
 * so an edit keeps whatever the row has. No reader uses it today; the pages
 * show venue_name.
 */
import { absoluteHttpUrl } from "@/lib/seasonalGuideForm";
import { SLUG_RE, slugifyVenueName } from "@/lib/venuePageForm";

/**
 * The sports the /sports team cards draw an icon for. sport is free text in
 * the table, so a value outside this list still saves; its card shows the
 * fallback trophy.
 */
export const TEAM_SPORT_ICONS: Readonly<Record<string, string>> = {
  Baseball: "⚾",
  Hockey: "🏒",
  Basketball: "🏀",
  "Arena Football": "🏈",
  Soccer: "⚽",
  "Multi-Sport": "🏅",
};

export const TEAM_SPORTS = Object.keys(TEAM_SPORT_ICONS);

export interface AdminTeam {
  id: string;
  name: string;
  slug: string;
  sport: string;
  league: string;
  venue_name: string | null;
  logo_url: string | null;
  website: string | null;
  schedule_url: string | null;
  description: string | null;
}

export interface TeamFormState {
  id?: string;
  name: string;
  slug: string;
  sport: string;
  league: string;
  venue_name: string;
  logo_url: string;
  website: string;
  schedule_url: string;
  description: string;
}

export type TeamRow = {
  name: string;
  slug: string;
  sport: string;
  league: string;
  venue_name: string | null;
  logo_url: string | null;
  website: string | null;
  schedule_url: string | null;
  description: string | null;
};

export type TeamFormErrors = Partial<Record<keyof TeamFormState, string>>;

export const slugifyTeamName = slugifyVenueName;

export function emptyTeamForm(): TeamFormState {
  return {
    name: "",
    slug: "",
    sport: "",
    league: "",
    venue_name: "",
    logo_url: "",
    website: "",
    schedule_url: "",
    description: "",
  };
}

export function formFromTeam(team: AdminTeam): TeamFormState {
  return {
    id: team.id,
    name: team.name,
    slug: team.slug,
    sport: team.sport ?? "",
    league: team.league ?? "",
    venue_name: team.venue_name ?? "",
    logo_url: team.logo_url ?? "",
    website: team.website ?? "",
    schedule_url: team.schedule_url ?? "",
    description: team.description ?? "",
  };
}

/** The sport choices for a form: the known ones, plus the row's own if it is outside them. */
export function sportOptions(current: string): string[] {
  return current && !TEAM_SPORTS.includes(current) ? [...TEAM_SPORTS, current] : TEAM_SPORTS;
}

const orNull = (s: string): string | null => (s.trim() ? s.trim() : null);

/** row is null exactly when errors has an entry. */
export interface BuiltTeamRow {
  row: TeamRow | null;
  errors: TeamFormErrors;
}

export function buildTeamRow(form: TeamFormState): BuiltTeamRow {
  const errors: TeamFormErrors = {};
  const name = form.name.trim();
  const slug = form.slug.trim();
  const sport = form.sport.trim();
  const league = form.league.trim();
  if (!name) errors.name = "Name is required.";
  if (!slug) errors.slug = "Slug is required.";
  else if (!SLUG_RE.test(slug)) {
    errors.slug = "Use lowercase letters, numbers and single hyphens, e.g. iowa-cubs.";
  }
  if (!sport) errors.sport = "Sport is required.";
  if (!league) errors.league = "League is required, e.g. Triple-A (MiLB).";

  for (const key of ["logo_url", "website", "schedule_url"] as const) {
    const value = form[key].trim();
    if (value && !absoluteHttpUrl(value)) errors[key] = "Use a full https:// URL, or leave it empty.";
  }

  if (Object.keys(errors).length > 0) return { row: null, errors };

  return {
    errors,
    row: {
      name,
      slug,
      sport,
      league,
      venue_name: orNull(form.venue_name),
      logo_url: orNull(form.logo_url),
      website: orNull(form.website),
      schedule_url: orNull(form.schedule_url),
      description: orNull(form.description),
    },
  };
}
