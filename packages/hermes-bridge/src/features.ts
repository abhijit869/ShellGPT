import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { z } from 'zod';

export type ToolsetProfileName = 'minimal' | 'read-only' | 'coding' | 'full' | 'rea-forensics';

export interface ToolsetDefinition {
  name: ToolsetProfileName;
  description: string;
  tools: string[];
}

export const BUILTIN_TOOLSETS: Record<ToolsetProfileName, ToolsetDefinition> = {
  minimal: {
    name: 'minimal',
    description: 'Read-only file and repository inspection only.',
    tools: ['read_file', 'search_files', 'list_directory', 'git_status'],
  },
  'read-only': {
    name: 'read-only',
    description: 'Full repository read, search, symbol, and git diff inspection without mutations.',
    tools: [
      'read_file',
      'glob_files',
      'grep_content',
      'search_files',
      'search_content',
      'list_directory',
      'git_status',
      'git_diff',
      'lsp_symbols',
    ],
  },
  coding: {
    name: 'coding',
    description: 'Read, edit, test, and git workflow tools without external web/MCP side effects.',
    tools: [
      'read_file',
      'write_file',
      'edit_file',
      'multi_edit',
      'delete_file',
      'notebook_edit',
      'glob_files',
      'grep_content',
      'search_files',
      'search_content',
      'list_directory',
      'run_command',
      'git_status',
      'git_diff',
      'todo_write',
      'lsp_symbols',
      'run_tests',
    ],
  },
  full: {
    name: 'full',
    description: 'All native tools including delegation, web_fetch, and approved MCP tools.',
    tools: [
      'delegate_to_agent',
      'read_file',
      'write_file',
      'edit_file',
      'multi_edit',
      'delete_file',
      'notebook_edit',
      'glob_files',
      'grep_content',
      'search_files',
      'search_content',
      'list_directory',
      'run_command',
      'git_status',
      'git_diff',
      'web_fetch',
      'todo_write',
      'lsp_symbols',
      'mcp_call_tool',
      'run_tests',
    ],
  },
  'rea-forensics': {
    name: 'rea-forensics',
    description: 'Read-only inspection plus authorized REA MCP reverse-engineering tools.',
    tools: [
      'read_file',
      'glob_files',
      'grep_content',
      'search_files',
      'list_directory',
      'git_status',
      'mcp_call_tool',
    ],
  },
};

export interface ScheduledTaskEntry {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  approved: boolean;
  createdAt: string;
  lastRunAt?: string;
}

const ScheduledTaskSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  cron: z.string().min(5),
  prompt: z.string().min(1),
  enabled: z.boolean().default(false),
  approved: z.boolean().default(false),
  createdAt: z.string(),
  lastRunAt: z.string().optional(),
});

/**
 * Manages user-approved scheduled tasks. Disabled by default until explicitly created,
 * approved, and enabled by the user. Never runs background jobs automatically.
 */
export class ScheduleManager {
  private readonly filePath: string;

  constructor(workspaceDir: string) {
    this.filePath = path.join(path.resolve(workspaceDir), '.shellgpt', 'schedules.json');
  }

  public listTasks(): ScheduledTaskEntry[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      if (fs.lstatSync(this.filePath).isSymbolicLink()) return [];
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return z.array(ScheduledTaskSchema).parse(raw);
    } catch {
      return [];
    }
  }

  private save(tasks: ScheduledTaskEntry[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, JSON.stringify(tasks, null, 2) + '\n', { mode: 0o600 });
  }

  public createTask(params: { name: string; cron: string; prompt: string }): ScheduledTaskEntry {
    const tasks = this.listTasks();
    const entry: ScheduledTaskEntry = {
      id: `sched_${crypto.randomUUID().slice(0, 8)}`,
      name: params.name.trim(),
      cron: params.cron.trim(),
      prompt: params.prompt.trim(),
      enabled: false,
      approved: false,
      createdAt: new Date().toISOString(),
    };
    tasks.push(entry);
    this.save(tasks);
    return entry;
  }

  public approveAndEnable(id: string): boolean {
    const tasks = this.listTasks();
    const target = tasks.find((t) => t.id === id);
    if (!target) return false;
    target.approved = true;
    target.enabled = true;
    this.save(tasks);
    return true;
  }

  public disable(id: string): boolean {
    const tasks = this.listTasks();
    const target = tasks.find((t) => t.id === id);
    if (!target) return false;
    target.enabled = false;
    this.save(tasks);
    return true;
  }
}

export interface MessagingGatewayConfig {
  id: string;
  platform: 'slack' | 'discord' | 'telegram' | 'webhook';
  enabled: boolean;
  approved: boolean;
  endpointOrSecretRef: string;
  createdAt: string;
}

const GatewaySchema = z.object({
  id: z.string(),
  platform: z.enum(['slack', 'discord', 'telegram', 'webhook']),
  enabled: z.boolean().default(false),
  approved: z.boolean().default(false),
  endpointOrSecretRef: z.string().min(1),
  createdAt: z.string(),
});

/**
 * Optional messaging gateway configuration registry. Disabled by default and never binds
 * unauthenticated network listeners.
 */
export class MessagingGatewayRegistry {
  private readonly filePath: string;

  constructor(workspaceDir: string) {
    this.filePath = path.join(path.resolve(workspaceDir), '.shellgpt', 'messaging-gateways.json');
  }

  public listGateways(): MessagingGatewayConfig[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      if (fs.lstatSync(this.filePath).isSymbolicLink()) return [];
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return z.array(GatewaySchema).parse(raw);
    } catch {
      return [];
    }
  }

  private save(items: MessagingGatewayConfig[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, JSON.stringify(items, null, 2) + '\n', { mode: 0o600 });
  }

  public registerGateway(params: {
    platform: MessagingGatewayConfig['platform'];
    endpointOrSecretRef: string;
  }): MessagingGatewayConfig {
    const list = this.listGateways();
    const item: MessagingGatewayConfig = {
      id: `gw_${crypto.randomUUID().slice(0, 8)}`,
      platform: params.platform,
      enabled: false,
      approved: false,
      endpointOrSecretRef: params.endpointOrSecretRef.trim(),
      createdAt: new Date().toISOString(),
    };
    list.push(item);
    this.save(list);
    return item;
  }
}
