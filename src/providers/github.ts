import type { Provider, ToolDef } from "../types.js";

const GITHUB_API = "https://api.github.com";
const WP_REPOS = [
  "WordPress/wordpress-develop",
  "WordPress/gutenberg",
  "WordPress/wordpress-playground",
  "WordPress/openverse",
  "WordPress/wordpress.org",
];

export class GitHubProvider implements Provider {
  name = "github";
  label = "WordPress GitHub";

  private token: string | undefined;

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

  tools(): ToolDef[] {
    return [
      {
        name: "search-issues",
        description:
          "Search issues and pull requests across WordPress GitHub repositories.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search keywords.",
            },
            repo: {
              type: "string",
              description:
                'Specific repo (e.g., "WordPress/gutenberg"). Searches all WP repos if empty.',
            },
            state: {
              type: "string",
              description: '"open", "closed", or "all" (default "open").',
              default: "open",
            },
            limit: {
              type: "number",
              description: "Max results (default 20).",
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
              description: 'Repository (e.g., "WordPress/gutenberg").',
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
        description: "Get recent activity across WordPress GitHub repos.",
        inputSchema: {
          type: "object",
          properties: {
            repo: {
              type: "string",
              description: "Specific repo, or empty for all WP repos.",
            },
            limit: {
              type: "number",
              description: "Max results per repo (default 10).",
              default: 10,
            },
          },
        },
      },
      {
        name: "list-repos",
        description:
          "List tracked WordPress GitHub repositories (useful for discovery).",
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
      case "search-issues":
        return this.searchIssues(params);
      case "get-issue":
        return this.getIssue(params);
      case "get-timeline":
        return this.getTimeline(params);
      case "list-repos":
        return this.listRepos();
      default:
        return JSON.stringify({ error: `Unknown tool: ${tool}` });
    }
  }

  private async searchIssues(
    params: Record<string, unknown>,
  ): Promise<string> {
    const query = params.query as string;
    const repo = params.repo as string;
    const state = (params.state as string) || "open";
    const limit = Math.min((params.limit as number) || 20, 50);

    let q = query;
    if (repo) {
      q += ` repo:${repo}`;
    } else {
      q += ` ${WP_REPOS.map((r) => `repo:${r}`).join(" ")}`;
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

  private async getTimeline(
    params: Record<string, unknown>,
  ): Promise<string> {
    const repo = params.repo as string;
    const limit = Math.min((params.limit as number) || 10, 30);
    const repos = repo ? [repo] : WP_REPOS.slice(0, 3); // Top 3 to avoid rate limits.

    const results: Array<{
      repo: string;
      issues: Array<{
        number: number;
        title: string;
        type: string;
        updated: string;
        url: string;
      }>;
    }> = [];

    for (const r of repos) {
      const url = `${GITHUB_API}/repos/${r}/issues?state=all&sort=updated&per_page=${limit}`;
      const response = await fetch(url, { headers: this.headers() });

      if (!response.ok) continue;

      const issues = (await response.json()) as Array<{
        number: number;
        title: string;
        updated_at: string;
        html_url: string;
        pull_request?: unknown;
      }>;

      results.push({
        repo: r,
        issues: issues.map((i) => ({
          number: i.number,
          title: i.title,
          type: i.pull_request ? "pr" : "issue",
          updated: i.updated_at,
          url: i.html_url,
        })),
      });
    }

    return JSON.stringify({ repos: results });
  }

  private async listRepos(): Promise<string> {
    return JSON.stringify({ repos: WP_REPOS });
  }
}
