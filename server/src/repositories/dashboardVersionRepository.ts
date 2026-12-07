import { and, desc, eq } from "drizzle-orm";

import db from "../database/db.js";
import { dashboardVersions } from "../database/schema.js";

export const dashboardVersionRepository = {
  /** Version metadata only: every save is a version, so content is read one version at a time. */
  async listVersions(dashboardId: string) {
    return db
      .select({
        id: dashboardVersions.id,
        dashboardId: dashboardVersions.dashboardId,
        version: dashboardVersions.version,
        name: dashboardVersions.name,
        changeDescription: dashboardVersions.changeDescription,
        createdBy: dashboardVersions.createdBy,
        createdAt: dashboardVersions.createdAt,
      })
      .from(dashboardVersions)
      .where(eq(dashboardVersions.dashboardId, dashboardId))
      .orderBy(desc(dashboardVersions.version));
  },

  async getVersion(dashboardId: string, version: number) {
    const rows = await db
      .select()
      .from(dashboardVersions)
      .where(
        and(
          eq(dashboardVersions.dashboardId, dashboardId),
          eq(dashboardVersions.version, version),
        ),
      )
      .limit(1);

    return rows[0] ?? null;
  },
};
