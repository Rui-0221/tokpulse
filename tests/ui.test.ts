import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {it,expect} from 'vitest';
import {CacheEconomicsCard} from '../src/web/components/CacheEconomicsCard.js';
import {BreakdownTable} from '../src/web/components/BreakdownTable.js';
import {TopBar} from '../src/web/components/TopBar.js';
import {SessionsCard} from '../src/web/components/SessionsCard.js';
import {CadenceChart} from '../src/web/components/CadenceChart.js';
import {OceanicHeatmap} from '../src/web/components/OceanicHeatmap.js';
import {formatDeltaPct} from '../src/web/utils/format.js';

it('labels hourly choices, chart, heatmap and retains an exact delta above 999%', () => {
  const hourly = Array.from({length:24},(_,hour)=>({date:'2026-12-13',hour,cacheRead:2,input:1,
    cacheWrite:0,output:1,reasoning:0,totalTokens:4,costUsd:1,cacheHitRate:2/3,messageCount:1,
    byClient:{},messages:1,tokens:4,level:1 as const}));
  expect(render(createElement(TopBar, {days:1} as any))).toContain('>1D<');
  expect(render(createElement(CadenceChart,{timeline:hourly,hourly}))).toContain('00:00');
  expect(render(createElement(OceanicHeatmap,{days:hourly}))).toContain('23:00');
  expect(formatDeltaPct(1030)).toBe('+1030.0%');
});
it('shows escaped readable titles, workspace, original ID and fallback in session rows', () => {
  const item = {sessionTitle:'<示例>',workspaceLabel:'工作区',client:'codex',models:[],tokens:{cacheRead:0},
    totalTokens:3,costUsd:0,lastSeenMs:Date.now(),cacheMetrics:{hitRate:null},sessionId:'ab'.repeat(25)};
  const html = render(createElement(SessionsCard,{sessions:[item,{...item,sessionId:'fallback',sessionTitle:undefined}] as any,palette:'cool'}));
  for (const str of ['&lt;示例&gt;','工作区',item.sessionId,'fallback']) expect(html).toContain(str);
});
it('keeps gradients and shadow syntax compatible with color-only light-dark implementations', () => {
  const css=fs.readFileSync('src/web/styles/tokens.css','utf8');
  expect(css).not.toMatch(/light-dark\(\s*(?:linear-gradient|radial-gradient|0\s+\d)/);
});

it('offers sorting without column headers on narrow screens and labels hourly sparklines', () => {
  const html = render(createElement(BreakdownTable, {rows:[],days:1,palette:'cool',groupBy:'model',
    onChangeGroupBy:()=>{},onSelectRow:()=>{}}));
  expect(html).toContain('分时节律');
  expect(html).toContain('aria-label="明细排序字段"');
});

it('shows every active agent and a truly zero share for unpriced usage', () => {
  const agents = ['codex','claude','gemini','opencode','dsh','copilot','cline'].map((id,i)=>({
    id, label:'Agent '+i, costUsd:i===6?0:1, shareOfCost:i===6?0:1/6, cacheMetrics:{hitRate:.2}
  }));
  const html=render(createElement(CacheEconomicsCard, {palette:'cool',agents,summary:{
    totalCostUsd:6,cacheMetrics:{hitRate:.2,reuseMultiplier:2},tokens:{input:1,cacheWrite:0,cacheRead:1}
  }} as any));
  expect(html).toContain('Agent 6');
  expect(html).toContain('width:0%');
});
