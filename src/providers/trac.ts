import type { Provider, ToolDef } from "../types.js";

const TRAC_BASE = "https://core.trac.wordpress.org";

export class TracProvider implements Provider {
  name = "trac";
  label = "WordPress Core Trac";

  tools(): ToolDef[] {
    return [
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

  async execute(
    tool: string,
    params: Record<string, unknown>,
  ): Promise<string> {
    switch (tool) {
      case "search-tickets":
        return this.searchTickets(params);
      case "get-ticket":
        return this.getTicket(params);
      case "get-timeline":
        return this.getTimeline(params);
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
      "col=id&col=summary&col=status&col=component&col=type&col=priority&col=owner&col=reporter&col=time&col=changetime",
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

    return JSON.stringify({
      count: tickets.length,
      tickets: tickets.map((t) => ({
        id: t.id,
        summary: t.summary,
        status: t.status,
        component: t.component,
        type: t.type,
        priority: t.priority,
        owner: t.owner,
        url: `${TRAC_BASE}/ticket/${t.id}`,
      })),
    });
  }

  private async getTicket(params: Record<string, unknown>): Promise<string> {
    const id = params.id as number;
    if (!id) return JSON.stringify({ error: "Ticket ID is required." });

    const url = `${TRAC_BASE}/ticket/${id}?format=csv`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return JSON.stringify({
        error: `Ticket ${id} not found: ${response.status}`,
      });
    }

    const csv = await response.text();
    const rows = parseCsv(csv);
    const ticket = rows[0];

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

function parseCsv(csv: string): Record<string, string>[] {
  const lines = csv.split("\n").filter((l) => l.trim());
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]);
  const results: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] || "";
    });
    results.push(row);
  }

  return results;
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"' && line[i + 1] === '"') {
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
      } else {
        current += char;
      }
    }
  }
  values.push(current.trim());
  return values;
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
