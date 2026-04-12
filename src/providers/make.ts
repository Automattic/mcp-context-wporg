import type { Provider, ToolDef } from "../types.js";

const MAKE_API = "https://make.wordpress.org";

const MAKE_BLOGS = [
  { slug: "core", label: "Core" },
  { slug: "meta", label: "Meta" },
  { slug: "design", label: "Design" },
  { slug: "accessibility", label: "Accessibility" },
  { slug: "cli", label: "CLI" },
  { slug: "docs", label: "Documentation" },
  { slug: "community", label: "Community" },
  { slug: "hosting", label: "Hosting" },
  { slug: "mobile", label: "Mobile" },
  { slug: "performance", label: "Performance" },
  { slug: "plugins", label: "Plugins" },
  { slug: "polyglots", label: "Polyglots" },
  { slug: "sustainability", label: "Sustainability" },
  { slug: "test", label: "Test" },
  { slug: "themes", label: "Themes" },
  { slug: "training", label: "Training" },
  { slug: "updates", label: "Updates" },
];

export class MakeProvider implements Provider {
  name = "make";
  label = "Make WordPress Blogs";

  tools(): ToolDef[] {
    return [
      {
        name: "search-posts",
        description:
          "Search across Make WordPress blogs for posts matching a query.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search keywords.",
            },
            blog: {
              type: "string",
              description:
                'Specific blog slug (e.g., "core", "meta", "design"). Searches all if empty.',
            },
            limit: {
              type: "number",
              description: "Max results per blog (default 10).",
              default: 10,
            },
          },
          required: ["query"],
        },
      },
      {
        name: "get-post",
        description: "Get a specific Make WordPress blog post by ID.",
        inputSchema: {
          type: "object",
          properties: {
            blog: {
              type: "string",
              description: 'Blog slug (e.g., "core").',
            },
            id: {
              type: "number",
              description: "Post ID.",
            },
          },
          required: ["blog", "id"],
        },
      },
      {
        name: "get-timeline",
        description: "Get recent posts across Make WordPress blogs.",
        inputSchema: {
          type: "object",
          properties: {
            blog: {
              type: "string",
              description: "Specific blog slug, or empty for all.",
            },
            limit: {
              type: "number",
              description: "Max results per blog (default 5).",
              default: 5,
            },
          },
        },
      },
      {
        name: "list-blogs",
        description:
          "List all Make WordPress blogs (useful for discovery).",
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
      case "search-posts":
        return this.searchPosts(params);
      case "get-post":
        return this.getPost(params);
      case "get-timeline":
        return this.getTimeline(params);
      case "list-blogs":
        return this.listBlogs();
      default:
        return JSON.stringify({ error: `Unknown tool: ${tool}` });
    }
  }

  private async searchPosts(
    params: Record<string, unknown>,
  ): Promise<string> {
    const query = params.query as string;
    const blog = params.blog as string;
    const limit = Math.min((params.limit as number) || 10, 20);
    const blogs = blog
      ? [MAKE_BLOGS.find((b) => b.slug === blog) || { slug: blog, label: blog }]
      : MAKE_BLOGS.slice(0, 5); // Top 5 to avoid hammering.

    const results: Array<{
      blog: string;
      posts: Array<{
        id: number;
        title: string;
        date: string;
        url: string;
        excerpt: string;
      }>;
    }> = [];

    for (const b of blogs) {
      const url = `${MAKE_API}/${b.slug}/wp-json/wp/v2/posts?search=${encodeURIComponent(query)}&per_page=${limit}&_fields=id,title,date,link,excerpt`;
      try {
        const response = await fetch(url);
        if (!response.ok) continue;

        const posts = (await response.json()) as Array<{
          id: number;
          title: { rendered: string };
          date: string;
          link: string;
          excerpt: { rendered: string };
        }>;

        if (posts.length > 0) {
          results.push({
            blog: b.slug,
            posts: posts.map((p) => ({
              id: p.id,
              title: stripHtml(p.title.rendered),
              date: p.date,
              url: p.link,
              excerpt: stripHtml(p.excerpt.rendered).slice(0, 200),
            })),
          });
        }
      } catch {
        // Skip blogs that error.
      }
    }

    return JSON.stringify({
      query,
      blogs_searched: blogs.map((b) => b.slug),
      results,
    });
  }

  private async getPost(params: Record<string, unknown>): Promise<string> {
    const blog = params.blog as string;
    const id = params.id as number;

    if (!blog || !id) {
      return JSON.stringify({ error: "blog and id are required." });
    }

    const url = `${MAKE_API}/${blog}/wp-json/wp/v2/posts/${id}?_fields=id,title,date,link,content,author,categories,tags`;
    const response = await fetch(url);

    if (!response.ok) {
      return JSON.stringify({ error: `Post not found: ${response.status}` });
    }

    const post = (await response.json()) as {
      id: number;
      title: { rendered: string };
      date: string;
      link: string;
      content: { rendered: string };
    };

    return JSON.stringify({
      id: post.id,
      title: stripHtml(post.title.rendered),
      date: post.date,
      url: post.link,
      content: stripHtml(post.content.rendered).slice(0, 3000),
    });
  }

  private async getTimeline(
    params: Record<string, unknown>,
  ): Promise<string> {
    const blog = params.blog as string;
    const limit = Math.min((params.limit as number) || 5, 10);
    const blogs = blog
      ? [{ slug: blog, label: blog }]
      : MAKE_BLOGS.slice(0, 5);

    const results: Array<{
      blog: string;
      posts: Array<{
        id: number;
        title: string;
        date: string;
        url: string;
      }>;
    }> = [];

    for (const b of blogs) {
      const url = `${MAKE_API}/${b.slug}/wp-json/wp/v2/posts?per_page=${limit}&_fields=id,title,date,link&orderby=date&order=desc`;
      try {
        const response = await fetch(url);
        if (!response.ok) continue;

        const posts = (await response.json()) as Array<{
          id: number;
          title: { rendered: string };
          date: string;
          link: string;
        }>;

        results.push({
          blog: b.slug,
          posts: posts.map((p) => ({
            id: p.id,
            title: stripHtml(p.title.rendered),
            date: p.date,
            url: p.link,
          })),
        });
      } catch {
        // Skip.
      }
    }

    return JSON.stringify({ results });
  }

  private async listBlogs(): Promise<string> {
    return JSON.stringify({ blogs: MAKE_BLOGS });
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}
