import assert from "node:assert/strict";
import { TracProvider } from "../src/providers/trac.js";

type FetchCall = {
  url: string;
  headers: Record<string, string>;
};

const csv = [
  "ticket,summary,status,component,type,priority,severity,version,owner,reporter,time,changetime,description",
  "1,First ticket,new,General,defect,normal,minor,6.9,,reporter,2026-01-01,2026-01-02,Ticket details",
].join("\n");

const sparseSearchCsv = ["ticket", "1"].join("\n");

const componentCsv = ["component", "General"].join("\n");

const rss = `<?xml version="1.0"?>
<rss><channel><item><title>Updated ticket</title><link>https://core.trac.wordpress.org/ticket/1</link><pubDate>Wed, 29 Apr 2026 00:00:00 +0000</pubDate><category>Tickets</category><description><![CDATA[Comment body]]></description><dc:creator>reporter</dc:creator></item></channel></rss>`;

async function collectCalls(env: Record<string, string | undefined>) {
  const originalFetch = globalThis.fetch;
  const previousCookie = process.env.WPORG_TRAC_COOKIE;
  const previousUserAgent = process.env.WPORG_TRAC_USER_AGENT;
  const previousHeaders = process.env.WPORG_TRAC_HEADERS_B64_JSON;
  const calls: FetchCall[] = [];

  setEnv("WPORG_TRAC_COOKIE", env.WPORG_TRAC_COOKIE);
  setEnv("WPORG_TRAC_USER_AGENT", env.WPORG_TRAC_USER_AGENT);
  setEnv("WPORG_TRAC_HEADERS_B64_JSON", env.WPORG_TRAC_HEADERS_B64_JSON);

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });

    if (url.includes("format=rss")) {
      return new Response(rss, { status: 200 });
    }

    if (url.includes("group=component")) {
      return new Response(componentCsv, { status: 200 });
    }

    return new Response(csv, { status: 200 });
  };

  try {
    const provider = new TracProvider();
    await provider.execute("search-tickets", { query: "auth" });
    await provider.execute("get-ticket", { id: 1 });
    await provider.execute("get-timeline", { days: 1 });
    await provider.execute("list-components", {});
  } finally {
    globalThis.fetch = originalFetch;
    setEnv("WPORG_TRAC_COOKIE", previousCookie);
    setEnv("WPORG_TRAC_USER_AGENT", previousUserAgent);
    setEnv("WPORG_TRAC_HEADERS_B64_JSON", previousHeaders);
  }

  return calls;
}

async function searchTickets() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(csv, { status: 200 });

  try {
    return JSON.parse(
      await new TracProvider().execute("search-tickets", { query: "auth" }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function searchTicketsOnTrac(params: Record<string, unknown>) {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(csv, { status: 200 });
  };

  try {
    const result = JSON.parse(
      await new TracProvider().execute("search-tickets", params),
    );
    return { result, calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function searchTicketsWithSparseQuery() {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);

    if (url.includes("/ticket/1?format=csv")) {
      return new Response(csv, { status: 200 });
    }

    return new Response(sparseSearchCsv, { status: 200 });
  };

  try {
    const result = JSON.parse(
      await new TracProvider().execute("search-tickets", { query: "auth" }),
    );
    return { result, calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function validateAuth(status: number) {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(status === 200 ? csv : "Forbidden", { status });
  };

  try {
    const result = JSON.parse(
      await new TracProvider().execute("validate-auth", {}),
    );
    return { result, calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function setEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
    return;
  }

  process.env[name] = value;
}

function encodedHeaders(headers: Record<string, unknown>) {
  return Buffer.from(JSON.stringify(headers), "utf8").toString("base64");
}

const unauthenticatedCalls = await collectCalls({
  WPORG_TRAC_COOKIE: undefined,
  WPORG_TRAC_USER_AGENT: undefined,
});

assert.equal(unauthenticatedCalls.length, 5);
assert.equal(
  unauthenticatedCalls.every(
    (call) => call.headers["user-agent"] === "mcp-context-wporg",
  ),
  true,
);
assert.equal(
  unauthenticatedCalls.every((call) => !("cookie" in call.headers)),
  true,
);

const authenticatedCalls = await collectCalls({
  WPORG_TRAC_COOKIE: "wordpress_logged_in=abc; wporg_logged_in=def",
  WPORG_TRAC_USER_AGENT: "wporg-context-smoke/1.0",
  WPORG_TRAC_HEADERS_B64_JSON: encodedHeaders({
    accept: "text/html",
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    cookie: "ignored=1",
    "user-agent": "ignored-agent",
    host: "ignored.example",
    "1-bad-but-http-valid": "kept",
  }),
});

assert.equal(authenticatedCalls.length, 5);
assert.equal(
  authenticatedCalls.every(
    (call) => call.headers["user-agent"] === "wporg-context-smoke/1.0",
  ),
  true,
);
assert.equal(
  authenticatedCalls.every(
    (call) =>
      call.headers.cookie === "wordpress_logged_in=abc; wporg_logged_in=def",
  ),
  true,
);
assert.equal(
  authenticatedCalls.every((call) => call.headers.accept === "text/html"),
  true,
);
assert.equal(
  authenticatedCalls.every(
    (call) => call.headers["accept-language"] === "en-US,en;q=0.9",
  ),
  true,
);
assert.equal(
  authenticatedCalls.every(
    (call) => call.headers["sec-fetch-mode"] === "navigate",
  ),
  true,
);
assert.equal(
  authenticatedCalls.every((call) => call.headers.host === undefined),
  true,
);

assert.equal(
  authenticatedCalls.some(
    (call) => call.url.includes("/query?") && call.url.includes("format=csv"),
  ),
  true,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("col=id")),
  false,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("col=summary")),
  true,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("/ticket/1?format=csv")),
  true,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("/ticket/1?format=rss")),
  true,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("/timeline?")),
  true,
);
assert.equal(
  authenticatedCalls.some((call) => call.url.includes("group=component")),
  false,
);
assert.equal(
  authenticatedCalls.some(
    (call) => call.url === "https://core.trac.wordpress.org/query",
  ),
  true,
);

const searchResult = await searchTickets();
assert.equal(searchResult.trac_instance, "core");
assert.equal(searchResult.trac_base_url, "https://core.trac.wordpress.org");
assert.equal(searchResult.count, 1);
assert.equal(searchResult.tickets[0].id, 1);
assert.equal(searchResult.tickets[0].summary, "First ticket");
assert.equal(searchResult.tickets[0].status, "new");
assert.equal(searchResult.tickets[0].component, "General");
assert.equal(searchResult.tickets[0].severity, "minor");
assert.equal(searchResult.tickets[0].version, "6.9");
assert.equal(searchResult.tickets[0].reporter, "reporter");
assert.equal(searchResult.tickets[0].created, "2026-01-01");
assert.equal(searchResult.tickets[0].modified, "2026-01-02");
assert.equal(searchResult.tickets[0].description, "Ticket details");
assert.equal(
  searchResult.tickets[0].url,
  "https://core.trac.wordpress.org/ticket/1",
);

const sparseResult = await searchTicketsWithSparseQuery();
assert.equal(sparseResult.result.count, 1);
assert.equal(sparseResult.result.tickets[0].summary, "First ticket");
assert.equal(
  sparseResult.calls.some((url) => url.includes("/ticket/1?format=csv")),
  true,
);

const bbpressSearch = await searchTicketsOnTrac({
  trac: "bbpress",
  query: "blocks",
});
assert.equal(bbpressSearch.result.trac_instance, "bbpress");
assert.equal(
  bbpressSearch.result.trac_base_url,
  "https://bbpress.trac.wordpress.org",
);
assert.equal(
  bbpressSearch.calls[0].startsWith(
    "https://bbpress.trac.wordpress.org/query?",
  ),
  true,
);

const buddypressSearch = await searchTicketsOnTrac({
  trac_instance: "buddypress",
  query: "blocks",
});
assert.equal(buddypressSearch.result.trac_instance, "buddypress");
assert.equal(
  buddypressSearch.calls[0].startsWith(
    "https://buddypress.trac.wordpress.org/query?",
  ),
  true,
);

const invalidTrac = await searchTicketsOnTrac({
  trac: "meta",
  query: "blocks",
});
assert.deepEqual(invalidTrac.result, {
  error: "Unsupported Trac instance: meta",
  supported_trac_instances: ["core", "bbpress", "buddypress"],
});
assert.equal(invalidTrac.calls.length, 0);

const validAuth = await validateAuth(200);
assert.equal(validAuth.result.trac_instance, "core");
assert.equal(validAuth.result.authenticated, true);
assert.equal(validAuth.result.status, 200);
assert.equal(
  validAuth.calls[0],
  "https://core.trac.wordpress.org/report/43?format=csv",
);

const rejectedAuth = await validateAuth(403);
assert.equal(rejectedAuth.result.authenticated, false);
assert.equal(rejectedAuth.result.status, 403);
assert.equal(rejectedAuth.result.error, "Trac auth validation failed: 403");

console.log("Trac auth smoke passed");
