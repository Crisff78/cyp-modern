import { test } from "node:test";
import assert from "node:assert/strict";
import { PostgresStore } from "../src/store.js";

test("PostgresStore handles repeated idle connection errors without logging connection details", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const store = new PostgresStore("postgresql://127.0.0.1/test");
  try {
    for (const id of [1, 2]) {
      const client = { connectionParameters: { application_name: `test-${id}` } };
      const error = Object.assign(new Error("synthetic disconnect"), { client });
      store["pool"].emit("error", error, client);
    }
    assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
      ["PostgreSQL: se perdió una conexión inactiva."],
      ["PostgreSQL: se perdió una conexión inactiva."],
    ]);
  } finally {
    await store.close();
  }
});
