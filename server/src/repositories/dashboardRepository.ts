import { eq, and, desc, sql } from "drizzle-orm";
import { dashboardScope } from "../services/accessScope.js";
import db, { getReadDb } from "../database/db.js";
import {
  dashboards,
  dashboardHistory,
  dashboardVersions,
} from "../database/schema.js";

export interface DashboardRecordInput {
  id: string;
  name: string;
  widgets: unknown[];
  layout: unknown[];
}

export interface DashboardSaveMeta {
  createdBy: number | null;
  changeDescription: string | null;
  /** Runs in the save's transaction with the state before it, e.g. to write its compliance entry. */
  afterSave?: (
    tx: any,
    saved: typeof dashboards.$inferSelect,
    before: { widgets: unknown; layout: unknown } | null,
  ) => Promise<void>;
}

/** Saves within this time by the same user, without a reason, form one version. */
export const VERSION_BURST = "2 minutes";

const selectAllDashboards = async (database: typeof db) =>
  database
    .select()
    .from(dashboards)
    .where(dashboardScope(dashboards.id))
    .orderBy(dashboards.name);

export const dashboardRepository = {
  async listFromReadDb() {
    return selectAllDashboards(getReadDb());
  },

  async listFromPrimary() {
    return selectAllDashboards(db);
  },

  async findByIdFromReadDb(id: string) {
    const result = await getReadDb()
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.id, id), dashboardScope(dashboards.id)));

    return result[0] ?? null;
  },

  async findById(id: string) {
    const result = await db
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.id, id), dashboardScope(dashboards.id)));
    return result[0] ?? null;
  },

  async create(input: DashboardRecordInput) {
    const [created] = await db.insert(dashboards).values(input).returning();
    return created;
  },

  async saveWithHistory(
    input: DashboardRecordInput,
    meta: DashboardSaveMeta,
    onHistoryError?: (error: unknown) => void,
  ) {
    const [saved] = await db.transaction(async (tx: any) => {
      const [before] = await tx
        .select({ widgets: dashboards.widgets, layout: dashboards.layout })
        .from(dashboards)
        .where(eq(dashboards.id, input.id))
        .for("update");
      const result = await tx
        .insert(dashboards)
        .values(input)
        .onConflictDoUpdate({
          target: dashboards.id,
          set: {
            name: input.name,
            widgets: input.widgets,
            layout: input.layout,
          },
        })
        .returning();

      // The upsert holds the dashboard row lock, so concurrent saves number versions in turn.
      const [latest] = await tx
        .select({
          id: dashboardVersions.id,
          version: dashboardVersions.version,
          named: sql<boolean>`${dashboardVersions.changeDescription} IS NOT NULL`,
          createdBy: dashboardVersions.createdBy,
          recent: sql<boolean>`${dashboardVersions.createdAt} > now() - ${VERSION_BURST}::interval`,
          same: sql<boolean>`${dashboardVersions.name} = ${input.name} AND ${dashboardVersions.widgets} = ${JSON.stringify(input.widgets)}::jsonb AND ${dashboardVersions.layout} = ${JSON.stringify(input.layout)}::jsonb`,
        })
        .from(dashboardVersions)
        .where(eq(dashboardVersions.dashboardId, input.id))
        .orderBy(desc(dashboardVersions.version))
        .limit(1);
      const content = {
        name: input.name,
        widgets: input.widgets,
        layout: input.layout,
      };
      // Autosave runs after every edit: an unchanged save adds no version, and an editing
      // burst stays one version. A version with a reason (signed save, restore) never changes.
      if (latest?.same && meta.changeDescription == null) {
        // Nothing new to keep.
      } else if (
        latest &&
        !latest.named &&
        latest.recent &&
        meta.changeDescription == null &&
        latest.createdBy === meta.createdBy
      ) {
        await tx
          .update(dashboardVersions)
          .set({ ...content, createdAt: new Date() })
          .where(eq(dashboardVersions.id, latest.id));
      } else {
        await tx.insert(dashboardVersions).values({
          dashboardId: input.id,
          version: (latest?.version ?? 0) + 1,
          ...content,
          changeDescription: meta.changeDescription,
          createdBy: meta.createdBy,
        });
      }

      // A savepoint keeps a failed history row from aborting the dashboard save itself;
      // catching the error alone would leave PostgreSQL's transaction aborted and COMMIT a rollback.
      try {
        await tx.transaction(async (savepoint: any) =>
          savepoint.insert(dashboardHistory).values({
            dashboardId: input.id,
            action: "UPDATE",
            userId: null,
          }),
        );
      } catch (error) {
        onHistoryError?.(error);
      }

      // The compliance entry commits with the save, or neither does.
      await meta.afterSave?.(tx, result[0], before ?? null);
      return result;
    });

    return saved;
  },

  async deleteById(id: string) {
    await db.delete(dashboards).where(eq(dashboards.id, id));
  },
};
