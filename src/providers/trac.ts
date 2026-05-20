import type { Provider, SourceCapabilityMetadata, ToolDef } from "../types.js";

const TRAC_BASE = "https://core.trac.wordpress.org";
const REPORT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_HISTORY_SCAN_LIMIT = 50;
const MAX_HISTORY_SCAN_LIMIT = 200;
const TRAC_AUTH_VALIDATION_REPORT = 43;
const REMOTE_FETCH_ENDPOINT_ENV = "WPORG_TRAC_FETCH_ENDPOINT";
const REMOTE_FETCH_TOKEN_ENV = "WPORG_TRAC_FETCH_TOKEN";
const BLOCKED_EXTRA_HEADER_NAMES = new Set([
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "user-agent",
]);

type ReportCacheEntry = {
  expiresAt: number;
  rows: Record<string, string>[];
};

type TracComment = { author: string; date: string; text: string };

const reportCache = new Map<number, ReportCacheEntry>();

export class TracProvider implements Provider {
  name = "trac";
  label = "WordPress Core Trac";

  tools(): ToolDef[] {
    return [
      {
        name: "describe-capabilities",
        description:
          "Describe this provider's generic search, list, fetch, and field capabilities.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "search-tickets",
        description:
          "Search WordPress Core Trac tickets by keyword, component, status, or resolution.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                "Search keywords matched against Trac ticket summaries. This is not a full body/comment search; use history_query for ticket history evidence.",
            },
            component: {
              type: "string",
              description:
                'Trac component (e.g., "REST API", "Editor", "Media").',
            },
            status: {
              type: "string",
              description:
                'Ticket status filter (e.g., "new", "assigned", "reopened", "closed").',
              default: "!closed",
            },
            resolution: {
              type: "string",
              description:
                'Ticket resolution filter (e.g., "fixed", "worksforme", "wontfix").',
            },
            type: {
              type: "string",
              description:
                'Ticket type filter (e.g., "defect", "enhancement").',
            },
            priority: {
              type: "string",
              description: 'Ticket priority filter (e.g., "normal", "high").',
            },
            milestone: {
              type: "string",
              description: "Ticket milestone filter.",
            },
            owner: {
              type: "string",
              description: "Ticket owner filter.",
            },
            reporter: {
              type: "string",
              description: "Ticket reporter filter.",
            },
            keywords: {
              type: "string",
              description: "Ticket keywords filter.",
            },
            version: {
              type: "string",
              description: "Affected WordPress version filter.",
            },
            modified_since: {
              type: "string",
              description:
                "Only include tickets whose last modified timestamp is on or after this date. Uses Trac's modified=<date>.. range syntax.",
            },
            include_comments: {
              type: "boolean",
              description:
                "Hydrate each returned ticket with RSS comments/history.",
              default: false,
            },
            history_query: {
              type: "string",
              description:
                "Search hydrated ticket comments/history for arbitrary text. Scans up to scan_limit tickets from the summary query, then returns matching evidence.",
            },
            scan_limit: {
              type: "number",
              description:
                "Maximum query-result tickets to hydrate while evaluating history_query (default 50, max 200). Independent of returned result limit.",
              default: DEFAULT_HISTORY_SCAN_LIMIT,
            },
            page_size: {
              type: "number",
              description:
                "Compatibility alias for scan_limit when using history_query. The scan is still bounded and single-query based.",
            },
            limit: {
              type: "number",
              description: "Max results (default 20).",
              default: 20,
            },
          },
        },
      },
      {
        name: "get-ticket",
        description:
          "Get detailed information about a specific Trac ticket including description and comments.",
        inputSchema: {
          type: "object",
          properties: {
            id: {
              type: "number",
              description: "Ticket number.",
            },
          },
          required: ["id"],
        },
      },
      {
        name: "get-timeline",
        description: "Get recent WordPress Core development activity.",
        inputSchema: {
          type: "object",
          properties: {
            days: {
              type: "number",
              description: "Number of days to look back (default 7).",
              default: 7,
            },
            limit: {
              type: "number",
              description: "Max results (default 20).",
              default: 20,
            },
          },
        },
      },
      {
        name: "get-report",
        description:
          "Get a paginated page of rows from a WordPress Core Trac report.",
        inputSchema: {
          type: "object",
          properties: {
            id: {
              type: "number",
              description: "Trac report ID.",
            },
            limit: {
              type: "number",
              description: "Max rows to return (default 20, max 100).",
              default: 20,
            },
            offset: {
              type: "number",
              description: "Zero-based row offset for pagination.",
              default: 0,
            },
          },
          required: ["id"],
        },
      },
      {
        name: "validate-auth",
        description:
          "Validate that the configured Trac request headers are accepted by protected Trac CSV endpoints.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "list-components",
        description:
          "List all Trac components (useful for discovery — shows which areas of WordPress Core exist).",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
    ];
  }

  capabilities(): SourceCapabilityMetadata {
    return {
      provider: this.name,
      capabilities: {
        search: {
          tool: "search-tickets",
          query_param: "query",
          limit_param: "limit",
        },
        list: {
          tool: "get-report",
          pagination: "offset_limit",
          limit_param: "limit",
          offset_param: "offset",
          item_path: "tickets",
          total_path: "total",
        },
        fetch: {
          tool: "get-ticket",
          id_param: "id",
        },
      },
      fields: {
        id: "id",
        title: "summary",
        body: "description",
        status: "status",
        component: "component",
        owner: "owner",
        created: "created",
        modified: "modified",
      },
    };
  }

  async execute(
    tool: string,
    params: Record<string, unknown>,
  ): Promise<string> {
    switch (tool) {
      case "describe-capabilities":
        return JSON.stringify(this.capabilities());
      case "search-tickets":
        return this.searchTickets(params);
      case "get-ticket":
        return this.getTicket(params);
      case "get-timeline":
        return this.getTimeline(params);
      case "get-report":
        return this.getReport(params);
      case "validate-auth":
        return this.validateAuth();
      case "list-components":
        return this.listComponents();
      default:
        return JSON.stringify({ error: `Unknown tool: ${tool}` });
    }
  }

  private headers(): HeadersInit {
    const headers: Record<string, string> = {
      "User-Agent": process.env.WPORG_TRAC_USER_AGENT || "mcp-context-wporg",
    };

    Object.assign(headers, parseExtraHeaders());

    const cookie = process.env.WPORG_TRAC_COOKIE?.trim();
    if (cookie) {
      headers.Cookie = cookie;
    }

    return headers;
  }

  private async validateAuth(): Promise<string> {
    const url = `${TRAC_BASE}/report/${TRAC_AUTH_VALIDATION_REPORT}?format=csv`;
    const response = await this.fetchTrac(url);

    return JSON.stringify({
      authenticated: response.ok,
      status: response.status,
      endpoint: url,
      has_cookie: Boolean(process.env.WPORG_TRAC_COOKIE?.trim()),
      has_extra_headers: Object.keys(parseExtraHeaders()).length > 0,
      fetch_mode: getRemoteFetchEndpoint() ? "remote" : "direct",
      ...(response.ok
        ? {}
        : {
            error: `Trac auth validation failed: ${response.status}`,
          }),
    });
  }

  private async searchTickets(
    params: Record<string, unknown>,
  ): Promise<string> {
    const query = (params.query as string) || "";
    const component = (params.component as string) || "";
    const status = (params.status as string) || "!closed";
    const resolution = (params.resolution as string) || "";
    const includeComments = Boolean(
      params.include_comments || params.history_query,
    );
    const historyQuery = (params.history_query as string) || "";
    const limit = Math.min((params.limit as number) || 20, 50);
    const scanLimit = historyQuery
      ? clampNumber(
          params.scan_limit ?? params.page_size,
          DEFAULT_HISTORY_SCAN_LIMIT,
          1,
          MAX_HISTORY_SCAN_LIMIT,
        )
      : limit;
    const queryLimit = historyQuery ? Math.max(limit, scanLimit) : limit;

    const queryParts: string[] = [];
    if (status) queryParts.push(`status=${status}`);
    if (resolution)
      queryParts.push(`resolution=${encodeURIComponent(resolution)}`);
    addQueryFilter(queryParts, "component", component);
    addQueryFilter(queryParts, "type", params.type);
    addQueryFilter(queryParts, "priority", params.priority);
    addQueryFilter(queryParts, "milestone", params.milestone);
    addQueryFilter(queryParts, "owner", params.owner);
    addQueryFilter(queryParts, "reporter", params.reporter);
    addQueryFilter(queryParts, "keywords", params.keywords);
    addQueryFilter(queryParts, "version", params.version);
    if (params.modified_since) {
      queryParts.push(
        `modified=${encodeURIComponent(`${String(params.modified_since)}..`)}`,
      );
    }
    if (query) queryParts.push(`summary=~${encodeURIComponent(query)}`);
    queryParts.push(`max=${queryLimit}`);
    queryParts.push("format=csv");
    queryParts.push(
      "col=summary&col=status&col=resolution&col=component&col=type&col=priority&col=owner&col=reporter&col=time&col=changetime",
    );

    const url = `${TRAC_BASE}/query?${queryParts.join("&")}`;
    const response = await this.fetchTrac(url);

    if (!response.ok) {
      return JSON.stringify({
        error: `Trac query failed: ${response.status}`,
      });
    }

    const csv = await response.text();
    const tickets = parseCsv(csv);
    const hydratedTickets = [];
    let scanned = 0;

    for (const ticket of tickets.slice(0, queryLimit)) {
      scanned++;
      const normalized = normalizeTracQueryTicket(ticket);
      let detailed =
        !normalized.id || !shouldHydrateQueryTicket(normalized)
          ? normalized
          : normalizeTracQueryTicket(
              (await this.fetchTicketRow(normalized.id)) || ticket,
            );

      let comments: TracComment[] | null = null;
      if (detailed.id && (!detailed.created || !detailed.modified)) {
        comments = await this.fetchTicketComments(detailed.id);
        detailed = addCommentTimestamps(detailed, comments);
      }

      if (!includeComments || !detailed.id) {
        hydratedTickets.push(detailed);
        continue;
      }

      comments = comments || (await this.fetchTicketComments(detailed.id));
      const historyMatch = historyQuery
        ? findMatchingHistoryComment(comments, historyQuery)
        : null;

      const hydratedTicket = {
        ...detailed,
        comments,
        ...(historyMatch
          ? {
              matched_history: {
                query: historyQuery,
                excerpt: excerptAroundQuery(
                  historyMatch.comment.text,
                  historyQuery,
                ),
                author: historyMatch.comment.author,
                date: historyMatch.comment.date,
              },
            }
          : {}),
      };
      hydratedTickets.push(hydratedTicket);

      if (
        historyQuery &&
        hydratedTickets.filter((item) => "matched_history" in item).length >=
          limit
      ) {
        break;
      }
    }

    const normalizedTickets = historyQuery
      ? hydratedTickets.filter((ticket) => "matched_history" in ticket)
      : hydratedTickets;
    const returnedTickets = historyQuery
      ? normalizedTickets.slice(0, limit)
      : normalizedTickets;

    return JSON.stringify({
      count: returnedTickets.length,
      tickets: returnedTickets,
      search_mode: historyQuery
        ? "summary_query_with_bounded_history_scan"
        : "summary_query",
      ...(historyQuery
        ? {
            history_search: {
              query: historyQuery,
              scanned,
              scan_limit: queryLimit,
              matched: normalizedTickets.length,
              returned: returnedTickets.length,
              bounded: true,
              exhausted: scanned >= Math.min(tickets.length, queryLimit),
            },
          }
        : {}),
    });
  }

  private async getTicket(params: Record<string, unknown>): Promise<string> {
    const id = params.id as number;
    if (!id) return JSON.stringify({ error: "Ticket ID is required." });

    const ticket = await this.fetchTicketRow(id);

    if (!ticket) {
      return JSON.stringify({ error: `Ticket ${id} not found.` });
    }

    // Also fetch the RSS feed for comments/changes.
    const comments = await this.fetchTicketComments(id);

    return JSON.stringify({
      ...normalizeTracQueryTicket(ticket),
      id,
      url: `${TRAC_BASE}/ticket/${id}`,
      comments,
    });
  }

  private async fetchTicketRow(
    id: string | number,
  ): Promise<Record<string, string> | null> {
    const url = `${TRAC_BASE}/ticket/${id}?format=csv`;
    const response = await this.fetchTrac(url);

    if (!response.ok) {
      return null;
    }

    const csv = await response.text();
    const rows = parseCsv(csv);
    return rows[0] || null;
  }

  private async fetchTicketComments(
    id: string | number,
  ): Promise<TracComment[]> {
    try {
      const rssUrl = `${TRAC_BASE}/ticket/${id}?format=rss`;
      const rssResponse = await this.fetchTrac(rssUrl);
      if (rssResponse.ok) {
        const rssText = await rssResponse.text();
        return parseRssComments(rssText);
      }
    } catch {
      // Comments are best-effort.
    }

    return [];
  }

  private async getTimeline(params: Record<string, unknown>): Promise<string> {
    const days = Math.min((params.days as number) || 7, 30);
    const limit = Math.min((params.limit as number) || 20, 50);

    const from = new Date();
    from.setDate(from.getDate() - days);
    const fromStr = from.toISOString().split("T")[0];

    const url = `${TRAC_BASE}/timeline?from=${fromStr}&daysback=${days}&ticket=on&changeset=on&wiki=on&max=${limit}&format=rss`;
    const response = await this.fetchTrac(url);

    if (!response.ok) {
      return JSON.stringify({
        error: `Timeline fetch failed: ${response.status}`,
      });
    }

    const rssText = await response.text();
    const items = parseRssItems(rssText);

    return JSON.stringify({
      days,
      count: items.length,
      items,
    });
  }

  private async getReport(params: Record<string, unknown>): Promise<string> {
    const id = clampNumber(params.id, 0, 1, Number.MAX_SAFE_INTEGER);
    if (!id) return JSON.stringify({ error: "Report ID is required." });

    const limit = clampNumber(params.limit, 20, 1, 100);
    const offset = clampNumber(params.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    const rows = await this.getReportRows(id);
    if ("error" in rows) {
      return JSON.stringify(rows.error);
    }

    const page = rows.slice(offset, offset + limit);

    return JSON.stringify({
      report: id,
      total: rows.length,
      count: page.length,
      offset,
      limit,
      tickets: page.map(normalizeReportTicket),
    });
  }

  private async getReportRows(
    id: number,
  ): Promise<Record<string, string>[] | { error: { error: string } }> {
    const now = Date.now();
    const cached = reportCache.get(id);
    if (cached && cached.expiresAt > now) {
      return cached.rows;
    }

    const url = `${TRAC_BASE}/report/${id}?format=csv`;
    const response = await this.fetchTrac(url);

    if (!response.ok) {
      return {
        error: { error: `Trac report ${id} fetch failed: ${response.status}` },
      };
    }

    const csv = await response.text();
    const rows = parseCsv(csv);
    reportCache.set(id, {
      expiresAt: now + REPORT_CACHE_TTL_MS,
      rows,
    });

    return rows;
  }

  private async listComponents(): Promise<string> {
    // Trac doesn't have a clean API for component listing.
    // We query a minimal set to extract unique components.
    const url = `${TRAC_BASE}/query?status=!closed&max=1&format=csv&group=component&col=component`;
    const response = await this.fetchTrac(url);

    if (!response.ok) {
      // Fallback: return well-known components.
      return JSON.stringify({
        components: KNOWN_COMPONENTS,
      });
    }

    // The grouped query returns components in the CSV. Parse them.
    const csv = await response.text();
    const rows = parseCsv(csv);
    const components = [
      ...new Set(rows.map((r) => r.component).filter(Boolean)),
    ].sort();

    return JSON.stringify({
      components: components.length > 0 ? components : KNOWN_COMPONENTS,
    });
  }

  private async fetchTrac(url: string): Promise<Response> {
    const endpoint = getRemoteFetchEndpoint();
    if (!endpoint) {
      return fetch(url, { headers: this.headers() });
    }

    const token = process.env[REMOTE_FETCH_TOKEN_ENV]?.trim();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ url }),
    });

    if (!response.ok) {
      return new Response(await response.text(), {
        status: response.status,
        statusText: response.statusText,
      });
    }

    const payload = (await response.json()) as {
      status?: unknown;
      headers?: unknown;
      body_base64?: unknown;
    };

    const status = typeof payload.status === "number" ? payload.status : 502;
    const responseHeaders =
      payload.headers && typeof payload.headers === "object"
        ? Object.fromEntries(
            Object.entries(payload.headers).map(([name, value]) => [
              name,
              String(value),
            ]),
          )
        : undefined;
    const body =
      typeof payload.body_base64 === "string"
        ? Buffer.from(payload.body_base64, "base64")
        : Buffer.from("");

    return new Response(body, { status, headers: responseHeaders });
  }
}

// --- CSV/RSS parsing helpers ---

function clampNumber(
  value: unknown,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return defaultValue;

  return Math.min(Math.max(Math.floor(parsed), min), max);
}

function parseExtraHeaders(): Record<string, string> {
  const encoded = process.env.WPORG_TRAC_HEADERS_B64_JSON?.trim();
  if (!encoded) return {};

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return {};
  }

  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    return {};
  }

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(decoded)) {
    const normalizedName = name.trim();
    if (
      !normalizedName ||
      BLOCKED_EXTRA_HEADER_NAMES.has(normalizedName.toLowerCase())
    ) {
      continue;
    }
    if (value === null || value === undefined) continue;
    headers[normalizedName] = String(value);
  }

  return headers;
}

function getRemoteFetchEndpoint(): string {
  const endpoint = process.env[REMOTE_FETCH_ENDPOINT_ENV]?.trim();
  if (!endpoint) return "";

  try {
    const parsed = new URL(endpoint);
    if (!/^https?:$/.test(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function addQueryFilter(
  queryParts: string[],
  name: string,
  value: unknown,
): void {
  if (value === undefined || value === null || value === "") return;

  queryParts.push(`${name}=${encodeURIComponent(String(value))}`);
}

function normalizeReportTicket(row: Record<string, string>) {
  const id = row.ticket || row.id || "";

  return {
    id: Number(id) || id,
    summary: row.summary || "",
    status: row._status || row.status || "",
    component: row.component || "",
    type: row.type || "",
    priority: row.priority || "",
    severity: row.severity || "",
    version: row._version || row.version || "",
    owner: row.owner || "",
    reporter: row._reporter || row.reporter || "",
    created: normalizeTracTimestamp(row._created || row.created || row.time),
    modified: normalizeTracTimestamp(row.modified || row.changetime),
    description: row._description || row.description || "",
    url: id ? `${TRAC_BASE}/ticket/${id}` : "",
  };
}

function normalizeTracQueryTicket(row: Record<string, string>) {
  const id = row.ticket || row.id || "";

  return {
    id: Number(id) || id,
    summary: row.summary || "",
    status: row.status || row._status || "",
    component: row.component || "",
    type: row.type || "",
    priority: row.priority || "",
    resolution: row.resolution || "",
    severity: row.severity || "",
    version: row.version || row._version || "",
    owner: row.owner || "",
    reporter: row.reporter || row._reporter || "",
    created: normalizeTracTimestamp(row.created || row.time || row._created),
    modified: normalizeTracTimestamp(row.modified || row.changetime),
    description: row.description || row._description || "",
    url: id ? `${TRAC_BASE}/ticket/${id}` : "",
  };
}

function normalizeTracTimestamp(value: string | undefined): string {
  return (value || "").trim();
}

function shouldHydrateQueryTicket(
  ticket: ReturnType<typeof normalizeTracQueryTicket>,
): boolean {
  return !ticket.summary || !ticket.created || !ticket.modified;
}

function addCommentTimestamps(
  ticket: ReturnType<typeof normalizeTracQueryTicket>,
  comments: TracComment[],
) {
  const datedComments = comments.filter((comment) => comment.date);
  if (!datedComments.length) return ticket;

  return {
    ...ticket,
    created: ticket.created || datedComments[0].date,
    modified: ticket.modified || datedComments[datedComments.length - 1].date,
  };
}

function findMatchingHistoryComment(comments: TracComment[], query: string) {
  const needle = normalizeHistoryText(query);
  if (!needle) return null;

  for (const comment of comments) {
    if (normalizeHistoryText(comment.text).includes(needle)) {
      return { comment };
    }
  }

  return null;
}

function excerptAroundQuery(text: string, query: string): string {
  const normalizedText = normalizeHistoryText(text);
  const normalizedQuery = normalizeHistoryText(query);
  const index = normalizedText.indexOf(normalizedQuery);
  if (index === -1) {
    return text.slice(0, 240).trim();
  }

  const start = Math.max(0, index - 80);
  const end = Math.min(text.length, index + normalizedQuery.length + 120);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";

  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function normalizeHistoryText(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
}

function parseCsv(csv: string): Record<string, string>[] {
  const records = parseCsvRecords(csv).filter((record) =>
    record.some((value) => value.trim()),
  );
  if (records.length < 2) return [];

  const headers = records[0];
  const results: Record<string, string>[] = [];

  for (let i = 1; i < records.length; i++) {
    const values = records[i];
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] || "";
    });
    results.push(row);
  }

  return results;
}

function parseCsvRecords(csv: string): string[][] {
  const records: string[][] = [];
  let values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (inQuotes) {
      if (char === '"' && csv[i + 1] === '"') {
        current += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        current += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ",") {
        values.push(current.trim());
        current = "";
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && csv[i + 1] === "\n") {
          i++;
        }
        values.push(current.trim());
        records.push(values);
        values = [];
        current = "";
      } else {
        current += char;
      }
    }
  }

  values.push(current.trim());
  records.push(values);

  return records;
}

function parseRssComments(
  rss: string,
): { author: string; date: string; text: string }[] {
  const comments: { author: string; date: string; text: string }[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;

  while ((match = itemRegex.exec(rss)) !== null) {
    const item = match[1];
    const author = extractTag(item, "dc:creator") || "";
    const date = extractTag(item, "pubDate") || "";
    const description = extractTag(item, "description") || "";
    // Strip HTML tags for cleaner output.
    const text = description.replace(/<[^>]+>/g, "").trim();

    if (text) {
      comments.push({ author, date, text: text.slice(0, 500) });
    }
  }

  return comments;
}

function parseRssItems(
  rss: string,
): { title: string; link: string; date: string; category: string }[] {
  const items: {
    title: string;
    link: string;
    date: string;
    category: string;
  }[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;

  while ((match = itemRegex.exec(rss)) !== null) {
    const item = match[1];
    items.push({
      title: extractTag(item, "title") || "",
      link: extractTag(item, "link") || "",
      date: extractTag(item, "pubDate") || "",
      category: extractTag(item, "category") || "",
    });
  }

  return items;
}

function extractTag(xml: string, tag: string): string | null {
  const regex = new RegExp(
    `<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`,
  );
  const match = regex.exec(xml);
  return match ? (match[1] || match[2] || "").trim() : null;
}

const KNOWN_COMPONENTS = [
  "Administration",
  "Bootstrap/Load",
  "Build/Test Tools",
  "Bundled Theme",
  "Coding Standards",
  "Comments",
  "Customize",
  "Database",
  "Date/Time",
  "Editor",
  "Embeds",
  "External Libraries",
  "Feeds",
  "Filesystem API",
  "Formatting",
  "General",
  "Help/About",
  "HTTP API",
  "I18N",
  "Import",
  "Login and Registration",
  "Mail",
  "Media",
  "Menus",
  "Meta/Taxonomy",
  "Multisite",
  "Networks and Sites",
  "Options, Meta APIs & Transients",
  "Permalinks",
  "Plugins",
  "Post Thumbnails",
  "Posts, Post Types",
  "Privacy",
  "Query",
  "REST API",
  "Rewrite Rules",
  "Role/Capability",
  "Script Loader",
  "Security",
  "Taxonomy",
  "Template",
  "Themes",
  "TinyMCE",
  "Toolbar",
  "Upgrade/Install",
  "Upload",
  "Users",
  "Widgets",
  "XML-RPC",
];
