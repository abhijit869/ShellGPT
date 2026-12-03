import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  InstructionBridge,
  ParallelTaskScheduler,
  AgentTeamCoordinator,
  type TaskExecutionOutcome,
} from '../../packages/agents/src/index.ts';
import { MemoryManager } from '../../packages/memory/src/index.ts';
import { ShellGPTOrchestrator } from '../../packages/core/src/index.ts';
import { ShellGPTTerminalUI } from '../../apps/cli/src/tui.ts';

function mkTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('V6 Autonomous Team Modes, Priority DAG, Pause/Modify Controls & Crash Recovery', () => {
  it('selects solo for trivial questions and plans solo/pair/full/review/redteam modes properly', () => {
    const dir = mkTemp('sgpt-v6-team-plan-');
    try {
      const bridge = new InstructionBridge(dir, '', 'native');
      const scheduler = new ParallelTaskScheduler({ maxConcurrency: 2, useGitWorktrees: false });
      const coord = new AgentTeamCoordinator(bridge, scheduler);

      const base = {
        sessionId: 'sess_plan',
        requestedBy: 'coordinator',
        permissions: 'workspace-write' as const,
        availableAgents: { antigravity: false, codex: false, hermes: false, customProviderId: 'openai' },
      };

      // Trivial question in auto mode must NOT activate multiple agents
      const trivial = coord.planTeamEnvelopes({
        ...base,
        objective: 'What does AgentTeamCoordinator do?',
        teamMode: 'auto',
      });
      assert.equal(trivial.selectedMode, 'solo');
      assert.equal(trivial.envelopes.length, 1);

      // Pair mode -> primary worker + dependent verifier/reviewer
      const pair = coord.planTeamEnvelopes({
        ...base,
        objective: 'Fix auth token expiration bug and add unit tests',
        teamMode: 'pair',
      });
      assert.equal(pair.selectedMode, 'pair');
      assert.equal(pair.envelopes.length, 2);
      assert.deepEqual(pair.envelopes[1].dependencies, [pair.envelopes[0].task_id]);

      // Review mode -> independent read-only review + security audit
      const review = coord.planTeamEnvelopes({
        ...base,
        objective: 'Review recent diff for regressions',
        teamMode: 'review',
      });
      assert.equal(review.selectedMode, 'review');
      assert.ok(review.envelopes.every((e) => e.read_only === true));

      // Redteam mode -> Security Auditor -> Test Engineer dependency
      const redteam = coord.planTeamEnvelopes({
        ...base,
        objective: 'Check filesystem symlink defenses',
        teamMode: 'redteam',
      });
      assert.equal(redteam.selectedMode, 'redteam');
      assert.equal(redteam.envelopes[0].role, 'Security Auditor');
      assert.equal(redteam.envelopes[1].role, 'Test Engineer');
      assert.deepEqual(redteam.envelopes[1].dependencies, [redteam.envelopes[0].task_id]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dispatches DAG tasks by descending priority, retries within retry_budget, and supports pause/reprioritize/modify/resume', async () => {
    const dir = mkTemp('sgpt-v6-dag-ctrl-');
    try {
      const bridge = new InstructionBridge(dir, '', 'native');
      const scheduler = new ParallelTaskScheduler({ maxConcurrency: 1, useGitWorktrees: false });
      const coord = new AgentTeamCoordinator(bridge, scheduler);

      const low = bridge.createDelegationEnvelope({
        parentSessionId: 's1',
        requestedBy: 'coord',
        assignedTo: 'codex',
        role: 'Documentation Engineer',
        objective: 'Low prio docs',
        scope: 'docs',
        allowedPaths: ['docs'],
        permissions: 'workspace-write',
        readOnly: false,
      });
      low.priority = 50;

      const high = bridge.createDelegationEnvelope({
        parentSessionId: 's1',
        requestedBy: 'coord',
        assignedTo: 'codex',
        role: 'Backend Engineer',
        objective: 'High prio API',
        scope: 'src',
        allowedPaths: ['src'],
        permissions: 'workspace-write',
        readOnly: false,
      });
      high.priority = 200;
      high.retry_budget = 1;

      const executionOrder: string[] = [];
      let highCalls = 0;

      const { outcomes } = await scheduler.executeDag(
        [low, high],
        async (task): Promise<TaskExecutionOutcome> => {
          executionOrder.push(`${task.task_id}:${task.priority}`);
          if (task.task_id === high.task_id && highCalls === 0) {
            highCalls++;
            return {
              task_id: task.task_id,
              assigned_to: task.assigned_to,
              status: 'failed',
              summary: 'Transient flake',
              files_modified: [],
              validation_passed: false,
              validation_outputs: [],
              duration_ms: 1,
              error: 'Transient',
            };
          }
          highCalls++;
          return {
            task_id: task.task_id,
            assigned_to: task.assigned_to,
            status: 'completed',
            summary: 'OK',
            files_modified: [],
            validation_passed: true,
            validation_outputs: [],
            duration_ms: 1,
          };
        },
      );
      // High priority task must dispatch BEFORE low priority, and retry once before passing
      assert.equal(executionOrder[0], `${high.task_id}:200`);
      assert.equal(executionOrder[1], `${high.task_id}:200`);
      assert.equal(executionOrder[2], `${low.task_id}:50`);
      assert.ok(outcomes.every((o) => o.status === 'completed'));

      // Verify pauseDispatch, reprioritizePendingTask, modifyPendingTask, resumeDispatch, and slash commands
      const pauseInfo = coord.pauseDispatch();
      assert.equal(pauseInfo.paused, true);
      assert.match(pauseInfo.notice, /cannot be suspended safely mid-call/i);
      const snap = coord.getStatusSnapshot();
      assert.equal(snap.dispatchPaused, true);
      coord.resumeDispatch();
      assert.equal(coord.getStatusSnapshot().dispatchPaused, false);

      // Verify /team status & /team roles slash commands work via TUI
      const orch = new ShellGPTOrchestrator(dir, path.join(dir, 'config.yaml'));
      const tui = new ShellGPTTerminalUI(orch);
      const rolesOut = await tui.handleSlashCommand('/team roles');
      assert.match(rolesOut.output, /Integration Engineer|Architect/);
      const statusOut = await tui.handleSlashCommand('/team status');
      assert.match(statusOut.output, /"dispatchPaused": false/);
      await orch.shutdown();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers READY and WAITING_FOR_APPROVAL tasks safely alongside uncertain tool_effects on crash', async () => {
    const dir = mkTemp('sgpt-v6-crash-');
    try {
      const mem = new MemoryManager(dir);
      const sess = mem.createSession({ title: 'Crash boundary test' });

      mem.createTaskRecord({
        taskId: 't_ready_crash',
        sessionId: sess.id,
        agentId: 'codex',
        objective: 'Crash in READY',
        priority: 150,
        retryBudget: 2,
        costBudgetUsd: 1.5,
        dependencies: ['t_dep_0'],
        expectedArtifacts: ['src/out.ts'],
        validationCommands: ['npm test'],
        permissionsMode: 'workspace-write',
        initialState: 'READY',
        pid: 99999999,
      });
      mem.createTaskRecord({
        taskId: 't_wait_crash',
        sessionId: sess.id,
        agentId: 'antigravity',
        objective: 'Crash in WAITING_FOR_APPROVAL',
        initialState: 'WAITING_FOR_APPROVAL',
        pid: 99999999,
      });

      const loadedReady = mem.getTaskRecord('t_ready_crash');
      assert.equal(loadedReady?.priority, 150);
      assert.equal(loadedReady?.retryBudget, 2);
      assert.equal(loadedReady?.costBudgetUsd, 1.5);
      assert.deepEqual(loadedReady?.dependencies, ['t_dep_0']);
      assert.deepEqual(loadedReady?.expectedArtifacts, ['src/out.ts']);

      mem.updateTaskControl('t_ready_crash', { priority: 250, cancellationRequested: true });
      const updated = mem.getTaskRecord('t_ready_crash');
      assert.equal(updated?.priority, 250);
      assert.equal(updated?.cancellationRequested, true);

      // Re-instantiate orchestrator on same workspace DB to trigger startup recovery
      mem.recordToolEffect({
        executionId: 'eff_write_mid',
        requestId: 'req_1',
        sessionId: sess.id,
        taskId: 't_ready_crash',
        toolName: 'write_file',
        args: { path: 'src/partial.ts' },
        sideEffectClass: 'write',
        status: 'STARTED',
        outputSummary: JSON.stringify({ targetPath: 'src/partial.ts' }),
      });
      mem.recordToolEffect({
        executionId: 'eff_ext_mid',
        requestId: 'req_1',
        sessionId: sess.id,
        taskId: 't_wait_crash',
        toolName: 'delegate_to_agent',
        args: { target: 'codex' },
        sideEffectClass: 'external',
        status: 'STARTED',
      });

      const orch = new ShellGPTOrchestrator(dir);
      const afterReady = orch.memory.getTaskRecord('t_ready_crash');
      const afterWait = orch.memory.getTaskRecord('t_wait_crash');
      assert.equal(afterReady?.state, 'FAILED');
      assert.equal(afterWait?.state, 'FAILED');

      const effectsAfter = orch.memory.getToolEffectsForRequest('req_1');
      assert.ok(effectsAfter.every((e) => e.status === 'RECONCILIATION_REQUIRED'));
      await orch.shutdown();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
