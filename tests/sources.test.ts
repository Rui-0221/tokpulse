import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { scanAllLocalAgents } from '../src/server/scanner.js';
import { aggregateDashboard } from '../src/server/aggregator.js';
import { parseOpenCodeSqlite } from '../src/server/parsers/opencode.js';
import { parseAntigravityDb } from '../src/server/parsers/antigravity.js';
import { parseClineFamilyFile, parseGeminiFile, parseCopilotSessionDb, parseCopilotOtelFile, parseGenericAgentJsonl } from '../src/server/parsers/additional.js';
import { parseTimestampMs, normalizeWorkspace } from '../src/server/utils/paths.js';
import { cleanTitle } from '../src/server/utils/title.js';

function fixture() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(),'tokpulse-home-'));
  vi.stubEnv('TOKPULSE_CONFIG_DIR',path.join(homeDir,'cache'));
  return {homeDir, dest: (name:string) => {
    const fp = path.join(homeDir,name);
    fs.mkdirSync(path.dirname(fp),{recursive:true});
    return fp;
  }};
}
afterEach(() => vi.unstubAllEnvs());

it('keeps fork identity, ignores replayed tasks, updates native index even on warm scans, caches only a brief title', () => {
  const {homeDir,dest} = fixture();
  const index = dest('.codex/session_index.jsonl');
  const rows = [
    {type:'session_meta',payload:{id:'child',cwd:'/new',forked_from_id:'parent',timestamp:'2026-01-02T00:00:00Z'}},
    {type:'session_meta',payload:{id:'parent',cwd:'/old'}},
    {type:'event_msg',payload:{type:'task_started',started_at:1767225600}},
    {type:'event_msg',payload:{type:'user_message',message:'old task'}},
    {type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:987}}}},
    {type:'event_msg',payload:{type:'task_started',started_at:1767312000}},
    {type:'event_msg',payload:{type:'user_message',message:'新的任务'.repeat(90)+'PRIVATE_TAIL'}},
    {type:'token_usage_record',payload:{thread_id:'child',usage:{input_tokens:12}}},
  ];
  fs.writeFileSync(dest('.codex/sessions/child.jsonl'), rows.map(r=>JSON.stringify(r)).join('\n'));
  const a = scanAllLocalAgents({homeDir});
  expect(a.messages).toHaveLength(1);
  expect(a.messages[0]).toMatchObject({sessionId:'child',workspaceLabel:'new',tokens:{input:12}});
  expect(a.messages[0]?.sessionTitle).toMatch(/^新的任务.*…$/);
  fs.writeFileSync(index,JSON.stringify({id:'child',thread_name:'本机标题'}));
  const b = scanAllLocalAgents({homeDir});
  expect(b.cacheHitFiles).toBe(1);
  expect(aggregateDashboard(b).sessions[0]?.sessionTitle).toBe('本机标题');
  const cache = fs.readFileSync(dest('cache/scan-cache-v1.json'),'utf8');
  expect(cache).not.toContain('PRIVATE_TAIL');
  expect(JSON.parse(cache).version).toBeGreaterThan(2);
});
it('reparses OpenCode WAL-only changes, supports optional fields and skips malformed rows', () => {
  const {homeDir,dest} = fixture();
  const fp = dest('.local/share/opencode/opencode.db');
  const db = new DatabaseSync(fp);
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE session(id TEXT,title TEXT,directory TEXT); INSERT INTO session VALUES ('s','核对费用','/code/a'); CREATE TABLE message(id TEXT,session_id TEXT,data TEXT); INSERT INTO message VALUES ('bad','s','null')");
    const write = (id:string) => db.prepare('INSERT INTO message VALUES (?,?,?)').run(id,'s',JSON.stringify({
      role:'assistant',modelID:'gpt-5',tokens:{input:5},time:{created:1767225600000}
    }));
    write('a');
    const first = scanAllLocalAgents({homeDir});
    expect(first.messages[0]).toMatchObject({sessionTitle:'核对费用',workspaceLabel:'a'});
    const mtime = fs.statSync(fp).mtimeMs;
    write('b');
    expect(fs.statSync(fp).mtimeMs).toBe(mtime);
    const next = scanAllLocalAgents({homeDir});
    expect(next.messages).toHaveLength(2);
    expect(next.reparsedFiles).toBe(1);
  } finally { db.close(); }
  expect(parseOpenCodeSqlite(fp)).toHaveLength(2);
});
it('decodes only Antigravity user step text or the native subtask title, on IDE and CLI', () => {
  const {dest} = fixture();
  const fp = dest('dialog.db');
  function str(n:number,v:Buffer|string) {
    const b=Buffer.from(v);
    return Buffer.concat([Buffer.from(n<16?[n*8+2,b.length]:[n*8+2,1,b.length]),b]);
  }
  const db = new DatabaseSync(fp);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER,data BLOB); CREATE TABLE steps(idx INTEGER,step_type INTEGER,step_payload BLOB); CREATE TABLE trajectory_metadata_blob(data BLOB)');
    db.prepare('INSERT INTO gen_metadata VALUES(1,?)').run(str(1,Buffer.concat([str(4,Buffer.from([16,5])),str(19,'gemini-4-neon')])));
    db.prepare('INSERT INTO steps VALUES(1,14,?)').run(str(19,str(2,'绘制曲线')));
    expect(parseAntigravityDb(fp,'antigravity-cli')[0]?.sessionTitle).toBe('绘制曲线');
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES(?)').run(Buffer.concat([str(1,str(1,'file:///C:/repo')),str(8,str(2,'检查配色'))]));
    expect(parseAntigravityDb(fp,'antigravity')[0]).toMatchObject({sessionTitle:'检查配色',workspaceLabel:'repo'});
  } finally { db.close(); }
});
it('rejects system text, tool content and unrecognizable IDs, bounds user fallback by code point', () => {
  for (const value of ['<system-reminder>hidden</system-reminder>',[{type:'tool_result',text:'private'}],
    'api_key=not-a-real-key', '01a26e3e-e221-7642-bb4e-a25411223344']) expect(cleanTitle(value)).toBeUndefined();
  expect(Array.from(cleanTitle('内容😀'.repeat(100))!)).toHaveLength(72);
});

it('Gemini charges tool prompts as input, clamps inclusive cache, keeps per-session summaries and titles', () => {
  const {dest} = fixture();
  const fp = dest('gem.json');
  fs.writeFileSync(fp, JSON.stringify({summary:'审计数据', messages:[
    {type:'user',content:'fallback'}, {type:'gemini',tokens:{input:7,cached:5,output:3,toolUsePromptTokenCount:4}}
  ]}));
  expect(parseGeminiFile(fp)[0]).toMatchObject({sessionTitle:'审计数据',tokens:{input:6,output:3,cacheRead:5}});
  const log = dest('gem.jsonl');
  fs.writeFileSync(log,[
    {type:'user',content:'排查',session_id:'a'}, {session_id:'a',tokens:{input:5,cached:9}},
    {type:'result',session_id:'a',stats:{input_tokens:5}},
    {type:'result',session_id:'b',stats:{input_tokens:12}}
  ].map(o=>JSON.stringify(o)).join('\n'));
  const calls = parseGeminiFile(log);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({sessionTitle:'排查',tokens:{input:0,cacheRead:5}});
  expect(calls[1]?.sessionTitle).toBeUndefined();
});
it.each(['cline','roocode','kilocode'] as const)('%s keeps unpriced calls and respects explicit exclusive totals', client => {
  const fp = fixture().dest('one/ui_messages.json');
  fs.writeFileSync(fp,JSON.stringify([{say:'text',text:'清理表格',cwd:'/repo/demo'},
    {say:'api_req_started',text:JSON.stringify({tokensIn:9,tokensOut:2})},
    {say:'api_req_started',text:JSON.stringify({model:'gpt-5',tokensIn:9,tokensOut:2,cacheReads:5,totalTokens:16})}]));
  const calls = parseClineFamilyFile(fp,client);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({modelId:'unknown',sessionTitle:'清理表格',workspaceLabel:'demo'});
  expect(calls[1]?.tokens.input).toBe(9);
});
it('Copilot usage_json, inclusive OTel reasoning and missing cache telemetry', () => {
  const {dest} = fixture();
  const fp = dest('store.db');
  const db = new DatabaseSync(fp);
  try {
    db.exec('CREATE TABLE turns(id INTEGER, session_id TEXT, usage_json TEXT,model TEXT,title TEXT)');
    db.prepare('INSERT INTO turns VALUES(1,?,?,?,?)').run('x',JSON.stringify({input_tokens:12,cached_input_tokens:5}),'gpt-5','测试');
  } finally { db.close(); }
  expect(parseCopilotSessionDb(fp)[0]).toMatchObject({tokens:{input:7,cacheRead:5},sessionTitle:'测试'});
  const log = dest('otel.jsonl');
  fs.writeFileSync(log,JSON.stringify({attributes:{model:'gpt-5','gen_ai.usage.output_tokens':10,'gen_ai.usage.reasoning_tokens':4}}));
  expect(parseCopilotOtelFile(log)[0]).toMatchObject({tokens:{output:6,reasoning:4}, cacheDataComplete:false});
});
it('does not collapse unrelated Kimi wire.jsonl sessions into one', () => {
  const fp = fixture().dest('sessionA/wire.jsonl');
  fs.writeFileSync(fp,JSON.stringify({model:'kimi-k3',usage:{input:7},title:'计划'}));
  expect(parseGenericAgentJsonl(fp,'kimi')[0]).toMatchObject({sessionId:'sessionA',sessionTitle:'计划'});
});

it('keeps unlabelled usage unpriced and missing cache telemetry out of the denominator', () => {
  const {dest,homeDir} = fixture();
  fs.writeFileSync(dest('.codex/sessions/run.jsonl'), JSON.stringify({type:'token_usage_record',payload:{usage:{input_tokens:100}}}));
  fs.writeFileSync(dest('.gemini/tmp/a/chats/session-x.json'),JSON.stringify({messages:[{type:'gemini',tokens:{input:7}}]}));
  fs.writeFileSync(dest('.dsh/sessions/x/session.jsonl'),JSON.stringify({time:Date.now(),type:'assistant/message',data:{usage:{inputTokens:5}}}));
  const d = aggregateDashboard(scanAllLocalAgents({homeDir}));
  expect(d.summary).toMatchObject({totalTokens:112,totalCostUsd:0,unpricedMessages:3,cacheMetrics:{hitRate:null}});
});
it('links request-only Claude streaming chunks and uses the fuller copy across files', () => {
  const {dest,homeDir} = fixture();
  const record = (id:string | undefined, output_tokens:number) => JSON.stringify({sessionId:'a',requestId:'r',
    message:{id,model:'claude-sonnet-4-5',usage:{output_tokens}}});
  fs.writeFileSync(dest('.claude/projects/a/1.jsonl'),record('id',5));
  fs.writeFileSync(dest('.claude/projects/a/2.jsonl'),record(undefined,1)+'\n'+record('id',43));
  const d=aggregateDashboard(scanAllLocalAgents({homeDir}));
  expect(d.summary).toMatchObject({messageCount:1,totalTokens:43});
});
it('recovers from bad cache records and invalidates a mismatched timezone, including a same-size update', () => {
  const {homeDir,dest} = fixture();
  const fp=dest('.codex/sessions/log.jsonl');
  const save=(input_tokens:number)=>fs.writeFileSync(fp,JSON.stringify({type:'token_usage_record',payload:{usage:{input_tokens}}}));
  save(10);
  scanAllLocalAgents({homeDir});
  const file=dest('cache/scan-cache-v1.json');
  const cache=JSON.parse(fs.readFileSync(file,'utf8'));
  cache.timeZone='Other/Timezone';
  fs.writeFileSync(file,JSON.stringify(cache));
  expect(scanAllLocalAgents({homeDir}).reparsedFiles).toBe(1);
  const broken=JSON.parse(fs.readFileSync(file,'utf8'));
  broken.files[Object.keys(broken.files)[0]].messages=[null];
  fs.writeFileSync(file,JSON.stringify(broken));
  expect(scanAllLocalAgents({homeDir}).reparsedFiles).toBe(1);
  save(20);
  expect(scanAllLocalAgents({homeDir}).messages[0]?.tokens.input).toBe(20);
});

it('does not treat injected context labels as user summaries or normalize invalid dates into March', () => {
  expect(cleanTitle('<codex_internal_context>internal</codex_internal_context>')).toBeUndefined();
  expect(cleanTitle('<recommended_plugins>configuration</recommended_plugins>')).toBeUndefined();
  expect(cleanTitle('<skill>system</skill> 拆解需求')).toBe('拆解需求');
  expect(parseTimestampMs('2026-02-29T06:00:00+08:00')).toBeNull();
  expect(parseTimestampMs('2024-02-29T06:00:00+08:00')).toBe(Date.UTC(2024,1,28,22));
  expect(normalizeWorkspace('/repo/MyProject').key).not.toBe(normalizeWorkspace('/repo/myproject').key);
  expect(normalizeWorkspace('C:/repo/MyProject').key).toBe(normalizeWorkspace('c:/repo/myproject').key);
});
it('detects SHM-only changes, reads WAL without changing database or WAL sizes', () => {
  const {homeDir,dest} = fixture();
  const file = dest('.local/share/opencode/opencode.db');
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode=WAL;CREATE TABLE message (data TEXT)");
    db.prepare("INSERT INTO message VALUES(?)").run(JSON.stringify({id:'x',modelID:'gpt-5',tokens:{input:7}}));
    const signature = () => [file,file+'-wal'].map(p=>[fs.statSync(p).size,fs.statSync(p).mtimeMs]);
    const before = signature();
    expect(scanAllLocalAgents({homeDir}).messages).toHaveLength(1);
    expect(scanAllLocalAgents({homeDir}).cacheHitFiles).toBe(1);
    const when = new Date(2025,0,1);
    fs.utimesSync(file+'-shm',when,when);
    expect(scanAllLocalAgents({homeDir}).reparsedFiles).toBe(1);
    expect(signature()).toEqual(before);
  } finally { db.close(); }
});
