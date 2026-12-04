import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import * as schema from './contract.js';
import { openStore } from './database.js';
import { delegateModel } from './delegation.js';
import { Fault, guard } from './protection.js';
import { configHome, configuredSecrets, listCatalog } from './catalog.js';
import { createTask, resumeTask } from './tasks.js';
import { continueTask, recordContinuationProgress } from './continuation.js';
import { findTasks } from './discovery.js';
import { startWorkflow } from './workflow.js';
import { automationView, resolveTask, submitTask } from './automation.js';
import { startWebServer, type WebServer } from './web/server.js';

const dir = configHome();
const tools = [
  ['submit_task', 'Use for natural-language requests to implement a feature, fix a bug, investigate a project issue, add tests, or produce project documentation. Submit the user’s goal, constraints, and acceptance criteria once. The orchestrator chooses the roles and its worker executes the task. Use read_only for investigation and workspace_write only when the user requests changes. Report the task ID and actual status, including any missing configuration.', schema.submit],
  ['find_tasks', 'Find existing tasks by absolute worktree and optional literal substring. Use the existing task ID to continue.', schema.find],
  ['continue_task', 'Inspect the next action for an existing task ID. Use resume only when explicitly requested after fixing a blocker. Use take_over_local to handle a failed patch in its checkout. Unknown calls require separate, call-specific human authorization.', schema.continuation],
  ['resolve_task', 'Resume after resolving configuration, expedite a safely retryable call with retry_now, or authorize a single retry for the exact unknown call. For retry obtain explicit human consent for RETRY <call_id>. Never invent consent.', schema.resolve],
  ['start_workflow', 'Split a project task into selected role stages in execution order. Pins provider/model assignments from local config.json plus optional per-task overrides. Resume for the current step and hand off relevant facts from prior results. Record actual test execution for run_tests.', schema.workflow],
  ['create_task', 'Create a local task and first step atomically. Reuse the same key if the response is lost.', schema.create],
  ['record_progress', 'Record local evidence or decisions with a stable event key. Only complete_local or follow_up can create a next step.', schema.progress],
  ['delegate_model', 'Use the role default unless the user selects a model or provider. Read orchestrator://models to see configured choices. Evidence requires project approval. For unknown calls obtain explicit human consent for RETRY <call_id> before passing user_authorization and retry_of_call_id. Never invent consent.', schema.delegate],
  ['resume_task', 'Read task evidence, external opinions, unknown calls, pending steps and worktree drift without issuing a model request.', schema.resume]
] as const;

async function main() {
  const db = openStore(dir);
  const server = new Server({ name: 'ai-orchestrator', version: '1.0.0' }, { capabilities: { tools: {}, resources: {} } });
  const resource = { uri: 'orchestrator://models', name: 'Configured providers, models and defaults', mimeType: 'application/json' };
  server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [resource] }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    if (params.uri !== resource.uri) throw new McpError(ErrorCode.InvalidParams, 'Unknown resource.');
    return { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: JSON.stringify(listCatalog(dir)) }] };
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(([name, description, spec]) => ({ name, description,
    inputSchema: z.toJSONSchema(spec, { io: 'input', target: 'draft-7' }) as Tool['inputSchema'] })) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      function parse<S extends z.ZodType>(spec: S): z.output<S> {
        const input = spec.parse(params.arguments);
        guard(input, 'input', configuredSecrets(dir));
        return input;
      }
      let result;
      function manual(task: string) {
        if (automationView(db, task)) throw new Fault('automation_managed', 'Use resume_task or resolve_task for automatic tasks.');
      }
      switch (params.name) {
        case 'continue_task': result = continueTask(db, parse(schema.continuation)); break;
        case 'find_tasks': result = findTasks(db, parse(schema.find)); break;
        case 'submit_task': result = submitTask(db, dir, parse(schema.submit)); break;
        case 'resolve_task': result = resolveTask(db, parse(schema.resolve)); break;
        case 'start_workflow': result = startWorkflow(db, dir, parse(schema.workflow)); break;
        case 'create_task': result = createTask(db, parse(schema.create)); break;
        case 'record_progress': {
          result = recordContinuationProgress(db, parse(schema.progress)); break;
        }
        case 'delegate_model': {
          const input = parse(schema.delegate); manual(input.task_id); result = await delegateModel(db, dir, input); break;
        }
        case 'resume_task': {
          const { task_id } = schema.resume.parse(params.arguments);
          const data = resumeTask(db, task_id);
          const automatic = automationView(db, task_id);
          result = automatic ? { ...data, automatic } : data;
          break;
        }
        default: throw new Fault('unknown_tool', 'Unknown tool name.');
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (err) {
      const fault = err instanceof Fault ? err : err instanceof z.ZodError
        ? new Fault('invalid_input', 'Check the tool input schema.', err.issues[0]?.path.join('.'))
        : new Fault('internal_error', 'Operation failed. Check storage and retry using the original key.');
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: fault.code, message: fault.message, field: fault.field, rule: fault.rule }) }] };
    }
  });
  await server.connect(new StdioServerTransport());
  if (process.env.AI_ORCHESTRATOR_WEB === '1') {
    const rawPort = process.env.AI_ORCHESTRATOR_WEB_PORT;
    const port = rawPort === undefined || rawPort.trim() === '' ? 8787 : Number(rawPort);
    const chosen = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 8787;
    try {
      const monitor: WebServer = await startWebServer(db, dir, {
        port: chosen,
        log: message => process.stderr.write(`${message}\n`)
      });
      process.stderr.write(`AI Orchestrator monitor: ${monitor.url}\n`);
      server.onclose = () => { void monitor.close(); };
    } catch (error) {
      // MCP STDIO is the primary transport: a busy monitor port must not interrupt it.
      process.stderr.write(`AI Orchestrator monitor unavailable: ${(error as Error).message}\n`);
    }
  }
}

main().catch(() => { process.stderr.write('AI Orchestrator startup failed. Check Node 24 and local storage.\n'); process.exitCode = 1; });
