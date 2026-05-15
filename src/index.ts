#!/usr/bin/env node

/**
 * MCP Context Server for WordPress.org
 *
 * Implements the load-provider / execute-tool meta-tool pattern used by
 * Intelligence's context client. Each provider (Trac, GitHub, Make) exposes
 * its own tools, discovered dynamically via wporg-load-provider.
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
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

function createWporgServer(): McpServer {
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

  return server;
}

// --- Start ---

async function main(): Promise<void> {
  if (process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http") {
    await startHttpServer();
    return;
  }

  const transport = new StdioServerTransport();
  await createWporgServer().connect(transport);
}

async function startHttpServer(): Promise<void> {
  const host = process.env.MCP_HOST || "127.0.0.1";
  const port = Number.parseInt(process.env.MCP_PORT || "8740", 10);
  const bearerToken = process.env.MCP_BEARER_TOKEN || "";
  const transports: Record<string, StreamableHTTPServerTransport> = {};

  const httpServer = createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/health") {
        writeJson(res, 200, { ok: true, sessions: Object.keys(transports).length });
        return;
      }

      if (!req.url || !["/mcp", "/"].includes(req.url)) {
        writeJson(res, 404, { error: "Not found" });
        return;
      }

      if (bearerToken && req.headers.authorization !== `Bearer ${bearerToken}`) {
        writeJson(res, 401, { error: "Unauthorized" });
        return;
      }

      if (req.method === "POST") {
        await handlePost(req, res, transports);
        return;
      }

      if (req.method === "GET" || req.method === "DELETE") {
        await handleSessionRequest(req, res, transports);
        return;
      }

      writeJson(res, 405, { error: "Method not allowed" });
    } catch (error) {
      if (!res.headersSent) {
        writeJson(res, 500, {
          jsonrpc: "2.0",
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
          id: null,
        });
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, resolve);
  });

  console.error(`mcp-context-wporg HTTP server listening on http://${host}:${port}/mcp`);
  if (!bearerToken) {
    console.error("Warning: MCP_BEARER_TOKEN is empty; HTTP requests are unauthenticated.");
  }

  const shutdown = async () => {
    for (const transport of Object.values(transports)) {
      await transport.close();
    }
    httpServer.close(() => process.exit(0));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function handlePost(
  req: IncomingMessage,
  res: ServerResponse,
  transports: Record<string, StreamableHTTPServerTransport>,
): Promise<void> {
  const body = JSON.parse(await readBody(req));
  const sessionId = String(req.headers["mcp-session-id"] || "");

  if (sessionId && transports[sessionId]) {
    await transports[sessionId].handleRequest(req, res, body);
    return;
  }

  if (sessionId || !isInitializeRequest(body)) {
    writeJson(res, 400, {
      jsonrpc: "2.0",
      error: { code: -32000, message: "Bad Request: no valid session ID provided" },
      id: null,
    });
    return;
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (newSessionId) => {
      transports[newSessionId] = transport;
    },
  });

  transport.onclose = () => {
    const closedSessionId = transport.sessionId;
    if (closedSessionId) {
      delete transports[closedSessionId];
    }
  };

  await createWporgServer().connect(transport);
  await transport.handleRequest(req, res, body);
}

async function handleSessionRequest(
  req: IncomingMessage,
  res: ServerResponse,
  transports: Record<string, StreamableHTTPServerTransport>,
): Promise<void> {
  const sessionId = String(req.headers["mcp-session-id"] || "");
  const transport = sessionId ? transports[sessionId] : undefined;
  if (!transport) {
    writeJson(res, 400, { error: "Invalid or missing session ID" });
    return;
  }

  await transport.handleRequest(req, res);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10 * 1024 * 1024) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body || "{}"));
    req.on("error", reject);
  });
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

main().catch((error) => {
  console.error("Server failed to start:", error);
  process.exit(1);
});
