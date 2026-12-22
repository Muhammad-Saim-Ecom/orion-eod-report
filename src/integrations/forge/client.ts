import { requestJson } from "../../utils/http.js";
import { logger } from "../../utils/logger.js";

/** Forge accepts at most this many Time Doctor task ids per call. */
const MAX_IDS_PER_CALL = 100;

/** Forge rejects the whole call if any id has other characters. */
const VALID_TASK_ID = /^[A-Za-z0-9_-]+$/;

/** A Forge project tied to a Time Doctor task (one row of GET /api/eod-reports/projects). */
export interface ForgeProject {
  /** The Time Doctor task id that was asked about. */
  taskId: string;
  projectId: string;
  /** Short id, e.g. "MLB-12". */
  code: string;
  title: string;
  /** Broad status: backlog | not_started | in_progress | in_review | shipping | done | closed. */
  statusGroup: string;
  url: string;
  clientName: string;

  /** Exact status label, e.g. "🔍Quality Inspection". */
  statusLabel: string;
  /** Hold beside the status, e.g. "🛑Need Support". Notion had these as statuses. */
  holdLabel: string | null;
  /** The "Estimate" on the Forge project page: the sum of its task estimates. */
  estimateMinutes: number | null;
  /** Sum of the estimates of tasks in Quality Inspection or Done. */
  qiDoneMinutes: number | null;
}

/**
 * Read-only client for Forge, EcomExperts' project management system.
 * Its token is shared by all teams' EOD report apps and opens only this route.
 */
export class ForgeClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  /** Forge projects tied to these Time Doctor tasks. Tasks with no project are left out. */
  async projectsForTasks(taskIds: string[]): Promise<ForgeProject[]> {
    const ids = [...new Set(taskIds)].filter((id) => VALID_TASK_ID.test(id));
    const out: ForgeProject[] = [];
    for (let i = 0; i < ids.length; i += MAX_IDS_PER_CALL) {
      out.push(...(await this.fetchRows(ids.slice(i, i + MAX_IDS_PER_CALL))));
    }
    logger.debug(`Forge: ${out.length} projects for ${ids.length} Time Doctor tasks`);
    return out;
  }

  /** Confirm the URL and token work. An unknown id is a valid question with no rows. */
  async check(): Promise<void> {
    await this.fetchRows(["connftest"]);
  }

  private async fetchRows(ids: string[]): Promise<ForgeProject[]> {
    const url = new URL("/api/eod-reports/projects", this.baseUrl);
    url.searchParams.set("ids", ids.join(","));
    const res = await requestJson<{ rows?: ForgeProject[] }>(url.toString(), {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
      retries: 3,
    });
    // Fail loudly: treating an odd answer as "no projects" would post an empty report.
    if (!Array.isArray(res.rows)) throw new Error("Forge: unexpected response (no rows).");
    return res.rows;
  }
}
