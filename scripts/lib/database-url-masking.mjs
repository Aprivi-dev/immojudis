// Masking of database connection details in what the scripts print. Workflow logs are public, and GitHub
// masks a secret only where it is printed whole.

const MASKED = "[masqué]";

// The password of a connection URL as it is written there: between the first `:` after `//` and the last
// `@`. Read as text, because the URL parser rejects, or cuts elsewhere, a password that holds an unencoded
// `@`, `/`, `?` or `#`.
function passwordAsWritten(databaseUrl) {
  const authority = databaseUrl.indexOf("//");
  const colon = authority === -1 ? -1 : databaseUrl.indexOf(":", authority + 2);
  const at = databaseUrl.lastIndexOf("@");
  return colon !== -1 && colon < at ? databaseUrl.slice(colon + 1, at) : "";
}

// Every form under which a tool may print the password of the URL: as written, as the URL parser reads
// it, decoded, percent-encoded again, and each of these with its `%xx` escapes in upper and in lower case.
function passwordForms(databaseUrl) {
  const forms = new Set([passwordAsWritten(databaseUrl)]);
  try {
    forms.add(new URL(databaseUrl).password);
  } catch {
    // Not a URL: the password as written is still masked.
  }
  for (const form of [...forms]) {
    try {
      const decoded = decodeURIComponent(form);
      forms.add(decoded);
      forms.add(encodeURIComponent(decoded));
    } catch {
      // Not valid percent-encoding: the form itself is still masked.
    }
  }
  for (const form of [...forms]) {
    forms.add(form.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toLowerCase()));
    forms.add(form.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase()));
  }
  return forms;
}

// The default role of every PostgreSQL database: masking it protects nothing, and makes errors such as
// `owner to postgres` unreadable. A pooler user (`postgres.<reference>`) is masked whole.
const DEFAULT_ROLE = "postgres";

// The user and the host of each URL (an IPv6 host with and without its brackets), as written and decoded,
// and the addresses that an error says it reached.
function identityForms(databaseUrls, addresses) {
  const values = [...addresses];
  for (const databaseUrl of databaseUrls) {
    try {
      const url = new URL(databaseUrl);
      values.push(url.hostname, url.hostname.replace(/^\[(.*)\]$/, "$1"));
      if (decodedForm(url.username) !== DEFAULT_ROLE) values.push(url.username);
    } catch {
      // Not a URL: it is masked whole, with its password as written.
    }
  }
  return values.flatMap((value) => [value, decodedForm(value)]).filter(Boolean);
}

function decodedForm(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Each identity form as a whole word, in any case: `user1` is masked, not the `user1` of `user10`, nor
// the `app` of `app_fdw`. A dot that ends a sentence still ends the word.
function maskIdentity(text, forms) {
  return [...new Set(forms)]
    .sort((left, right) => right.length - left.length)
    .reduce(
      (masked, form) =>
        masked.replace(
          new RegExp(String.raw`(?<![\w.-])${RegExp.escape(form)}(?![\w-]|\.[\w-])`, "gi"),
          MASKED,
        ),
      text,
    );
}

// A secret as it may be printed, whole or wrapped: a line break, and the indentation that follows it, may
// fall between any two of its characters.
function secretPattern(secret) {
  return new RegExp(Array.from(secret, RegExp.escape).join(String.raw`(?:\r?\n[ \t]*)?`), "g");
}

// A secret shorter than SHORTEST_MASKED_SECRET is not replaced on its own: masking every `ab` of a log
// makes it unreadable and tells the secret by what is missing. The URL that holds it is still masked.
const SHORTEST_MASKED_SECRET = 4;
function maskSecrets(text, secrets) {
  return [...new Set(secrets)]
    .filter((secret) => typeof secret === "string" && secret.length >= SHORTEST_MASKED_SECRET)
    .sort((left, right) => right.length - left.length)
    .reduce((masked, secret) => masked.replace(secretPattern(secret), MASKED), text);
}

// Any text the scripts copy, the text of a schema diff included: removes the given URLs, every form of
// their password (passwordForms), even wrapped over several lines, and anything that looks like a
// Postgres connection URL. A URL that is not one of the given ones is masked up to the end of its line.
function maskDatabaseUrls(text, databaseUrls) {
  return maskSecrets(
    text,
    databaseUrls.flatMap((databaseUrl) => [databaseUrl, ...passwordForms(databaseUrl)]),
  ).replace(/\bpostgres(?:ql)?:\/\/\S+/gi, MASKED);
}

// An error message (driver, server, psql, diff tool), never the text of a schema diff: what
// maskDatabaseUrls removes, then the user, the host and the addresses (identityForms), and the address as
// libpq quotes it (`connection to server at "<host>" (<address>)`) and as pgx does (`dial tcp
// <address>:<port>`). The port, the codes and the rest of the message stay for the diagnosis.
function maskConnectionDetails(text, databaseUrls, addresses = []) {
  return maskIdentity(maskDatabaseUrls(text, databaseUrls), identityForms(databaseUrls, addresses))
    .replace(/connection to server at "[^"]*"(?: \([^)]*\))?/g, `connection to server at ${MASKED}`)
    .replace(/\bdial tcp (?:\[[^\]]*\]|[^\s:]+):(\d+)/g, `dial tcp ${MASKED}:$1`);
}

// What is written of each error: what tells the kind of failure and where it happened. Never `detail`,
// which may quote the values of a row (`Failing row contains …`, `Key (…)=(…)`).
const DIAGNOSTIC_FIELDS = Object.freeze([
  "code",
  "errno",
  "syscall",
  "port",
  "severity",
  "routine",
  "position",
  "hint",
  "where",
  "schema_name",
  "table_name",
  "column_name",
  "constraint_name",
  "file",
  "line",
]);

// An error met while working with the database, its causes and, for an AggregateError, each of its
// errors, one per line: class, message and DIAGNOSTIC_FIELDS, masked by maskConnectionDetails. An error
// already written is not written again, so that a cyclic chain ends.
function maskedDatabaseFailure(error, databaseUrls) {
  const addresses = [];
  const lines = [];
  const seen = new Set();
  const pending = [error];
  while (pending.length) {
    const current = pending.shift();
    if (current == null || seen.has(current)) continue;
    seen.add(current);
    if (typeof current.address === "string") addresses.push(current.address);
    const fields = DIAGNOSTIC_FIELDS.filter((name) =>
      ["string", "number"].includes(typeof current[name]),
    ).map((name) => `${name}=${current[name]}`);
    const message =
      current instanceof Error ? `${current.name}: ${current.message}` : String(current);
    lines.push(
      `${lines.length ? "Caused by " : ""}${message}${fields.length ? ` (${fields.join(", ")})` : ""}`,
    );
    if (typeof current === "object") {
      pending.unshift(...(Array.isArray(current.errors) ? current.errors : []), current.cause);
    }
  }
  return maskConnectionDetails(lines.join("\n"), databaseUrls, addresses);
}

export { maskConnectionDetails, maskDatabaseUrls, maskedDatabaseFailure };
