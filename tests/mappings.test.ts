import test from 'node:test';
import assert from 'node:assert/strict';
import {createScopeMappings} from '../src/plugin/mappings';
import type {Issue,RepairOption} from '../src/shared/types';
const i={category:'fill',rule:'missing-color-binding',field:'fills',actual:'#BBBBBB · 100%',expected:'关联团队颜色',start:0,end:2,nodeType:'TEXT',nodeName:'占位文字',path:'Page / 输入框 / 占位文字'} as Issue;
const option:RepairOption={id:'candidate:v',label:'文字/占位',detail:'',action:{kind:'candidate',candidate:{id:'v',key:'published-placeholder',name:'文字/占位',kind:'colorVariable',trustedTeam:true}}};
test('人工用途映射只复用当前同范围、同条件且仍可用的真实团队候选',()=>{
  const map=createScopeMappings();assert.equal(map.remember(i,option),false);map.bindScope('p','selection',['b','a']);assert.equal(map.remember(i,option),true);assert.equal(map.count(),1);assert.equal(map.preferred({...i,nodeId:'another'} as Issue,[option]),option);
  assert.equal(map.preferred({...i,nodeName:'禁用文字'},[option]),undefined);assert.equal(map.preferred({...i,path:'Page / 卡片 / 占位文字'},[option]),undefined);assert.equal(map.preferred(i,[]),undefined);
  map.bindScope('p','selection',['a','b']);assert.equal(map.count(),1);map.bindScope('p','selection',['a']);assert.equal(map.count(),0);map.remember(i,option);assert.equal(map.clear(),1);assert.equal(map.count(),0);
});
test('不记数值颜色、来源不可信的remote或文字样式；换页清除',()=>{
  const map=createScopeMappings();map.bindScope('p','page',[]);
  const other={...option,action:{kind:'candidate',candidate:{...((option.action as any).candidate),trustedTeam:false,remote:true}}} as RepairOption;
  assert.equal(map.remember(i,other),false);assert.equal(map.remember(i,{...option,action:{kind:'color',hex:'#BBBBBB',alpha:1,token:'文字/占位'}}),false);map.remember(i,option);map.bindScope('other','page',[]);assert.equal(map.count(),0);
});
