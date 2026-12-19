import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { withEnvironment } from "../database-test-harness.mjs";
import { resolvePostgresSslOptions } from "./database-tls.mjs";

const remoteUrl = "postgres://user:password@db.example:5432/postgres";
const noCertificate = {
  PGSSLROOTCERT: undefined,
  POSTGRES_SSL_CA: undefined,
  SUPABASE_DB_SSL_CA: undefined,
};

// Runs `callback` with a CA file of these contents in PGSSLROOTCERT.
function withCertificateFile(contents, environment, callback) {
  const directory = mkdtempSync(join(tmpdir(), "immojudis-ca-"));
  const path = join(directory, "root.crt");
  writeFileSync(path, contents);
  try {
    return withEnvironment({ ...environment, PGSSLROOTCERT: path }, callback);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("Postgres TLS options", () => {
  it("requires verified TLS by default and only permits disabled TLS locally", () => {
    withEnvironment({ POSTGRES_SSL: undefined, ...noCertificate }, () => {
      expect(resolvePostgresSslOptions(remoteUrl)).toEqual({ rejectUnauthorized: true });
    });

    withEnvironment({ POSTGRES_SSL: "disable" }, () => {
      expect(() => resolvePostgresSslOptions(remoteUrl)).toThrow("explicit local");
      expect(resolvePostgresSslOptions("postgres://user:password@localhost:5432/postgres")).toBe(
        false,
      );
    });

    withEnvironment({ POSTGRES_SSL: "allow" }, () => {
      expect(() => resolvePostgresSslOptions(remoteUrl)).toThrow(
        "POSTGRES_SSL must be unset, require, verify-full, or disable.",
      );
    });
  });

  it("accepts a CA from the dedicated environment variable", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----";
    withEnvironment({ POSTGRES_SSL: undefined, ...noCertificate, POSTGRES_SSL_CA: ca }, () => {
      expect(resolvePostgresSslOptions(remoteUrl)).toEqual({ rejectUnauthorized: true, ca });
    });
  });

  it("accepts the CA that the production workflow passes in SUPABASE_DB_SSL_CA", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nfixture-workflow\n-----END CERTIFICATE-----";
    withEnvironment({ POSTGRES_SSL: undefined, ...noCertificate, SUPABASE_DB_SSL_CA: ca }, () => {
      expect(resolvePostgresSslOptions(remoteUrl)).toEqual({ rejectUnauthorized: true, ca });
    });
  });

  it("reads an optional CA from the PGSSLROOTCERT file", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nfixture-file\n-----END CERTIFICATE-----";
    withCertificateFile(ca, { POSTGRES_SSL: undefined, ...noCertificate }, () => {
      expect(resolvePostgresSslOptions(remoteUrl)).toEqual({ rejectUnauthorized: true, ca });
    });
  });

  it("prefers the PGSSLROOTCERT file, then POSTGRES_SSL_CA, then SUPABASE_DB_SSL_CA", () => {
    const environment = {
      POSTGRES_SSL: undefined,
      POSTGRES_SSL_CA: "env",
      SUPABASE_DB_SSL_CA: "workflow",
    };
    withCertificateFile("file", environment, () => {
      expect(resolvePostgresSslOptions(remoteUrl).ca).toBe("file");
    });
    withEnvironment({ ...environment, PGSSLROOTCERT: undefined }, () => {
      expect(resolvePostgresSslOptions(remoteUrl).ca).toBe("env");
    });
  });
});
