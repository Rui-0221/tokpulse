import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { parseClaudeFile } from '../src/server/parsers/claude.js';
import { parseCodexFile } from '../src/server/parsers/codex.js';
import { parseDshFile } from '../src/server/parsers/dsh.js';
import { decompressZstdAllFrames } from '../src/server/utils/zstd.js';


function file(name: string, data: unknown[] | Buffer) {
  const fp = path.join(fs.mkdtempSync(path.join(os.tmpdir(),'tokpulse-log-')), name);
  fs.writeFileSync(fp, Buffer.isBuffer(data) ? data : data.map(x=>JSON.stringify(x)).join('\n'));
  return fp;
}
const time = '2026-01-01T00:00:00Z';

it('reads valid lines after malformed data and an oversized sparse prefix, including split UTF-8', () => {
  const fp = file('big.jsonl', []);
  const fd = fs.openSync(fp,'r+');
  fs.writeSync(fd, '\nnull\n{"type":"user","message":{"content":"修复报表"}}\n' +
    JSON.stringify({message:{model:'claude-sonnet-4-5',usage:{input_tokens:10}}}), 128*1024*1024-38);
  fs.closeSync(fd);
  expect(parseClaudeFile(fp)[0]?.sessionTitle).toBe('修复报表');
});
it('Claude merges cumulative output before subtracting thinking, keeps native title over the task', () => {
  const chunk = (n:number,thinking:number) => ({type:'assistant', timestamp:time, sessionId:'s',
    message:{id:'m',model:'claude-opus-4-6',usage:{output_tokens:n,output_tokens_details:{thinking_tokens:thinking}}}});
  const fp = file('claude.jsonl', [
    {type:'user',sessionId:'s',message:{content:'first'}},chunk(100,0),chunk(120,90),
    {type:'custom-title',sessionId:'s',customTitle:'  优化\u0000  图表 '},
  ]);
  const calls = parseClaudeFile(fp);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.tokens).toMatchObject({output:30, reasoning:90});
  expect(calls[0]?.sessionTitle).toBe('优化 图表');
});
it('Codex skips scaffolding, retains authoritative record model, separates reset cycles and drops replay', () => {
  const count = (input_tokens:number) => ({type:'event_msg',payload:{type:'token_count',info:{
    total_token_usage:{input_tokens,output_tokens:1}}}});
  const fp = file('codex.jsonl', [
    {type:'session_meta',payload:{id:'s',cwd:'/work/ocean',forked_from_id:'p',timestamp:time}},
    {type:'event_msg',timestamp:'2025-12-31T12:00:00Z',payload:{type:'task_started'}},
    {...count(900),timestamp:'2025-12-31T12:01:00Z'},
    {type:'event_msg',timestamp:time,payload:{type:'task_started'}},
    {type:'response_item',payload:{role:'user',content:[{type:'input_text',text:'# AGENTS.md instructions\n<INSTRUCTIONS>skip</INSTRUCTIONS>'}]}},
    {type:'response_item',payload:{role:'user',content:[{type:'input_text',text:'<environment_context>skip</environment_context>\n绘制 海图'}]}},
    {type:'token_usage_record',payload:{model:'gpt-5.4',response_id:'r',usage:{input_tokens:25,output_tokens:1}}},
    count(25),count(25),count(40),count(10),count(40),
  ]);
  const calls = parseCodexFile(fp);
  expect(calls.map(m=>m.tokens.input)).toEqual([25,15,10,30]);
  expect(calls[0]).toMatchObject({modelId:'gpt-5.4',workspaceLabel:'ocean',sessionTitle:'绘制 海图'});
  expect(new Set(calls.map(m=>m.dedupKey)).size).toBe(4);
});
it('DSH excludes end-seed replay and uses final settlement once per retry, with the native title', () => {
  const step = (id:string, inputTokens:number, type='assistant/message') => ({
    type, time, data:{turn:1,step:1,message:{id},usage:{inputTokens}}
  });
  const rows = [{type:'session',isSeeded:true},step('old',999),{type:'session/end-seed'},
    {type:'user/message',data:{content:'first'}},step('new',2,'assistant/attempt'),step('new',4),
    {type:'llm/retry-started',data:{turn:1,step:1}},step('retry',8),{type:'session/title',data:{title:'分析耗时'}}];
  const fp = file('session.v4.jsonl.zstd',Buffer.concat(rows.map(o=>zstdCompressSync(Buffer.from(JSON.stringify(o)+'\n')))));
  const calls = parseDshFile(fp);
  expect(calls.map(m=>m.tokens.input)).toEqual([4,8]);
  expect(calls[0]?.sessionTitle).toBe('分析耗时');
});
it('Zstd accepts a skippable head and reports incomplete trailing headers with a bounded decoder', () => {
  const head = Buffer.from([0x50,0x2a,0x4d,0x18,0,0,0,0]);
  const compressed = zstdCompressSync(Buffer.from('hello'));
  const data = Buffer.concat([head, compressed, Buffer.from([1])]);
  expect(decompressZstdAllFrames(data)).toMatchObject({frames:1,truncated:true});
  expect(() => decompressZstdAllFrames(data, 4)).toThrow();
  const rec = {type:'token_usage_record',payload:{usage:{input_tokens:42}}};
  expect(parseCodexFile(file('a.jsonl.zst', Buffer.concat([head,zstdCompressSync(Buffer.from(JSON.stringify(rec)))])))).toHaveLength(1);
});

it('Codex uses the explicit subagent boundary and local task name, preserving the first child usage', () => {
  const fp = file('sub.jsonl', [
    {type:'session_meta',payload:{id:'c',forked_from_id:'p',agent_path:'/root/check_layout',subagent_history_start_ordinal:3}},
    {type:'event_msg',payload:{type:'task_started'}},
    {type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:10}}}},
    {type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:10}}}},
  ]);
  const calls = parseCodexFile(fp);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.sessionTitle).toBe('子任务 · check layout');
});

it('does not skip records on standalone subagent logs with a trailing ordinal', () => {
  const fp = file('solo.jsonl',[
    {type:'session_meta',payload:{id:'c',subagent_history_start_ordinal:3}},
    {type:'event_msg',payload:{type:'task_started'}},
    {type:'token_usage_record',payload:{thread_id:'c',usage:{input_tokens:99}}}
  ]);
  expect(parseCodexFile(fp)[0]?.tokens.input).toBe(99);
});
