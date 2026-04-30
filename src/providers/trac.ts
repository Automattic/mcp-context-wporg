import type { Provider, SourceCapabilityMetadata, ToolDef } from "../types.js";

const TRAC_BASE = "https://core.trac.wordpress.org";
const REPORT_CACHE_TTL_MS = 5 * 60 * 1000;

type ReportCacheEntry = {
  expiresAt: number;
  rows: Record<string, string>[];
};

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
          "Search WordPress Core Trac tickets by keyword, component, or status.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search keywords.",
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

    const cookie = process.env.WPORG_TRAC_COOKIE?.trim();
    if (cookie) {
      headers.Cookie = cookie;
    }

    return headers;
  }

  private async searchTickets(
    params: Record<string, unknown>,
  ): Promise<string> {
    const query = (params.query as string) || "";
    const component = (params.component as string) || "";
    const status = (params.status as string) || "!closed";
    const limit = Math.min((params.limit as number) || 20, 50);

    const queryParts: string[] = [];
    if (status) queryParts.push(`status=${status}`);
    if (component)
      queryParts.push(`component=${encodeURIComponent(component)}`);
    if (query) queryParts.push(`summary=~${encodeURIComponent(query)}`);
    queryParts.push(`max=${limit}`);
    queryParts.push("format=csv");
    queryParts.push(
      "col=summary&col=status&col=component&col=type&col=priority&col=owner&col=reporter&col=time&col=changetime",
    );

    const url = `${TRAC_BASE}/query?${queryParts.join("&")}`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return JSON.stringify({
        error: `Trac query failed: ${response.status}`,
      });
    }

    const csv = await response.text();
    const tickets = parseCsv(csv);
    const normalizedTickets = await Promise.all(
      tickets.map(async (ticket) => {
        const normalized = normalizeTracQueryTicket(ticket);
        if (normalized.summary || !normalized.id) {
          return normalized;
        }

        const detailed = await this.fetchTicketRow(normalized.id);
        return detailed ? normalizeTracQueryTicket(detailed) : normalized;
      }),
    );

    return JSON.stringify({
      count: tickets.length,
      tickets: normalizedTickets,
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
    let comments: { author: string; date: string; text: string }[] = [];
    try {
      const rssUrl = `${TRAC_BASE}/ticket/${id}?format=rss`;
      const rssResponse = await fetch(rssUrl, { headers: this.headers() });
      if (rssResponse.ok) {
        const rssText = await rssResponse.text();
        comments = parseRssComments(rssText);
      }
    } catch {
      // Comments are best-effort.
    }

    return JSON.stringify({
      id,
      ...ticket,
      url: `${TRAC_BASE}/ticket/${id}`,
      comments,
    });
  }

  private async fetchTicketRow(
    id: string | number,
  ): Promise<Record<string, string> | null> {
    const url = `${TRAC_BASE}/ticket/${id}?format=csv`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return null;
    }

    const csv = await response.text();
    const rows = parseCsv(csv);
    return rows[0] || null;
  }

  private async getTimeline(params: Record<string, unknown>): Promise<string> {
    const days = Math.min((params.days as number) || 7, 30);
    const limit = Math.min((params.limit as number) || 20, 50);

    const from = new Date();
    from.setDate(from.getDate() - days);
    const fromStr = from.toISOString().split("T")[0];

    const url = `${TRAC_BASE}/timeline?from=${fromStr}&daysback=${days}&ticket=on&changeset=on&wiki=on&max=${limit}&format=rss`;
    const response = await fetch(url, { headers: this.headers() });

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
    const response = await fetch(url, { headers: this.headers() });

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
    const response = await fetch(url, { headers: this.headers() });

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
    created: row._created || row.time || "",
    modified: row.modified || row.changetime || "",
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
    severity: row.severity || "",
    version: row.version || row._version || "",
    owner: row.owner || "",
    reporter: row.reporter || row._reporter || "",
    created: row.time || row._created || "",
    modified: row.changetime || row.modified || "",
    description: row.description || row._description || "",
    url: id ? `${TRAC_BASE}/ticket/${id}` : "",
  };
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
