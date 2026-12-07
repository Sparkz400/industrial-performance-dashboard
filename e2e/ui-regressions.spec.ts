import {
  selectOperation,
  selectSettings,
} from "../scripts/browser-navigation.mjs";
import { test, expect, type Page, type Request } from "@playwright/test";

// Browser checks for audit fixes. The API is faked, so no machine or database is contacted.
test.use({ serviceWorkers: "block" });

type Reply = { status?: number; json: unknown } | undefined;
type Handler = (path: string, request: Request) => Reply;

const user = { id: 1, username: "UI regression fixture", role: "admin" };
const emptyDashboard = {
  id: "ui-fixture",
  name: "UI fixture",
  widgets: [],
  layout: [],
};

async function fakeApi(page: Page, handle: Handler = () => undefined) {
  await page.route("**/socket.io/**", (route) => route.abort());
  await page.routeWebSocket(/\/socket\.io\//, (socket) => socket.close());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "") + url.search;
    const reply = handle(path, request);
    if (reply)
      return route.fulfill({ status: reply.status ?? 200, json: reply.json });
    let json: unknown = [];
    if (path === "/csrf-token") json = { csrfToken: "ui-fixture" };
    else if (path === "/auth/me" || path === "/auth/login") json = { user };
    else if (path === "/dashboards") json = [emptyDashboard];
    else if (path.startsWith("/dashboards/")) json = emptyDashboard;
    else if (path === "/machines")
      json = [
        {
          id: 1,
          name: "Fixture machine",
          status: "disconnected",
          isActive: false,
        },
      ];
    else if (path === "/production/assets")
      json = [{ id: 1, name: "Fixture machine" }];
    await route.fulfill({ json });
  });
}

const pathOf = (request: Request) =>
  new URL(request.url()).pathname.replace("/api/v1", "");

test("a failed dashboard load reports the failure and creates no dashboard", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && pathOf(request).startsWith("/dashboards"))
      writes.push(`${request.method()} ${pathOf(request)}`);
  });
  await fakeApi(page, (path) =>
    path === "/dashboards"
      ? { status: 500, json: { error: "fixture outage" } }
      : undefined,
  );
  await page.goto("/dashboards");
  // React's development mode runs the load twice, so two snackbars may appear.
  await expect(
    page.getByText("Dashboards could not be loaded from the server.").first(),
  ).toBeVisible();
  await page.waitForTimeout(1500); // the old code saved a default dashboard right after the load
  expect(writes).toEqual([]);
});

test("an expiring client certificate shows a warning", async ({ page }) => {
  const validTo = new Date(Date.now() + 10 * 86_400_000).toISOString();
  await fakeApi(page, (path) => {
    if (path === "/certificates/client")
      return {
        json: {
          certificate:
            "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----",
          certificatePath: "own/certs/client.pem",
          privateKeyPath: "own/private/key.pem",
          validTo,
        },
      };
    if (path === "/certificates/security-options")
      return {
        json: {
          securityModes: [],
          securityPolicies: [],
          current: { securityMode: "None", securityPolicy: "None" },
        },
      };
  });
  await page.goto("/settings");
  await selectSettings(page, "Certificates");
  await expect(
    page.getByText(/This certificate expires soon or has expired/),
  ).toBeVisible();
  await expect(page.getByText(/^Expires /)).toBeVisible();
});

test("improvement actions show unknown meter coverage as unknown", async ({
  page,
}) => {
  const side = (meterCoverage: number | null) => ({
    shifts: 2,
    scheduledHours: 16,
    productMix: {},
    meterCoverage,
  });
  await page.addInitScript(() =>
    localStorage.setItem("filters:1:operations:machine", '"1"'),
  );
  await fakeApi(page, (path) => {
    if (path === "/comparisons/machines/1/actions")
      return {
        json: [
          {
            id: 1,
            title: "New gripper",
            description: "Fixture action",
            implementedAt: "2026-11-01T00:00:00.000Z",
            beforeRevisionIds: [1],
            afterRevisionIds: [2],
            evaluation: {
              comparable: true,
              reasons: [],
              context: { before: side(null), after: side(0.5) },
              metrics: [],
            },
          },
        ],
      };
  });
  await page.goto("/operations");
  await selectOperation(page, "Improvement actions");
  await expect(
    page.getByText(/^Before: .*meter coverage unknown$/),
  ).toBeVisible();
  await expect(page.getByText(/^After: .*meter coverage 50%$/)).toBeVisible();
});

test("the batch monitor keeps its elapsed time and measurements current", async ({
  page,
}) => {
  const start = new Date("2026-12-07T10:00:00.000Z");
  await page.clock.install({ time: start });
  let dataRequests = 0;
  await fakeApi(page, (path) => {
    if (path === "/dashboards")
      return {
        json: [
          {
            id: "batch-fixture",
            name: "Batch fixture",
            widgets: [
              { id: "batch", type: "batchMonitor", config: { machineId: 1 } },
            ],
            layout: [{ i: "batch", x: 0, y: 0, w: 6, h: 8 }],
          },
        ],
      };
    if (path.startsWith("/batches/active"))
      return {
        json: {
          id: 5,
          batchNumber: "B-0005",
          status: "running",
          recipeName: "Fixture recipe",
          recipeVersion: 1,
          machineId: 1,
          startedAt: new Date(start.getTime() - 60_000).toISOString(),
        },
      };
    if (path === "/batches/5/data") {
      dataRequests++;
      return { json: [] };
    }
  });
  await page.goto("/dashboards");
  await expect(page.getByText("Elapsed: 0h 1m")).toBeVisible();
  const before = dataRequests;
  await page.clock.runFor(10_000);
  await expect(page.getByText(/Elapsed: 0h 1m 1\ds/)).toBeVisible();
  expect(dataRequests).toBeGreaterThan(before);
});

test("deleting an asset layout removes it from the asset overview", async ({
  page,
}) => {
  let instances = [
    {
      id: 3,
      name: "Fixture layout",
      templateId: 1,
      templateName: "Fixture template",
      machineId: 1,
      nodeBindings: [],
      svgContent: "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
      connection: "unknown",
      values: {},
    },
  ];
  await page.addInitScript(() =>
    localStorage.setItem("filters:1:operations:machine", '"1"'),
  );
  await fakeApi(page, (path, request) => {
    if (path.startsWith("/digital-twins/instances/3")) {
      if (request.method() === "DELETE") {
        instances = [];
        return { status: 204, json: {} };
      }
      return instances.length
        ? { json: { instance: instances[0], values: {} } }
        : { status: 404, json: { error: "Not found" } };
    }
    if (path.startsWith("/digital-twins/instances")) return { json: instances };
  });
  await page.goto("/operations");
  await selectOperation(page, "Asset overview");
  await expect(
    page.getByRole("combobox", { name: "Asset layout" }),
  ).toContainText("Fixture layout");
  // Stay in the app: a reload would empty the cache this test is about.
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByText("Assets", { exact: true })
    .click();
  await page.getByRole("link", { name: "Digital Twins" }).click();
  await page.getByRole("tab", { name: "Instances" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("link", { name: "Daily operations" }).click();
  await expect(
    page.getByText(/No SVG layout is configured for this machine/),
  ).toBeVisible();
});

test("changing the loss category drops a reason code from the other category", async ({
  page,
}) => {
  const shiftStart = new Date(Date.now() - 2 * 3600_000).toISOString();
  const stopStart = new Date(Date.now() - 3600_000).toISOString();
  const stopEnd = new Date(Date.now() - 1800_000).toISOString();
  const shiftEnd = new Date(Date.now() - 600_000).toISOString();
  const report = {
    revision: "shift-v1",
    id: 1,
    name: "Fixture shift",
    machineId: 1,
    timezone: "UTC",
    start: shiftStart,
    end: shiftEnd,
    generatedAt: shiftEnd,
    profile: {
      version: 1,
      name: "Fixture profile",
      endpointModel: "fixture",
      signals: {},
      states: { running: [1], idle: [2], fault: [3], planned: [4] },
      idealCycleMs: 1000,
      maxGapSeconds: 60,
      counterPolicy: "reset-to-zero",
    },
    job: { reference: "WO-1", product: "Part", target: null },
    intervals: [
      { start: shiftStart, end: stopStart, state: "running" },
      { start: stopStart, end: stopEnd, state: "fault" },
      { start: stopEnd, end: shiftEnd, state: "running" },
    ],
    reasons: [],
    seconds: { running: 4200, idle: 0, fault: 1800, planned: 0, unknown: 0 },
    scheduledSeconds: 6000,
    plannedSeconds: 0,
    observedSeconds: 6000,
    quantities: { total: null, good: null, reject: null },
    oee: {
      availability: null,
      performance: null,
      quality: null,
      overall: null,
    },
    losses: [],
    issues: [],
    evidence: null,
    verified: false,
  };
  let posted: Record<string, unknown> | undefined;
  await fakeApi(page, (path, request) => {
    if (path === "/production/shifts")
      return {
        json: [
          { id: 1, name: "Fixture shift", start: shiftStart, end: shiftEnd },
        ],
      };
    if (path === "/production/shifts/1/report") return { json: report };
    if (path === "/production/shifts/1/hourly") return { json: { hours: [] } };
    if (path === "/production/shifts/1/inspections")
      return {
        json: {
          source: "fixture",
          products: [],
          plans: [],
          inspections: [],
          summary: { checks: [], missing: [] },
          truncated: false,
        },
      };
    if (path === "/production/reason-codes")
      return {
        json: [
          { id: 7, category: "unplanned", label: "Jam", active: true },
          { id: 8, category: "planned", label: "Cleaning", active: true },
        ],
      };
    if (
      path === "/production/shifts/1/reasons" &&
      request.method() === "POST"
    ) {
      posted = request.postDataJSON();
      return { json: {} };
    }
  });
  await page.goto("/production");
  await page.getByRole("combobox", { name: "Select shift" }).click();
  await page.getByRole("option", { name: /Fixture shift/ }).click();
  await page.getByRole("button", { name: "Classify stop" }).click();
  await page
    .getByRole("combobox", { name: "Reason / correction explanation" })
    .fill("Jam");
  // The reason catalog further down has its own category select.
  await page.getByRole("combobox", { name: "Loss category" }).first().click();
  await page.getByRole("option", { name: "Planned", exact: true }).click();
  await page.getByRole("button", { name: "Save operator reason" }).click();
  await expect.poll(() => posted).toBeDefined();
  expect(posted).toMatchObject({
    category: "planned",
    reason: "Jam",
    codeId: null,
  });
});

test("a widget whose history fails keeps refreshing instead of showing the error card", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-07T10:00:00.000Z") });
  let historyRequests = 0;
  await fakeApi(page, (path) => {
    if (path === "/dashboards")
      return {
        json: [
          {
            id: "oee-fixture",
            name: "OEE fixture",
            widgets: [
              { id: "oee", type: "oeeTrend", config: { machineId: 1 } },
            ],
            layout: [{ i: "oee", x: 0, y: 0, w: 6, h: 8 }],
          },
        ],
      };
    if (path.startsWith("/oee/1/history")) {
      historyRequests++;
      return { status: 503, json: { error: "fixture outage" } };
    }
  });
  await page.goto("/dashboards");
  await page.clock.runFor(10_000); // past the query retries
  await expect(page.getByText("OEE history is unavailable.")).toBeVisible();
  await expect(page.getByText("Widget Error")).toHaveCount(0);
  const before = historyRequests;
  await page.clock.runFor(70_000);
  await expect.poll(() => historyRequests).toBeGreaterThan(before);
});
