import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { TracProvider } from "../src/providers/trac.js";

const fixture = await readFile(
  fileURLToPath(
    new URL("./fixtures/trac-query-components.html", import.meta.url),
  ),
  "utf8",
);
const originalFetch = globalThis.fetch;

try {
  let calls = 0;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls++;
    assert.equal(String(input), "https://core.trac.wordpress.org/query");
    return new Response(fixture, { status: 200 });
  };

  const provider = new TracProvider();
  const liveResult = JSON.parse(await provider.execute("list-components", {}));
  assert.deepEqual(liveResult.components, [
    "Abilities API",
    "Administration",
    "Editor",
    "Options, Meta APIs & Transients",
    "REST API",
  ]);
  await provider.execute("list-components", {});
  assert.equal(calls, 1);
} finally {
  globalThis.fetch = originalFetch;
}

try {
  globalThis.fetch = async () => {
    throw new Error("Network unavailable");
  };

  const fallbackResult = JSON.parse(
    await new TracProvider().execute("list-components", { trac: "bbpress" }),
  );
  assert.equal(fallbackResult.components.includes("Abilities API"), true);
  assert.equal(fallbackResult.components.includes("Editor"), true);
  assert.equal(fallbackResult.components.includes("REST API"), true);
} finally {
  globalThis.fetch = originalFetch;
}

console.log("Trac components smoke passed");
