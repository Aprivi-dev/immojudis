import { describe, expect, it } from "vitest";

import { maskedDatabaseFailure } from "./database-url-masking.mjs";

// Fictitious connection details.
const url = "postgresql://user1:pw-secret-value@db.leak-host.example:5432/postgres";
const networkError = (message, fields) => Object.assign(new Error(message), fields);

describe("maskedDatabaseFailure", () => {
  it("writes each cause on its own line, with the address it carries masked", () => {
    const refused = networkError("connect ECONNREFUSED 198.51.100.4:5432", {
      errno: -111,
      code: "ECONNREFUSED",
      syscall: "connect",
      address: "198.51.100.4",
      port: 5432,
    });
    const exhausted = new Error("Database connection retry budget exhausted after 30s.", {
      cause: refused,
    });

    expect(maskedDatabaseFailure(exhausted, [url])).toBe(
      [
        "Error: Database connection retry budget exhausted after 30s.",
        "Caused by Error: connect ECONNREFUSED [masqué]:5432 (code=ECONNREFUSED, errno=-111, syscall=connect, port=5432)",
      ].join("\n"),
    );
  });

  it("writes each error of an AggregateError, and ends a cyclic chain", () => {
    const first = networkError("connect ECONNREFUSED 198.51.100.4:5432", {
      address: "198.51.100.4",
    });
    const second = networkError("connect ECONNREFUSED 2001:db8::7:5432", {
      address: "2001:db8::7",
    });
    const aggregate = Object.assign(new AggregateError([first, second], ""), {
      code: "ECONNREFUSED",
    });
    const looping = new Error("outer");
    looping.cause = new Error("inner", { cause: looping });

    expect(maskedDatabaseFailure(aggregate, [url]).split("\n")).toEqual([
      "AggregateError:  (code=ECONNREFUSED)",
      "Caused by Error: connect ECONNREFUSED [masqué]:5432",
      "Caused by Error: connect ECONNREFUSED [masqué]:5432",
    ]);
    expect(maskedDatabaseFailure(looping, [url]).split("\n")).toEqual([
      "Error: outer",
      "Caused by Error: inner",
    ]);
  });

  it("masks a password cut over two lines and the address quoted by pgx", () => {
    const error = new Error(
      "auth: password=pw-secret\n    -value refused\ndial tcp 192.0.2.7:5432: connect: connection refused",
    );

    expect(maskedDatabaseFailure(error, [url])).toBe(
      "Error: auth: password=[masqué] refused\ndial tcp [masqué]:5432: connect: connection refused",
    );
  });

  it("masks the user and the host as whole words, in any case, and leaves the default role readable", () => {
    expect(
      maskedDatabaseFailure(new Error("role user1, not user10; host DB.LEAK-HOST.EXAMPLE."), [url]),
    ).toBe("Error: role [masqué], not user10; host [masqué].");
    expect(
      maskedDatabaseFailure(
        new Error('must be owner of table t: owner to postgres, database "postgres", postgres_fdw'),
        ["postgresql://postgres:pw-secret-value@db.leak-host.example:5432/postgres"],
      ),
    ).toBe('Error: must be owner of table t: owner to postgres, database "postgres", postgres_fdw');
    expect(
      maskedDatabaseFailure(new Error("user postgres.abcdefgh refused"), [
        "postgresql://postgres.abcdefgh:pw-secret-value@aws-0-eu-west-3.pooler.supabase.com:6543/postgres",
      ]),
    ).toBe("Error: user [masqué] refused");
  });

  it("masks an IPv6 host without its brackets, and a short host as a whole word", () => {
    expect(
      maskedDatabaseFailure(new Error("no route to 2001:db8::5 nor [2001:db8::5]"), [
        "postgresql://user1:pw-secret-value@[2001:db8::5]:5432/postgres",
      ]),
    ).toBe("Error: no route to [masqué] nor [masqué]");
    expect(
      maskedDatabaseFailure(new Error("host=db refused, dbx unknown"), [
        "postgresql://user1:pw-secret-value@db:5432/postgres",
      ]),
    ).toBe("Error: host=[masqué] refused, dbx unknown");
  });

  it("never writes the detail of a server error, which may quote the values of a row", () => {
    const error = Object.assign(new Error('new row violates check constraint "t_check"'), {
      name: "PostgresError",
      severity: "ERROR",
      code: "23514",
      detail: "Failing row contains (1, private-value).",
      schema_name: "public",
      table_name: "t",
      constraint_name: "t_check",
      routine: "ExecConstraints",
    });

    const report = maskedDatabaseFailure(error, [url]);

    expect(report).not.toContain("private-value");
    expect(report).toBe(
      'PostgresError: new row violates check constraint "t_check" (code=23514, severity=ERROR, routine=ExecConstraints, schema_name=public, table_name=t, constraint_name=t_check)',
    );
  });
});
