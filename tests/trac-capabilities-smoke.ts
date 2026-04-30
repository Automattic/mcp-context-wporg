import assert from "node:assert/strict";
import { TracProvider } from "../src/providers/trac.js";

const provider = new TracProvider();
const capabilities = provider.capabilities();

assert.deepEqual(capabilities, {
  provider: "trac",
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
});

const toolNames = provider.tools().map((tool) => tool.name);

assert.equal(toolNames.includes("describe-capabilities"), true);
assert.equal(
  toolNames.includes(capabilities.capabilities.search?.tool as string),
  true,
);
assert.equal(
  toolNames.includes(capabilities.capabilities.list?.tool as string),
  true,
);
assert.equal(
  toolNames.includes(capabilities.capabilities.fetch?.tool as string),
  true,
);

const exposedCapabilities = JSON.parse(
  await provider.execute("describe-capabilities", {}),
);

assert.deepEqual(exposedCapabilities, capabilities);

console.log("Trac capabilities smoke passed");
