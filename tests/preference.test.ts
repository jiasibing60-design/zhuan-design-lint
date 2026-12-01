import test from 'node:test';
import assert from 'node:assert/strict';
import { preferredCandidates } from '../src/plugin/preference';
import { isTeamColorCollection,tokenName } from '../src/shared/spec';
import type { Issue,FixCandidate } from '../src/shared/types';
const issue={category:'fill',start:0} as Issue;
const candidate=(id:string,name:string,team=true):FixCandidate=>({id,name,kind:'colorVariable',remote:team,trustedTeam:team});
test('识别 ZHUAN Design 库名和旧集合名，剥离样式前缀，不接纳相似库名',()=>{
  assert.ok(isTeamColorCollection('Color','ZHUAN Design'));assert.ok(isTeamColorCollection('ZHUAN / Color'));
  assert.equal(isTeamColorCollection('Color','ZHUAN Design Backup'),false);
  assert.equal(tokenName('ZHUAN Design / 文字/一级'),'文字/一级');
  assert.ok(isTeamColorCollection('Colors','zhuanzhuan Design'));assert.ok(isTeamColorCollection('ZHUAN / Color Primitives'));
  assert.equal(tokenName('zhuanzhuan Design / 文字 / 一级'),'文字/一级');
});
test('品牌语义色优先于同值基础色，跨用途文字色不猜测层级',()=>{
  assert.deepEqual(preferredCandidates({...issue,start:undefined},[candidate('p','品牌/红'),candidate('s','品牌/主色')]).map(c=>c.id),['s']);
  assert.equal(preferredCandidates(issue,[candidate('d','文字/禁用'),candidate('p','文字/占位')]).length,2);
});
test('文字白色优先团队文字用途，矩形白色优先背景，禁用与占位同值时保留选择',()=>{
  const white=[candidate('local','白色',false),candidate('text','文字/白色'),candidate('bg','背景/白色')];
  assert.deepEqual(preferredCandidates(issue,white).map(c=>c.id),['text']);
  assert.deepEqual(preferredCandidates({...issue,start:undefined},white).map(c=>c.id),['bg']);
  assert.equal(preferredCandidates(issue,[candidate('disabled','文字/禁用'),candidate('placeholder','文字/占位')]).length,2);
});
test('团队同 token 变量优先于样式，本地重复项不阻止团队唯一候选',()=>{
  const vars=candidate('v','文字/一级');const style={...vars,id:'s',kind:'paintStyle'} as FixCandidate;
  assert.deepEqual(preferredCandidates(issue,[style,vars,candidate('local','文字/一级',false)]).map(c=>c.id),['v']);
});
