// Reads of the production database wait out a short outage (restart, saturated pooler) before they fail:
// SUPABASE_MIGRATION_CONNECT_RETRIES attempts (1 by default: no retry), SUPABASE_MIGRATION_RETRY_DELAY
// seconds apart, within SUPABASE_MIGRATION_RETRY_BUDGET_SECONDS. Any other error is thrown at once.
//
// `operation` must only read. It is run again after a connection cut while it was waiting for its answer
// (CONNECTION_CLOSED, 57P01, ECONNRESET): the server may have done the work already.

function getDatabaseConnectRetries() {
  return Math.min(
    60,
    Math.max(1, Number.parseInt(process.env.SUPABASE_MIGRATION_CONNECT_RETRIES || "1", 10) || 1),
  );
}

function getDatabaseRetryDelaySeconds() {
  return Math.min(
    60,
    Math.max(5, Number.parseInt(process.env.SUPABASE_MIGRATION_RETRY_DELAY || "15", 10) || 15),
  );
}

function getDatabaseRetryBudgetSeconds() {
  return Math.min(
    2_400,
    Math.max(
      30,
      Number.parseInt(process.env.SUPABASE_MIGRATION_RETRY_BUDGET_SECONDS || "2_400", 10) || 2_400,
    ),
  );
}

async function retryTransientConnection(operation) {
  const retries = getDatabaseConnectRetries();
  const retryDelaySeconds = getDatabaseRetryDelaySeconds();
  const deadline = Date.now() + getDatabaseRetryBudgetSeconds() * 1000;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= retries || !isTransientConnectionError(error)) throw error;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= retryDelaySeconds * 1000) {
        throw new Error(
          `Database connection retry budget exhausted after ${getDatabaseRetryBudgetSeconds()}s.`,
          { cause: error },
        );
      }
      console.warn(
        `[supabase-database] Database unavailable; retrying connection in ${retryDelaySeconds}s (${attempt}/${retries}).`,
      );
      await new Promise((resolve) => setTimeout(resolve, retryDelaySeconds * 1000));
    }
  }
}

const TRANSIENT_CODES = new Set([
  // PostgreSQL: too many connections, stopped by an administrator, starting up.
  "53300",
  "57P01",
  "57P03",
  // Network and name resolution.
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  // postgres.js.
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
]);

function isTransientConnectionError(error) {
  const code = String(error?.code || "").toUpperCase();
  const message = String(error?.message || "").toLowerCase();
  return (
    code.startsWith("08") ||
    TRANSIENT_CODES.has(code) ||
    message.includes("authentication query failed") ||
    message.includes("echeckouttimeout") ||
    message.includes("unable to check out connection from the pool") ||
    message.includes("connection to database not available") ||
    message.includes("connection terminated due to connection timeout") ||
    message.includes("circuit breaker open")
  );
}

export { retryTransientConnection };
