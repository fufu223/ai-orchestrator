import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('a fresh session can locate and continue the interrupted task under its original ID', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ao-continue-'));
  t.after(() => rmSync(root, {recursive:true, force:true, maxRetries:3}));
  const trees = ['first', 'second'].map(name => {
    const tree = join(root, name);
    mkdirSync(tree);
    execFileSync('git', ['-C', tree, 'init', '-b', 'main']);
    execFileSync('git', ['-C', tree, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture']);
    return tree;
  });
  async function connect() {
    const client = new Client({name:'continuation-test', version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath, args:[fileURLToPath(new URL('../dist/server.js', import.meta.url))], env:{AI_ORCHESTRATOR_HOME:join(root,'state')}}));
    return {close:()=>client.close(), async call(name, args) {
      const response = await client.callTool({name, arguments:args});
      assert.ok(!response.isError, JSON.stringify(response.content));
      return JSON.parse(response.content[0].text);
    }};
  }
  const first = await connect();
  const submit = (tree, key) => first.call('submit_task', {worktree:tree, idempotency_key:key, title:'Review output', goal:'Check the published output'});
  let original;
  try {
    original = await submit(trees[0], 'first');
    assert.equal(original.status,'blocked');
    await submit(trees[1], 'second');
  } finally { await first.close(); }
  const next = await connect();
  try {
    const search = () => next.call('find_tasks',{worktree:trees[0], query:'published'});
    assert.deepEqual((await search()).candidates.map(t=>t.task_id),[original.task_id]);
    const result = await next.call('continue_task',{task_id:original.task_id});
    assert.equal(result.task_id,original.task_id);
    assert.equal(result.status,'blocked');
    assert.equal(result.blocker.code,'configuration_required');
    assert.deepEqual((await search()).candidates.map(t=>t.task_id),[original.task_id]);
  } finally { await next.close(); }
});
