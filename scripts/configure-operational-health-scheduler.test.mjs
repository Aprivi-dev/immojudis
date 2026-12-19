import { describe, it } from "vitest";

import {
  closedPort,
  expectMasked,
  localDatabaseUrl,
  runScript,
  withPasswordRefusingServer,
} from "./database-connection-failure-harness.mjs";

describe("Operational health scheduler connection failures", () => {
  const script = new URL("./configure-operational-health-scheduler.mjs", import.meta.url).pathname;
  const run = (databaseUrl, env = {}) =>
    runScript(script, [], {
      SUPABASE_DB_URL: databaseUrl,
      CRON_SECRET: "fake-cron-secret",
      OPERATIONS_HEALTH_URL: "https://example.invalid",
      ...env,
    });

  it("masks the address of a refused connection and keeps its code", async () => {
    const port = await closedPort();
    expectMasked(await run(localDatabaseUrl(port)), "ECONNREFUSED", `port=${port}`);
  }, 20000);

  it("masks the user that the server quotes when it refuses the password", async () => {
    await withPasswordRefusingServer(async (port) =>
      expectMasked(
        await run(localDatabaseUrl(port), { POSTGRES_SSL: "disable" }),
        "PostgresError: password authentication failed for user",
        "code=28P01",
      ),
    );
  }, 20000);
});
