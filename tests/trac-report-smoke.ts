import assert from "node:assert/strict";
import { TracProvider } from "../src/providers/trac.js";

const reportCsv = [
  [
    "__group__",
    "ticket",
    "summary",
    "owner",
    "component",
    "_version",
    "priority",
    "severity",
    "type",
    "_status",
    "workflow",
    "_created",
    "modified",
    "_description",
    "_reporter",
  ].join(","),
  reportRow(
    50070,
    "'post_type' query variable not set for taxonomy queries",
    "Query",
    "Description with, comma",
  ),
  reportRow(
    50781,
    "500 error caused by customize_changeset_uuid for non-authenticated users",
    "Customize",
    "Line one\nLine two",
  ),
  reportRow(
    56545,
    "Add a gutenberg plugin enabled run to PHPUnit Tests workflow",
    "Build/Test Tools",
    'Escaped "quote" text',
  ),
  reportRow(60001, "Fourth ticket", "Editor", "Plain description 4"),
  reportRow(60002, "Fifth ticket", "REST API", "Plain description 5"),
  reportRow(60003, "Sixth ticket", "Media", "Plain description 6"),
  reportRow(60004, "Seventh ticket", "Themes", "Plain description 7"),
  reportRow(60005, "Eighth ticket", "Plugins", "Plain description 8"),
  reportRow(60006, "Ninth ticket", "Users", "Plain description 9"),
  reportRow(60007, "Tenth ticket", "Widgets", "Plain description 10"),
].join("\n");

function reportRow(
  ticket: number,
  summary: string,
  component: string,
  description: string,
) {
  return [
    csvField(component),
    String(ticket),
    csvField(summary),
    "",
    csvField(component),
    "",
    "normal",
    "normal",
    "defect",
    "new",
    "",
    "2020-01-01T00:00:00Z",
    "2026-04-29T00:00:00Z",
    csvField(description),
    "reporter",
  ].join(",");
}

function csvField(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function withFetch(
  response:
    | Response
    | ((input: RequestInfo | URL, callNumber: number) => Response),
  callback: (provider: TracProvider, calls: string[]) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (typeof response === "function") {
      return response(input, calls.length).clone();
    }

    return response.clone();
  };

  try {
    await callback(new TracProvider(), calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const provider = new TracProvider();
assert.equal(
  provider.tools().some((tool) => tool.name === "get-report"),
  true,
);

await withFetch(
  new Response(reportCsv, { status: 200 }),
  async (trac, calls) => {
    const firstPage = JSON.parse(
      await trac.execute("get-report", { id: 43, offset: 0, limit: 5 }),
    );

    assert.equal(
      calls[0],
      "https://core.trac.wordpress.org/report/43?format=csv",
    );
    assert.equal(firstPage.trac_instance, "core");
    assert.equal(firstPage.trac_base_url, "https://core.trac.wordpress.org");
    assert.equal(firstPage.report, 43);
    assert.equal(firstPage.total, 10);
    assert.equal(firstPage.count, 5);
    assert.equal(firstPage.offset, 0);
    assert.equal(firstPage.limit, 5);
    assert.equal(firstPage.tickets.length, 5);
    assert.deepEqual(
      firstPage.tickets.map((ticket: { id: number }) => ticket.id),
      [50070, 50781, 56545, 60001, 60002],
    );
    assert.equal(
      firstPage.tickets[0].summary,
      "'post_type' query variable not set for taxonomy queries",
    );
    assert.equal(firstPage.tickets[0].description, "Description with, comma");
    assert.equal(firstPage.tickets[1].description, "Line one\nLine two");
    assert.equal(firstPage.tickets[2].description, 'Escaped "quote" text');
    assert.equal(firstPage.tickets[0].status, "new");
    assert.equal(firstPage.tickets[0].component, "Query");
    assert.equal(firstPage.tickets[0].type, "defect");
    assert.equal(firstPage.tickets[0].priority, "normal");
    assert.equal(firstPage.tickets[0].owner, "");
    assert.equal(firstPage.tickets[0].reporter, "reporter");
    assert.equal(firstPage.tickets[0].created, "2020-01-01T00:00:00Z");
    assert.equal(firstPage.tickets[0].modified, "2026-04-29T00:00:00Z");
    assert.equal(
      firstPage.tickets[0].url,
      "https://core.trac.wordpress.org/ticket/50070",
    );
  },
);

await withFetch(
  new Response(reportCsv, { status: 200 }),
  async (trac, calls) => {
    const firstPage = JSON.parse(
      await trac.execute("get-report", { id: 44, offset: 0, limit: 5 }),
    );
    const secondPage = JSON.parse(
      await trac.execute("get-report", { id: 44, offset: 5, limit: 5 }),
    );

    assert.equal(calls.length, 1);
    assert.equal(
      calls[0],
      "https://core.trac.wordpress.org/report/44?format=csv",
    );
    assert.equal(firstPage.report, 44);
    assert.equal(firstPage.total, 10);
    assert.equal(firstPage.count, 5);
    assert.equal(firstPage.offset, 0);
    assert.equal(firstPage.limit, 5);
    assert.equal(secondPage.report, 44);
    assert.equal(secondPage.total, 10);
    assert.equal(secondPage.count, 5);
    assert.equal(secondPage.offset, 5);
    assert.equal(secondPage.limit, 5);
    assert.deepEqual(
      secondPage.tickets.map((ticket: { id: number }) => ticket.id),
      [60003, 60004, 60005, 60006, 60007],
    );
  },
);

await withFetch(
  new Response(reportCsv, { status: 200 }),
  async (trac, calls) => {
    await trac.execute("get-report", { id: 45, offset: 0, limit: 1 });
    await trac.execute("get-report", { id: 46, offset: 0, limit: 1 });

    assert.deepEqual(calls, [
      "https://core.trac.wordpress.org/report/45?format=csv",
      "https://core.trac.wordpress.org/report/46?format=csv",
    ]);
  },
);

const originalNow = Date.now;
let now = 1_000_000;
Date.now = () => now;

try {
  await withFetch(
    new Response(reportCsv, { status: 200 }),
    async (trac, calls) => {
      await trac.execute("get-report", { id: 47, offset: 0, limit: 1 });
      now += 5 * 60 * 1000 - 1;
      await trac.execute("get-report", { id: 47, offset: 1, limit: 1 });
      now += 1;
      await trac.execute("get-report", { id: 47, offset: 2, limit: 1 });

      assert.deepEqual(calls, [
        "https://core.trac.wordpress.org/report/47?format=csv",
        "https://core.trac.wordpress.org/report/47?format=csv",
      ]);
    },
  );
} finally {
  Date.now = originalNow;
}

await withFetch(
  new Response(reportCsv, { status: 200 }),
  async (trac, calls) => {
    const corePage = JSON.parse(
      await trac.execute("get-report", { id: 48, offset: 0, limit: 1 }),
    );
    const bbpressPage = JSON.parse(
      await trac.execute("get-report", {
        trac: "bbpress",
        id: 48,
        offset: 0,
        limit: 1,
      }),
    );

    assert.deepEqual(calls, [
      "https://core.trac.wordpress.org/report/48?format=csv",
      "https://bbpress.trac.wordpress.org/report/48?format=csv",
    ]);
    assert.equal(corePage.trac_instance, "core");
    assert.equal(bbpressPage.trac_instance, "bbpress");
    assert.equal(
      bbpressPage.tickets[0].url,
      "https://bbpress.trac.wordpress.org/ticket/50070",
    );
  },
);

await withFetch(new Response("nope", { status: 503 }), async (trac) => {
  const result = JSON.parse(
    await trac.execute("get-report", { id: 99, offset: 0, limit: 5 }),
  );

  assert.deepEqual(result, {
    trac_instance: "core",
    trac_label: "WordPress Core Trac",
    trac_base_url: "https://core.trac.wordpress.org",
    error: "Trac report 99 fetch failed: 503",
  });
});

console.log("Trac report smoke passed");
