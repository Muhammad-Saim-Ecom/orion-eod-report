/**
 * API-agnostic core types for the report.
 *
 * Integrations (Forge, Time Doctor, Slack) map their own shapes INTO these.
 * The reporting/aggregation logic only ever touches these types, so a change
 * in any external API surface is isolated to that integration's mapper.
 */

/** A single card (Forge project) as it will appear in the report. */
export interface ReportCard {
  /** Forge project id. */
  id: string;
  title: string;
  /** Link to the project in Forge. */
  url: string;
  /** Account / client name (= Time Doctor project name). */
  account: string;
  /** Status label (may already contain an emoji). */
  status: string;
  /** Sum of the project's task estimates, or null when Forge gives none. */
  estimatedHours: number | null;
  /** Cumulative seconds tracked in Time Doctor. */
  trackedSeconds: number;
  /** Seconds tracked on this card today. */
  trackedTodaySeconds: number;
  /** Who tracked time on this card (cumulative + today), most-tracked first. */
  contributors: CardContributor[];
  /** Estimated hours of the tasks in QI or Done, or null when Forge gives none. */
  pushedToQiHours: number | null;
}

/** One person's tracked time on a card. */
export interface CardContributor {
  name: string;
  /** Seconds over the card's cumulative span. */
  seconds: number;
  /** Seconds tracked today. */
  secondsToday: number;
}

/** Per-account tracked-hour totals (null when the account has no defined cycle). */
export interface AccountTotals {
  /** Seconds tracked this billing cycle (account-specific month). */
  monthSeconds: number;
  /** Seconds tracked this week (Mon–Sun). */
  weekSeconds: number;
  /** Billing-cycle start day-of-month (e.g. 8 → cycle runs 8th–7th). */
  cycleStartDay: number;
}

/** Cards grouped under one account, as rendered in the report. */
export interface AccountGroup {
  account: string;
  /** Month-cycle + weekly totals, or null if no billing cycle is configured. */
  totals: AccountTotals | null;
  /** Seconds tracked today across all of this account's cards in the report. */
  todaySeconds: number;
  cards: ReportCard[];
}

/** The fully assembled report, ready to render to Slack. */
export interface EodReport {
  /** Human header date, e.g. "Thursday, June 18, 2026". */
  dateLabel: string;
  /** Local calendar date, e.g. "2026-06-27". */
  localDate: string;
  groups: AccountGroup[];
  /** Slack user IDs to @-mention in the footer (may be empty). */
  fyiUserIds: string[];
}
