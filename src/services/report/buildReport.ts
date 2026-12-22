import { getConfig } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import {
  dayWindow,
  daysAgoIso,
  formatReportDate,
  billingCycleWindow,
  currentWeekWindow,
} from "../../utils/time.js";
import { ForgeClient, type ForgeProject } from "../../integrations/forge/client.js";
import { TimeDoctorClient } from "../../integrations/timedoctor/client.js";
import {
  getTrackedToday,
  sumProjectInWindow,
  type ProjectWorklogPoint,
  type TrackedTask,
} from "../timedoctor/trackedToday.js";
import { idsToLookUp, matchCards, type MatchedCard } from "../matching/matchCards.js";
import type {
  EodReport,
  ReportCard,
  AccountGroup,
  AccountTotals,
  CardContributor,
} from "../../domain/types.js";

/**
 * Orchestrates the full data pipeline and produces the assembled report:
 *   Time Doctor (tracked today + cumulative) → Forge (the project each
 *   task is) → match by Time Doctor task id → merge → group by account.
 */
export async function buildReport(): Promise<EodReport> {
  const cfg = getConfig();
  const win = dayWindow(cfg.REPORT_TIMEZONE);
  const dateLabel = formatReportDate(cfg.REPORT_TIMEZONE);

  const td = new TimeDoctorClient({
    token: cfg.TD_TOKEN,
    email: cfg.TD_EMAIL,
    password: cfg.TD_PASSWORD,
    companyId: cfg.TD_COMPANY_ID,
  });
  const forge = new ForgeClient(cfg.FORGE_URL, cfg.FORGE_TOKEN);

  // 1. Time Doctor: tasks tracked today on the target accounts, with cumulative.
  const tracked = await getTrackedToday({
    td,
    accountNames: cfg.REPORT_ACCOUNTS,
    todayFromIso: win.fromIso,
    todayToIso: win.toIso,
    cumulativeFromIso: daysAgoIso(cfg.TRACKED_FALLBACK_DAYS),
  });

  if (tracked.tasks.length === 0) {
    logger.info("No tracked work today on the target accounts (showing all accounts as empty).");
  }

  // 2. Forge: the project each tracked task is.
  const projects = await forge.projectsForTasks(idsToLookUp(tracked.tasks));

  // 3. Match and merge.
  const { matched } = matchCards(tracked.tasks, projects);
  const reportCards = matched.map(toReportCard);

  // 4. Per-account month-cycle + weekly totals (from the worklog already swept).
  const totals = computeAccountTotals(
    tracked.projectNames,
    tracked.projectPoints,
    cfg.REPORT_CYCLE_START_DAYS,
    cfg.REPORT_TIMEZONE,
  );

  // 5. Group by account, preserving the configured account order.
  const groups = groupByAccount(reportCards, cfg.REPORT_ACCOUNTS, totals);
  return { dateLabel, localDate: win.localDate, groups, fyiUserIds: cfg.REPORT_FYI_USER_IDS };
}

/** Forge's status, plus the hold beside it when there is one. */
function statusLabel(p: ForgeProject): string {
  return p.holdLabel ? `${p.statusLabel} · ${p.holdLabel}` : p.statusLabel;
}

/** Minutes → hours with at most 2 decimals; missing stays null (never 0). */
function toHours(minutes: number | null): number | null {
  return minutes === null ? null : Math.round((minutes / 60) * 100) / 100;
}

function toReportCard({ project, tasks }: MatchedCard): ReportCard {
  return {
    id: project.projectId,
    title: project.title,
    url: project.url,
    // The Time Doctor project is the account, so names always match REPORT_ACCOUNTS.
    account: tasks[0]?.projectName ?? project.clientName,
    status: statusLabel(project),
    estimatedHours: toHours(project.estimateMinutes),
    trackedSeconds: tasks.reduce((s, t) => s + t.secondsCumulative, 0),
    trackedTodaySeconds: tasks.reduce((s, t) => s + t.secondsToday, 0),
    contributors: mergeContributors(tasks),
    pushedToQiHours: toHours(project.qiDoneMinutes),
  };
}

/** One line per person across all of a card's tasks, most-tracked first. */
function mergeContributors(tasks: TrackedTask[]): CardContributor[] {
  const byUser = new Map<string, CardContributor>();
  for (const c of tasks.flatMap((t) => t.contributors)) {
    const sum = byUser.get(c.userId) ?? { name: c.userName, seconds: 0, secondsToday: 0 };
    sum.seconds += c.seconds;
    sum.secondsToday += c.secondsToday;
    byUser.set(c.userId, sum);
  }
  return [...byUser.values()].sort((a, b) => b.seconds - a.seconds);
}

/**
 * For each account with a configured billing-cycle start day, sum its Time
 * Doctor project's tracked seconds over (a) the current billing cycle and
 * (b) the current week. Accounts without a cycle get no totals (null).
 */
function computeAccountTotals(
  projectNames: Map<string, string>,
  points: ProjectWorklogPoint[],
  cycleStartDays: Record<string, number>,
  timeZone: string,
): Map<string, AccountTotals> {
  const nameToProjectId = new Map<string, string>();
  for (const [id, name] of projectNames) nameToProjectId.set(name, id);

  const out = new Map<string, AccountTotals>();
  for (const [account, startDay] of Object.entries(cycleStartDays)) {
    const projectId = nameToProjectId.get(account);
    if (!projectId) continue;

    const cycle = billingCycleWindow(timeZone, startDay);
    const monthSeconds = sumProjectInWindow(
      points,
      projectId,
      new Date(cycle.fromIso).getTime(),
      new Date(cycle.toIso).getTime(),
    );

    // Weekly window is clamped to this account's cycle start so it never
    // counts days from before the cycle began (e.g. a mid-week 1st).
    const week = currentWeekWindow(timeZone, new Date(), cycle.fromIso);
    const weekSeconds = sumProjectInWindow(
      points,
      projectId,
      new Date(week.fromIso).getTime(),
      new Date(week.toIso).getTime(),
    );

    out.set(account, { monthSeconds, weekSeconds, cycleStartDay: startDay });
  }
  return out;
}

/** Group cards by account, ordered by the configured account list (then alpha). */
function groupByAccount(
  cards: ReportCard[],
  accountOrder: string[],
  totals: Map<string, AccountTotals>,
): AccountGroup[] {
  const byAccount = new Map<string, ReportCard[]>();
  for (const c of cards) {
    const list = byAccount.get(c.account) ?? [];
    list.push(c);
    byAccount.set(c.account, list);
  }

  // Always emit a group for EVERY configured account, even with no cards today
  // (empty groups render a "no cards worked today" message). Also include any
  // account that had cards but somehow isn't in the configured list.
  const allAccounts = new Set<string>([...accountOrder, ...byAccount.keys()]);

  const order = new Map(accountOrder.map((a, i) => [a, i]));
  const groups: AccountGroup[] = [...allAccounts].map((account) => {
    const accountCards = byAccount.get(account) ?? [];
    return {
      account,
      totals: totals.get(account) ?? null,
      todaySeconds: accountCards.reduce((s, c) => s + c.trackedTodaySeconds, 0),
      // Within an account, show the most-tracked card first.
      cards: accountCards.sort((a, b) => b.trackedSeconds - a.trackedSeconds),
    };
  });

  groups.sort((a, b) => {
    const ai = order.get(a.account) ?? Number.MAX_SAFE_INTEGER;
    const bi = order.get(b.account) ?? Number.MAX_SAFE_INTEGER;
    return ai !== bi ? ai - bi : a.account.localeCompare(b.account);
  });
  return groups;
}
