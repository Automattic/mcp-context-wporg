import assert from "node:assert/strict";
import { TracProvider } from "../src/providers/trac.js";

const queryCsv = [
  "ticket,summary,status,resolution,component,type,priority,owner,reporter,time,changetime",
  "1,First ticket,closed,worksforme,General,defect,normal,,reporter,2026-01-01,2026-01-02",
  "2,Second ticket,closed,worksforme,Editor,defect,normal,,reporter,2026-01-03,2026-01-04",
  "3,Third ticket,closed,worksforme,Media,defect,normal,,reporter,2026-01-05,2026-01-06",
].join("\n");

const missingTimestampQueryCsv = [
  "ticket,summary,status,resolution,component,type,priority,owner,reporter,time,changetime",
  "4,Timestamp-light ticket,new,,Query,defect,normal,,reporter,,",
].join("\n");

const ticketDetailCsv = [
  "ticket,summary,status,resolution,component,type,priority,owner,reporter,time,changetime,description",
  "4,Timestamp-light ticket,new,,Query,defect,normal,,reporter,,,Hydrated details",
].join("\n");

const timestampFallbackRss = `<?xml version="1.0"?>
<rss><channel>
<item><title>comment:1</title><link>https://core.trac.wordpress.org/ticket/4#comment:1</link><pubDate>Sun, 01 Feb 2026 00:00:00 +0000</pubDate><description><![CDATA[First history entry.]]></description><dc:creator>reporter</dc:creator></item>
<item><title>comment:2</title><link>https://core.trac.wordpress.org/ticket/4#comment:2</link><pubDate>Tue, 03 Feb 2026 00:00:00 +0000</pubDate><description><![CDATA[Latest history entry.]]></description><dc:creator>maintainer</dc:creator></item>
</channel></rss>`;

const matchingRss = `<?xml version="1.0"?>
<rss><channel>
<item><title>comment:1</title><link>https://core.trac.wordpress.org/ticket/1#comment:1</link><pubDate>Wed, 29 Apr 2026 00:00:00 +0000</pubDate><description><![CDATA[Thanks for the report. I could not reproduce this against trunk; please reopen with steps.]]></description><dc:creator>maintainer</dc:creator></item>
</channel></rss>`;

const nonMatchingRss = `<?xml version="1.0"?>
<rss><channel>
<item><title>comment:1</title><link>https://core.trac.wordpress.org/ticket/2#comment:1</link><pubDate>Wed, 29 Apr 2026 00:05:00 +0000</pubDate><description><![CDATA[Closing after discussion in the bug scrub.]]></description><dc:creator>maintainer</dc:creator></item>
</channel></rss>`;

const lateMatchingRss = `<?xml version="1.0"?>
<rss><channel>
<item><title>comment:1</title><link>https://core.trac.wordpress.org/ticket/3#comment:1</link><pubDate>Wed, 29 Apr 2026 00:10:00 +0000</pubDate><description><![CDATA[The bounded scan found this needle beyond the requested result limit.]]></description><dc:creator>maintainer</dc:creator></item>
</channel></rss>`;

async function withFetch(
  callback: (provider: TracProvider, calls: string[]) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);

    if (url.includes("/ticket/1?format=rss")) {
      return new Response(matchingRss, { status: 200 });
    }

    if (url.includes("/ticket/2?format=rss")) {
      return new Response(nonMatchingRss, { status: 200 });
    }

    if (url.includes("/ticket/3?format=rss")) {
      return new Response(lateMatchingRss, { status: 200 });
    }

    if (url.includes("/ticket/4?format=csv")) {
      return new Response(ticketDetailCsv, { status: 200 });
    }

    if (url.includes("/ticket/4?format=rss")) {
      return new Response(timestampFallbackRss, { status: 200 });
    }

    if (url.includes("summary=~missing-date")) {
      return new Response(missingTimestampQueryCsv, { status: 200 });
    }

    return new Response(queryCsv, { status: 200 });
  };

  try {
    await callback(new TracProvider(), calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const provider = new TracProvider();
const searchTool = provider
  .tools()
  .find((tool) => tool.name === "search-tickets");
assert.ok(searchTool);
assert.equal(searchTool.inputSchema.properties.resolution.type, "string");
assert.equal(searchTool.inputSchema.properties.type.type, "string");
assert.equal(searchTool.inputSchema.properties.priority.type, "string");
assert.equal(searchTool.inputSchema.properties.milestone.type, "string");
assert.equal(searchTool.inputSchema.properties.owner.type, "string");
assert.equal(searchTool.inputSchema.properties.reporter.type, "string");
assert.equal(searchTool.inputSchema.properties.keywords.type, "string");
assert.equal(searchTool.inputSchema.properties.version.type, "string");
assert.equal(searchTool.inputSchema.properties.modified_since.type, "string");
assert.equal(searchTool.inputSchema.properties.scan_limit.type, "number");
assert.equal(searchTool.inputSchema.properties.page_size.type, "number");
assert.equal(
  searchTool.inputSchema.properties.include_comments.type,
  "boolean",
);
assert.equal(searchTool.inputSchema.properties.history_query.type, "string");
assert.equal(
  searchTool.inputSchema.properties.query.description.includes("summaries"),
  true,
);
assert.equal(
  searchTool.inputSchema.properties.history_query.description.includes(
    "scan_limit",
  ),
  true,
);

await withFetch(async (trac, calls) => {
  const result = JSON.parse(
    await trac.execute("search-tickets", {
      query: "menu",
      status: "closed",
      resolution: "worksforme",
      type: "defect",
      priority: "normal",
      milestone: "6.9",
      owner: "maintainer",
      reporter: "reporter",
      keywords: "needs-testing",
      version: "6.8",
      modified_since: "2026-01-01",
      limit: 2,
    }),
  );

  assert.equal(result.count, 2);
  assert.equal(result.tickets[0].resolution, "worksforme");
  assert.equal(result.tickets[0].summary, "First ticket");
  assert.equal(result.tickets[1].summary, "Second ticket");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes("summary=~menu"), true);
  assert.equal(calls[0].includes("status=closed"), true);
  assert.equal(calls[0].includes("resolution=worksforme"), true);
  assert.equal(calls[0].includes("type=defect"), true);
  assert.equal(calls[0].includes("priority=normal"), true);
  assert.equal(calls[0].includes("milestone=6.9"), true);
  assert.equal(calls[0].includes("owner=maintainer"), true);
  assert.equal(calls[0].includes("reporter=reporter"), true);
  assert.equal(calls[0].includes("keywords=needs-testing"), true);
  assert.equal(calls[0].includes("version=6.8"), true);
  assert.equal(calls[0].includes("modified=2026-01-01.."), true);
  assert.equal(calls[0].includes("changetime=%3E%3D2026-01-01"), false);
});

await withFetch(async (trac, calls) => {
  const result = JSON.parse(
    await trac.execute("search-tickets", {
      query: "missing-date",
      status: "!closed",
      limit: 1,
    }),
  );

  assert.equal(result.count, 1);
  assert.equal(result.tickets[0].id, 4);
  assert.equal(result.tickets[0].created, "Sun, 01 Feb 2026 00:00:00 +0000");
  assert.equal(result.tickets[0].modified, "Tue, 03 Feb 2026 00:00:00 +0000");
  assert.equal(result.tickets[0].description, "Hydrated details");
  assert.equal("comments" in result.tickets[0], false);
  assert.equal(
    calls.some((url) => url.includes("/ticket/4?format=csv")),
    true,
  );
  assert.equal(
    calls.some((url) => url.includes("/ticket/4?format=rss")),
    true,
  );
});

await withFetch(async (trac, calls) => {
  const result = JSON.parse(
    await trac.execute("search-tickets", {
      status: "closed",
      resolution: "worksforme",
      history_query: "could not reproduce",
      limit: 2,
    }),
  );

  assert.equal(result.count, 1);
  assert.equal(result.search_mode, "summary_query_with_bounded_history_scan");
  assert.deepEqual(result.history_search, {
    query: "could not reproduce",
    scanned: 3,
    scan_limit: 50,
    matched: 1,
    returned: 1,
    bounded: true,
    exhausted: true,
  });
  assert.equal(result.tickets[0].id, 1);
  assert.equal(result.tickets[0].matched_history.query, "could not reproduce");
  assert.equal(
    result.tickets[0].matched_history.excerpt.includes("could not reproduce"),
    true,
  );
  assert.equal(result.tickets[0].matched_history.author, "maintainer");
  assert.equal(
    result.tickets[0].matched_history.date,
    "Wed, 29 Apr 2026 00:00:00 +0000",
  );
  assert.equal(result.tickets[0].comments.length, 1);
  assert.equal(
    calls.some((url) => url.includes("/ticket/1?format=rss")),
    true,
  );
  assert.equal(
    calls.some((url) => url.includes("/ticket/2?format=rss")),
    true,
  );
  assert.equal(
    calls.some((url) => url.includes("/ticket/3?format=rss")),
    true,
  );
});

await withFetch(async (trac, calls) => {
  const result = JSON.parse(
    await trac.execute("search-tickets", {
      status: "closed",
      history_query: "needle beyond",
      limit: 1,
      scan_limit: 3,
    }),
  );

  assert.equal(result.count, 1);
  assert.equal(result.tickets[0].id, 3);
  assert.equal(result.history_search.scanned, 3);
  assert.equal(result.history_search.scan_limit, 3);
  assert.equal(result.history_search.exhausted, true);
  assert.equal(calls[0].includes("max=3"), true);
  assert.equal(
    calls.some((url) => url.includes("/ticket/3?format=rss")),
    true,
  );
});

await withFetch(async (trac) => {
  const result = JSON.parse(
    await trac.execute("search-tickets", {
      status: "closed",
      include_comments: true,
      limit: 1,
    }),
  );

  assert.equal(result.count, 1);
  assert.equal(result.search_mode, "summary_query");
  assert.equal(result.tickets[0].comments.length, 1);
  assert.equal("matched_history" in result.tickets[0], false);
});

console.log("Trac history search smoke passed");
