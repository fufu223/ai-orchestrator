import { homedir } from 'node:os';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import * as schema from './contract.js';
import { openStore } from './database.js';
import { delegateModel } from './delegation.js';
import { Fault, guard } from './protection.js';
import { configuredSecrets, listCatalog } from './catalog.js';
import { createTask, recordProgress, resumeTask } from './tasks.js';

const dir = process.env.AI_ORCHESTRATOR_HOME || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'ai-orchestrator');
const tools = [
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
      switch (params.name) {
        case 'create_task': result = createTask(db, parse(schema.create)); break;
        case 'record_progress': result = recordProgress(db, parse(schema.progress)); break;
        case 'delegate_model': result = await delegateModel(db, dir, parse(schema.delegate)); break;
        case 'resume_task': result = resumeTask(db, schema.resume.parse(params.arguments).task_id); break;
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
}

main().catch(() => { process.stderr.write('AI Orchestrator startup failed. Check Node 24 and local storage.\n'); process.exitCode = 1; });
