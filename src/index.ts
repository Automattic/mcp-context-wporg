#!/usr/bin/env node

/**
 * MCP Context Server for WordPress.org
 *
 * Implements the load-provider / execute-tool meta-tool pattern used by
 * Intelligence's context client. Each provider (Trac, GitHub, Make) exposes
 * its own tools, discovered dynamically via wporg-load-provider.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod/v4";
import type { Provider, ToolDef } from "./types.js";
import { TracProvider } from "./providers/trac.js";
import { GitHubProvider } from "./providers/github.js";
import { MakeProvider } from "./providers/make.js";

// --- Provider registry ---

const providers: Map<string, Provider> = new Map();
const loadedProviders: Map<string, ToolDef[]> = new Map();

function registerProvider(provider: Provider): void {
  providers.set(provider.name, provider);
}

registerProvider(new TracProvider());
registerProvider(new GitHubProvider());
registerProvider(new MakeProvider());

// --- MCP Server ---

const server = new McpServer({
  name: "mcp-context-wporg",
  version: "0.1.0",
});

// Meta-tool 1: Load a provider and return its available tools.
server.tool(
  "wporg-load-provider",
  "Load a WordPress.org context provider and return its available tools.",
  {
    provider: z
      .enum([...providers.keys()] as [string, ...string[]])
      .describe("Provider to load."),
  },
  async ({ provider: providerName }) => {
    const provider = providers.get(providerName);
    if (!provider) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error: `Unknown provider: ${providerName}. Available: ${[...providers.keys()].join(", ")}`,
            }),
          },
        ],
      };
    }

    const tools = provider.tools();
    loadedProviders.set(providerName, tools);

    const sourceCapabilities = provider.capabilities?.();

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            provider: providerName,
            label: provider.label,
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
            ...(sourceCapabilities
              ? {
                  capabilities: sourceCapabilities.capabilities,
                  fields: sourceCapabilities.fields,
                }
              : {}),
          }),
        },
      ],
    };
  },
);

// Meta-tool 2: Execute a tool within a loaded provider.
server.tool(
  "wporg-execute-tool",
  "Execute a tool within a loaded WordPress.org context provider.",
  {
    provider: z.string().describe("Provider name."),
    tool: z.string().describe("Tool name within the provider."),
    params: z
      .record(z.string(), z.unknown())
      .optional()
      .default({})
      .describe("Tool parameters."),
  },
  async ({ provider: providerName, tool: toolName, params }) => {
    const provider = providers.get(providerName);
    if (!provider) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error: `Unknown provider: ${providerName}`,
            }),
          },
        ],
      };
    }

    // Auto-load if not already loaded.
    if (!loadedProviders.has(providerName)) {
      loadedProviders.set(providerName, provider.tools());
    }

    const result = await provider.execute(toolName, params || {});

    return {
      content: [
        {
          type: "text" as const,
          text: result,
        },
      ],
    };
  },
);

// --- Start ---

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server failed to start:", error);
  process.exit(1);
});
