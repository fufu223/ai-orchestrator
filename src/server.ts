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
import { workerStatus } from './worker-status.js';
import { startWebServer, type WebServer } from './web/server.js';

const dir = configHome();
const tools = [
  ['submit_task', '提交一次实现、修复、排查、测试或文档请求。若在续办已有任务，先查找任务并沿用原任务号，失败或阻塞时检查原因，避免更换提交键反复建任务。仅在用户明确要求独立新建时设 new_run=true。选择只读或可写模式，并报告任务号、实际状态和具体原因。', schema.submit],
  ['find_tasks', '按绝对工作树路径和标题或目标中的字面关键词查找任务。续办时沿用找到的任务号。', schema.find],
  ['continue_task', '检查已有任务的下一步。修复阻塞条件后再恢复；本地补丁失败时接手记录的检出目录。未知调用不得擅自重发。', schema.continuation],
  ['resolve_task', '配置或修复阻塞项后恢复任务；安全的瞬时失败可立即重试。对状态未知的调用，只有获得该调用编号对应的明确授权后才能重试。', schema.resolve],
  ['start_workflow', '仅在用户明确要求创建分阶段工作流时使用。按执行顺序选择阶段，必要时指定本地模型绑定。续办时沿用原任务号，并记录本地测试命令、退出码和结果。', schema.workflow],
  ['create_task', '创建本地手动任务和第一步。响应丢失时使用相同幂等键重试。自动任务请使用 submit_task。', schema.create],
  ['record_progress', '记录本地证据或决定。只有完成本地步骤或明确的后续步骤时才推进任务。', schema.progress],
  ['delegate_model', '默认使用已配置角色模型。通过 orchestrator://models 查看供应商、模型和默认设置。发送项目证据需要项目授权。重试状态未知的调用时必须获取用户针对具体调用编号的明确授权 RETRY <call_id>，并沿用原调用输入。', schema.delegate],
  ['resume_task', '读取任务证据、模型结果、未知调用、待办步骤和工作树变化，不会发起模型请求。', schema.resume]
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
        case 'submit_task': {
          const submitted = submitTask(db, dir, parse(schema.submit));
          const worker = workerStatus(db);
          result = { ...submitted, worker: { state: worker.state, online: worker.online, last_seen: worker.last_seen },
            ...(submitted.status === 'queued' && !worker.online ? {
              notice: '任务已保存。尚未检测到处理此队列的 Worker。请在 Web「环境检查」查看启动命令，或在 AI Orchestrator 目录用 Node 24 运行 npm run worker。启动后会处理原任务，无需重新提交。'
            } : {}) };
          break;
        }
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
