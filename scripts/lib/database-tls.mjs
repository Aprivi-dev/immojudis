import { readFileSync } from "node:fs";

function isExplicitLocalDatabaseUrl(dbUrl) {
  const hostname = new URL(dbUrl).hostname.toLowerCase();
  return ["localhost", "127.0.0.1", "::1"].includes(hostname) || hostname.endsWith(".localhost");
}

function postgresTlsDisabled(dbUrl) {
  const mode = String(process.env.POSTGRES_SSL || "")
    .trim()
    .toLowerCase();
  if (mode === "disable") {
    if (!isExplicitLocalDatabaseUrl(dbUrl)) {
      throw new Error(
        "POSTGRES_SSL=disable is allowed only for an explicit local database connection.",
      );
    }
    return true;
  }
  if (mode && !["require", "verify-full"].includes(mode)) {
    throw new Error("POSTGRES_SSL must be unset, require, verify-full, or disable.");
  }
  return false;
}

// TLS options of a Postgres.js client. Explicit verification keeps both the CA chain and the database
// hostname checked. Neither the path nor the certificate contents are logged.
function resolvePostgresSslOptions(dbUrl) {
  if (postgresTlsDisabled(dbUrl)) return false;

  const rootCertificatePath = String(process.env.PGSSLROOTCERT || "").trim();
  const configuredCertificate = String(
    process.env.POSTGRES_SSL_CA || process.env.SUPABASE_DB_SSL_CA || "",
  ).trim();
  const ca = rootCertificatePath
    ? readFileSync(rootCertificatePath, "utf8")
    : configuredCertificate || undefined;

  return { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
}

export { postgresTlsDisabled, resolvePostgresSslOptions };
