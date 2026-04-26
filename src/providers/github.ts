import type { Provider, ToolDef } from "../types.js";

const GITHUB_API = "https://api.github.com";

/**
 * GitHub orgs covered by this provider.
 *
 * Both orgs are first-class WordPress.org projects:
 * - `WordPress` — core, gutenberg, playground, openverse, wordpress.org, themes, etc.
 * - `wp-cli`   — wp-cli framework, command packages, handbook, ideas.
 *
 * The provider does NOT hard-code which repos to query. GitHub's search API
 * supports `org:` qualifiers, so search-issues and get-timeline can hit every
 * repo in both orgs in a single call. Callers narrow with `org` or `repo`.
 */
const COVERED_ORGS = ["WordPress", "wp-cli"] as const;
type CoveredOrg = (typeof COVERED_ORGS)[number];

/** TTL for cached `/orgs/{org}/repos` listings. */
const REPO_LIST_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

interface RepoListEntry {
  name: string; // Full name, e.g., "WordPress/gutenberg"
  description: string | null;
  archived: boolean;
  stars: number;
  updated: string;
}

interface CachedRepoList {
  fetched_at: number;
  repos: RepoListEntry[];
}

export class GitHubProvider implements Provider {
  name = "github";
  label = "WordPress + wp-cli GitHub";

  private token: string | undefined;
  private repoListCache: Map<CoveredOrg, CachedRepoList> = new Map();

  constructor() {
    this.token = process.env.GITHUB_TOKEN;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "mcp-context-wporg",
    };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  /**
   * Resolve the `org` input parameter to a list of orgs to query.
   *
   * Accepts: undefined/empty (= all covered orgs), single org string,
   * comma-separated string, or string[]. Unknown orgs are dropped silently
   * to keep the search call valid; an empty result after filtering falls back
   * to all covered orgs.
   */
  private resolveOrgs(input: unknown): CoveredOrg[] {
    if (input === undefined || input === null || input === "") {
      return [...COVERED_ORGS];
    }
    const raw = Array.isArray(input)
      ? input
      : String(input)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
    const valid = raw.filter((o): o is CoveredOrg =>
      (COVERED_ORGS as readonly string[]).includes(String(o)),
    );
    return valid.length > 0 ? valid : [...COVERED_ORGS];
  }

  tools(): ToolDef[] {
    const orgEnum = [...COVERED_ORGS];
    return [
      {
        name: "search-issues",
        description:
          "Search issues and pull requests across WordPress and wp-cli GitHub repositories. Defaults to both orgs; narrow with `org` or `repo`.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search keywords.",
            },
            org: {
              type: "string",
              description: `GitHub org to search. One of: ${orgEnum.join(", ")}. Comma-separated for multiple. Defaults to all covered orgs.`,
              enum: orgEnum,
            },
            repo: {
              type: "string",
              description:
                'Specific repo (e.g., "WordPress/gutenberg" or "wp-cli/wp-cli"). Overrides `org` if provided.',
            },
            state: {
              type: "string",
              description: '"open", "closed", or "all" (default "open").',
              default: "open",
            },
            limit: {
              type: "number",
              description: "Max results (default 20, max 50).",
              default: 20,
            },
          },
          required: ["query"],
        },
      },
      {
        name: "get-issue",
        description: "Get details of a specific GitHub issue or pull request.",
        inputSchema: {
          type: "object",
          properties: {
            repo: {
              type: "string",
              description:
                'Repository (e.g., "WordPress/gutenberg" or "wp-cli/wp-cli").',
            },
            number: {
              type: "number",
              description: "Issue or PR number.",
            },
          },
          required: ["repo", "number"],
        },
      },
      {
        name: "get-timeline",
        description:
          "Get recent activity (issues + PRs sorted by updated time) across covered orgs. Uses GitHub's search API to query the whole org namespace in a single call.",
        inputSchema: {
          type: "object",
          properties: {
            org: {
              type: "string",
              description: `Specific org (one of: ${orgEnum.join(", ")}), or empty for all covered orgs.`,
              enum: orgEnum,
            },
            repo: {
              type: "string",
              description: "Specific repo. Overrides `org` if provided.",
            },
            state: {
              type: "string",
              description: '"open", "closed", or "all" (default "all").',
              default: "all",
            },
            limit: {
              type: "number",
              description: "Max results (default 20, max 50).",
              default: 20,
            },
          },
        },
      },
      {
        name: "list-repos",
        description:
          "List active repositories in covered orgs (WordPress, wp-cli) for discovery. Hits /orgs/{org}/repos live with a 1h cache.",
        inputSchema: {
          type: "object",
          properties: {
            org: {
              type: "string",
              description: `Specific org (one of: ${orgEnum.join(", ")}), or empty for all covered orgs.`,
              enum: orgEnum,
            },
            include_archived: {
              type: "boolean",
              description: "Include archived repos (default false).",
              default: false,
            },
          },
        },
      },
    ];
  }

  async execute(
    tool: string,
    params: Record<string, unknown>,
  ): Promise<string> {
    switch (tool) {
      case "search-issues":
        return this.searchIssues(params);
      case "get-issue":
        return this.getIssue(params);
      case "get-timeline":
        return this.getTimeline(params);
      case "list-repos":
        return this.listRepos(params);
      default:
        return JSON.stringify({ error: `Unknown tool: ${tool}` });
    }
  }

  private async searchIssues(params: Record<string, unknown>): Promise<string> {
    const query = params.query as string;
    const repo = params.repo as string | undefined;
    const state = (params.state as string) || "open";
    const limit = Math.min((params.limit as number) || 20, 50);

    let q = query;
    if (repo) {
      q += ` repo:${repo}`;
    } else {
      const orgs = this.resolveOrgs(params.org);
      q += ` ${orgs.map((o) => `org:${o}`).join(" ")}`;
    }
    if (state !== "all") q += ` state:${state}`;

    const url = `${GITHUB_API}/search/issues?q=${encodeURIComponent(q)}&per_page=${limit}&sort=updated`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return JSON.stringify({
        error: `GitHub search failed: ${response.status}`,
      });
    }

    const data = (await response.json()) as {
      total_count: number;
      items: Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        user?: { login: string };
        labels: Array<{ name: string }>;
        created_at: string;
        updated_at: string;
        pull_request?: unknown;
        repository_url?: string;
      }>;
    };

    return JSON.stringify({
      total: data.total_count,
      count: data.items.length,
      issues: data.items.map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        url: i.html_url,
        author: i.user?.login,
        labels: i.labels.map((l) => l.name),
        created: i.created_at,
        updated: i.updated_at,
        type: i.pull_request ? "pr" : "issue",
        repo: i.repository_url?.replace("https://api.github.com/repos/", ""),
      })),
    });
  }

  private async getIssue(params: Record<string, unknown>): Promise<string> {
    const repo = params.repo as string;
    const number = params.number as number;

    if (!repo || !number) {
      return JSON.stringify({ error: "repo and number are required." });
    }

    const url = `${GITHUB_API}/repos/${repo}/issues/${number}`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return JSON.stringify({
        error: `Issue not found: ${response.status}`,
      });
    }

    const issue = (await response.json()) as {
      number: number;
      title: string;
      state: string;
      body: string;
      html_url: string;
      user?: { login: string };
      labels: Array<{ name: string }>;
      created_at: string;
      updated_at: string;
      comments: number;
      pull_request?: unknown;
    };

    return JSON.stringify({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      body: (issue.body || "").slice(0, 2000),
      url: issue.html_url,
      author: issue.user?.login,
      labels: issue.labels.map((l) => l.name),
      created: issue.created_at,
      updated: issue.updated_at,
      comments: issue.comments,
      type: issue.pull_request ? "pr" : "issue",
    });
  }

  /**
   * Get recent activity across covered orgs in a single search-API call.
   *
   * Uses GitHub's search API with `org:` qualifiers and `sort=updated` instead
   * of looping `/repos/{repo}/issues` per repo. One call covers every repo in
   * every covered org regardless of how many there are. Honors `repo` filter
   * for narrow timelines.
   */
  private async getTimeline(params: Record<string, unknown>): Promise<string> {
    const repo = params.repo as string | undefined;
    const state = (params.state as string) || "all";
    const limit = Math.min((params.limit as number) || 20, 50);

    let q: string;
    if (repo) {
      q = `repo:${repo}`;
    } else {
      const orgs = this.resolveOrgs(params.org);
      q = orgs.map((o) => `org:${o}`).join(" ");
    }
    if (state !== "all") q += ` state:${state}`;

    const url = `${GITHUB_API}/search/issues?q=${encodeURIComponent(q)}&per_page=${limit}&sort=updated`;
    const response = await fetch(url, { headers: this.headers() });

    if (!response.ok) {
      return JSON.stringify({
        error: `GitHub timeline failed: ${response.status}`,
      });
    }

    const data = (await response.json()) as {
      total_count: number;
      items: Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        user?: { login: string };
        labels: Array<{ name: string }>;
        updated_at: string;
        pull_request?: unknown;
        repository_url?: string;
      }>;
    };

    return JSON.stringify({
      total: data.total_count,
      count: data.items.length,
      items: data.items.map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        url: i.html_url,
        author: i.user?.login,
        labels: i.labels.map((l) => l.name),
        updated: i.updated_at,
        type: i.pull_request ? "pr" : "issue",
        repo: i.repository_url?.replace("https://api.github.com/repos/", ""),
      })),
    });
  }

  /**
   * List repos in covered orgs (live, with caching).
   *
   * Hits /orgs/{org}/repos?per_page=100 and paginates via the Link header.
   * Cached per-org for 1h to stay well under the unauthenticated 60/h core
   * rate limit when called repeatedly.
   */
  private async listRepos(params: Record<string, unknown>): Promise<string> {
    const includeArchived = Boolean(params.include_archived);
    const orgs = this.resolveOrgs(params.org);

    const out: { org: CoveredOrg; repos: RepoListEntry[] }[] = [];
    for (const org of orgs) {
      const repos = await this.fetchOrgRepos(org);
      const filtered = includeArchived
        ? repos
        : repos.filter((r) => !r.archived);
      out.push({ org, repos: filtered });
    }

    return JSON.stringify({
      orgs: out,
      total: out.reduce((acc, o) => acc + o.repos.length, 0),
      cache_ttl_seconds: REPO_LIST_CACHE_TTL_MS / 1000,
    });
  }

  private async fetchOrgRepos(org: CoveredOrg): Promise<RepoListEntry[]> {
    const cached = this.repoListCache.get(org);
    const now = Date.now();
    if (cached && now - cached.fetched_at < REPO_LIST_CACHE_TTL_MS) {
      return cached.repos;
    }

    const repos: RepoListEntry[] = [];
    let url: string | null =
      `${GITHUB_API}/orgs/${org}/repos?per_page=100&type=public`;
    while (url) {
      const response: Response = await fetch(url, { headers: this.headers() });
      if (!response.ok) {
        // On error, return whatever we have so far (or stale cache if present).
        if (cached) return cached.repos;
        return repos;
      }
      const page = (await response.json()) as Array<{
        full_name: string;
        description: string | null;
        archived: boolean;
        stargazers_count: number;
        updated_at: string;
      }>;
      for (const r of page) {
        repos.push({
          name: r.full_name,
          description: r.description,
          archived: r.archived,
          stars: r.stargazers_count,
          updated: r.updated_at,
        });
      }
      url = parseNextLink(response.headers.get("link"));
    }

    // Sort by stars desc for stable, useful ordering.
    repos.sort((a, b) => b.stars - a.stars);
    this.repoListCache.set(org, { fetched_at: now, repos });
    return repos;
  }
}

/**
 * Parse the `Link` response header for the `rel="next"` URL, if present.
 *
 * GitHub paginates list endpoints via Link headers in the form:
 *   <https://...&page=2>; rel="next", <https://...&page=3>; rel="last"
 */
function parseNextLink(header: string | null): string | null {
  if (!header) return null;
  const parts = header.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}
