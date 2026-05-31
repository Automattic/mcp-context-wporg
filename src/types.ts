/**
 * Provider tool definition — describes a tool available within a provider.
 */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface SourceCapabilityMetadata {
  provider: string;
  capabilities: {
    search?: Record<string, unknown>;
    list?: Record<string, unknown>;
    fetch?: Record<string, unknown>;
  };
  fields: Record<string, string>;
  metadata?: Record<string, unknown>;
}

/**
 * Provider interface — each data source (Trac, GitHub, Make, etc.) implements this.
 */
export interface Provider {
  /** Provider slug (e.g., "trac", "github", "make"). */
  name: string;

  /** Human-readable label. */
  label: string;

  /** Tools available after loading this provider. */
  tools(): ToolDef[];

  /** Optional source capability metadata for generic consumers. */
  capabilities?(): SourceCapabilityMetadata;

  /** Execute a tool by name with the given params. */
  execute(tool: string, params: Record<string, unknown>): Promise<string>;
}
