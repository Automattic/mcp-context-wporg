# mcp-context-wporg

MCP context server for WordPress.org — provides AI agents with access to WordPress.org project data via the load-provider / execute-tool meta-tool pattern.

Designed to work with [Intelligence](https://github.com/Automattic/intelligence) as a named context server alongside ContextA8C, but usable standalone with any MCP client.

## Providers

| Provider | Data Source | Status |
|----------|-----------|--------|
| **make** | Make WordPress blogs (core, meta, design, etc.) | Working |
| **github** | WordPress/* GitHub repos (wordpress-develop, gutenberg, etc.) | Working |
| **trac** | WordPress Core Trac (tickets, changesets, timeline) | Blocked — upstream challenge wall ([trac-mcp#4](https://github.com/Jameswlepage/trac-mcp/issues/4)) |

## Usage

### With Intelligence

```bash
# Add as a named context server to an existing Intelligence agent
wp intelligence config set --context-server='{"command":"node","args":["/path/to/mcp-context-wporg/dist/index.js"],"load_provider_tool":"wporg-load-provider","execute_tool_tool":"wporg-execute-tool","server_label":"WordPress.org"}' --context-server-key=wporg
```

### With Claude Code

```json
{
  "mcpServers": {
    "wporg": {
      "command": "node",
      "args": ["/path/to/mcp-context-wporg/dist/index.js"]
    }
  }
}
```

### Direct execution

```bash
node dist/index.js
```

## Tools

Two meta-tools following the load-provider / execute-tool pattern:

- **`wporg-load-provider`** — Load a provider and return its available tools
- **`wporg-execute-tool`** — Execute a tool within a loaded provider

### Make provider tools

- `search-posts` — Search across Make WordPress blogs
- `get-post` — Get a specific blog post
- `get-timeline` — Recent posts across blogs
- `list-blogs` — List all Make blogs (for discovery)

### GitHub provider tools

- `search-issues` — Search issues/PRs across WordPress repos
- `get-issue` — Get issue/PR details
- `get-timeline` — Recent activity across repos
- `list-repos` — List tracked repos (for discovery)

### Trac provider tools (blocked upstream)

- `search-tickets` — Search Trac tickets
- `get-ticket` — Ticket details + comments
- `get-timeline` — Recent development activity
- `list-components` — Trac components (for discovery)

## Environment Variables

| Variable | Description |
|----------|-------------|
| `GITHUB_TOKEN` | GitHub personal access token (optional — increases rate limits for GitHub provider) |

## Development

```bash
npm install
npm run dev          # Run with tsx
npm run build        # Build with tsup
npm run check        # TypeScript type check
```

## License

GPL v2 or later
