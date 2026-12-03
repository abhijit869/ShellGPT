import { McpServer, InMemoryTransport, type Transport } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { sanitizeUntrustedContent, type PermissionEngine } from '@shellgpt/permissions';
import type { CodingToolkit } from '@shellgpt/tools';
import type { DelegateToAgentRequest, TaskExecutionOutcome } from '@shellgpt/agents';

export interface ShellGPTMcpServerDeps {
  workspaceDir: string;
  permissions: PermissionEngine;
  toolkit: CodingToolkit;
  onDelegate?: (req: DelegateToAgentRequest) => Promise<TaskExecutionOutcome>;
}

/**
 * Exposes approved ShellGPT capabilities (including centralized `delegate_to_agent`
 * orchestration) over the Model Context Protocol without allowing external callers to
 * expand permissions or bypass central security policy.
 */
export class ShellGPTMcpServer {
  private readonly server: McpServer;
  private readonly deps: ShellGPTMcpServerDeps;

  constructor(deps: ShellGPTMcpServerDeps) {
    this.deps = deps;
    this.server = new McpServer(
      { name: 'shellgpt-mcp-server', version: '1.0.0' },
      { capabilities: { tools: {}, resources: {}, prompts: {} } },
    );
    this.registerCapabilities();
  }

  private registerCapabilities(): void {
    this.server.registerTool(
      'delegate_to_agent',
      {
        title: 'Delegate Task to Agent',
        description:
          'Delegate a bounded coding, testing, or research task through ShellGPT central task orchestration.',
        inputSchema: z.object({
          task_id: z.string().optional(),
          parent_task_id: z.string().optional(),
          target_agent: z.enum(['antigravity', 'codex', 'hermes']),
          objective: z.string().min(1),
          instructions: z.string().optional(),
          workspace: z.string().optional(),
          allowed_paths: z.array(z.string()).optional(),
          context_references: z.array(z.string()).optional(),
          expected_outputs: z.array(z.string()).optional(),
          permissions: z
            .enum(['read-only', 'ask', 'workspace-write', 'trusted-automation', 'sandbox'])
            .optional(),
          timeout: z.number().int().positive().optional(),
          verification_commands: z.array(z.string()).optional(),
          resource_budget: z
            .object({
              maxTokens: z.number().int().positive().optional(),
              maxCostUsd: z.number().nonnegative().optional(),
            })
            .optional(),
          role: z.string().optional(),
        }),
      },
      async (input) => {
        if (!this.deps.onDelegate) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Delegation handler is not configured on this server.' }],
          };
        }
        // External MCP callers can NEVER escalate beyond parent PermissionEngine mode
        const bounded = this.deps.permissions.deriveChildAgentPermissions(input.permissions);
        const outcome = await this.deps.onDelegate({
          task_id: input.task_id,
          parent_task_id: input.parent_task_id,
          target_agent: input.target_agent,
          objective: input.objective,
          task_description: input.objective,
          instructions: input.instructions,
          workspace: input.workspace,
          allowed_paths: input.allowed_paths,
          context_references: input.context_references,
          expected_outputs: input.expected_outputs,
          permissions: bounded.effectiveMode,
          timeout: input.timeout,
          verification_commands: input.verification_commands,
          resource_budget: input.resource_budget,
          role: input.role as DelegateToAgentRequest['role'],
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
        };
      },
    );

    this.server.registerTool(
      'shellgpt_read_file',
      {
        title: 'Read Workspace File',
        description: 'Read a file inside the approved workspace subject to ShellGPT permissions.',
        inputSchema: z.object({
          path: z.string().min(1),
          start_line: z.number().int().positive().optional(),
          end_line: z.number().int().positive().optional(),
        }),
      },
      async ({ path: filePath, start_line, end_line }) => {
        const res = await this.deps.toolkit.readFile(filePath, {
          startLine: start_line,
          endLine: end_line,
          actor: 'mcp-client',
        });
        const safe = sanitizeUntrustedContent(res.content, `workspace:${res.path}`);
        return {
          content: [{ type: 'text', text: safe.sanitized }],
        };
      },
    );

    this.server.registerTool(
      'shellgpt_search_files',
      {
        title: 'Search Workspace Files',
        description: 'Search non-ignored workspace file paths.',
        inputSchema: z.object({
          pattern: z.string().optional(),
        }),
      },
      async ({ pattern }) => {
        const files = this.deps.toolkit.searchFiles(pattern || '');
        return {
          content: [{ type: 'text', text: JSON.stringify(files, null, 2) }],
        };
      },
    );

    this.server.registerTool(
      'shellgpt_git_status',
      {
        title: 'Git Status',
        description: 'Inspect current workspace Git status.',
        inputSchema: z.object({}),
      },
      async () => {
        const st = this.deps.toolkit.gitStatus();
        return {
          content: [{ type: 'text', text: JSON.stringify(st, null, 2) }],
        };
      },
    );

    this.server.registerResource(
      'workspace-status',
      'shellgpt://workspace/status',
      {
        title: 'ShellGPT Workspace Status',
        mimeType: 'application/json',
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            text: JSON.stringify({
              workspaceDir: this.deps.workspaceDir,
              permissionMode: this.deps.permissions.getMode(),
              git: this.deps.toolkit.gitStatus(),
            }),
          },
        ],
      }),
    );

    this.server.registerPrompt(
      'shellgpt-review',
      {
        title: 'ShellGPT Security & Code Review',
        description: 'Generate a structured security and correctness review prompt.',
        argsSchema: z.object({
          target: z.string().min(1),
        }),
      },
      ({ target }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Perform a security, correctness, and test-coverage review for "${target}" within workspace permissions.`,
            },
          },
        ],
      }),
    );
  }

  public getRawServer(): McpServer {
    return this.server;
  }

  public async connect(transport: Transport): Promise<void> {
    await this.server.connect(transport);
  }

  public async serveStdio(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }

  public async close(): Promise<void> {
    await this.server.close();
  }
}

export { InMemoryTransport };
