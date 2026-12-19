// Shared by the tests of the scripts that work with the database: environment of one call, and runs of
// the real script against a local address that refuses the connection or the password.
import { spawn } from "node:child_process";
import { createServer } from "node:net";

import { expect } from "vitest";

// Runs `callback` with these environment variables (undefined: unset), then restores them.
function withEnvironment(values, callback) {
  const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return callback();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// Fictitious connection details: none of them may appear in what a script prints.
const LEAK_USER = "leak-user";
const LEAK_PASSWORD = "leak-password";
const LEAK_HOST = "db.leak-host.example";
const LEAK_ADDRESS = "192.0.2.7";
const LOCAL_ADDRESS = "127.0.0.1";

const localDatabaseUrl = (port) =>
  `postgresql://${LEAK_USER}:${LEAK_PASSWORD}@${LOCAL_ADDRESS}:${port}/postgres`;

async function listening(server) {
  await new Promise((resolve) => server.listen(0, LOCAL_ADDRESS, resolve));
  return server.address().port;
}

// A local port where nothing listens any more.
async function closedPort() {
  const server = createServer();
  const port = await listening(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// A server that answers the startup message as PostgreSQL does for a wrong password (SQLSTATE 28P01, the
// user quoted in the message). The client must not ask for TLS (POSTGRES_SSL=disable).
async function withPasswordRefusingServer(callback) {
  const server = createServer((socket) => {
    socket.once("data", (startup) => {
      const user = startup.subarray(8).toString("utf8").split("\0")[1];
      const fields = ["SFATAL", "C28P01", `Mpassword authentication failed for user "${user}"`];
      const body = Buffer.from(`${fields.join("\0")}\0\0`);
      const header = Buffer.alloc(5);
      header.write("E");
      header.writeInt32BE(body.length + 4, 1);
      socket.end(Buffer.concat([header, body]));
    });
  });
  const port = await listening(server);
  try {
    return await callback(port);
  } finally {
    server.close();
  }
}

// Runs a script without blocking this process, so that a server of the test can answer it. A script
// still running after SCRIPT_TIMEOUT_MS is killed (status null), so that none is left behind.
const SCRIPT_TIMEOUT_MS = 15_000;
function runScript(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: {
        ...process.env,
        POSTGRES_URL_NON_POOLING: "",
        POSTGRES_URL: "",
        POSTGRES_SSL: "",
        PGCONNECT_TIMEOUT: "15",
        ...env,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), SCRIPT_TIMEOUT_MS);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, output });
    });
  });
}

function expectMasked({ status, output }, ...kept) {
  for (const part of [LEAK_USER, LEAK_PASSWORD, LEAK_HOST, LEAK_ADDRESS, LOCAL_ADDRESS])
    expect(output).not.toContain(part);
  expect(status).toBe(1);
  for (const text of kept) expect(output).toContain(text);
}

export {
  LEAK_ADDRESS,
  LEAK_HOST,
  LEAK_PASSWORD,
  LEAK_USER,
  closedPort,
  expectMasked,
  localDatabaseUrl,
  runScript,
  withEnvironment,
  withPasswordRefusingServer,
};
