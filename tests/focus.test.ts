import test from 'node:test';
import assert from 'node:assert/strict';
import { groupIssues } from '../src/shared/focus';
import { lintNode } from '../src/plugin/rules';
import { DEFAULT_SETTINGS, type NodeSnapshot, type PaintSnapshot, type TextRun } from '../src/shared/types';

const paint = (r:number, g:number, b:number):PaintSnapshot => ({type:'SOLID',color:{r,g,b},opacity:1});

function textNode(id:string, text:string, overrides:Partial<TextRun> = {}):NodeSnapshot {
  const run:TextRun = {
    start:0,end:text.length,text,styleId:'s',font:{family:'PingFang SC',style:'Regular'},
    size:22,lineHeight:{unit:'PIXELS',value:32},fills:[],fillStyleId:'',...overrides,
  };
  return {id,name:text,type:'TEXT',path:`Page / ${text}`,runs:[run]};
}

test('相同文字与同值圆角各自合并，保留全部原始问题',()=>{
  const issues = Array.from({length:40},(_,n)=>lintNode(textNode(String(n),'标题',{styleId:''}),DEFAULT_SETTINGS)).flat();
  const corners = ['topLeftRadius','topRightRadius','bottomLeftRadius','bottomRightRadius'].map(field=>({field,label:'圆角',value:10}));
  issues.push(...lintNode({
    id:'card',name:'列表卡片',type:'RECTANGLE',path:'Page / 列表卡片',corners,
    radiusContext:{role:'listCard',width:320,height:80},
  },DEFAULT_SETTINGS));

  const groups = groupIssues(issues);
  assert.deepEqual(groups.map(group=>group.members.length),[40,4]);
  assert.equal(new Set(groups.flatMap(group=>group.members.map(issue=>issue.id))).size,44);
});

test('C1 文字色关联是重点，图标细节与特殊业务色保留为待核对',()=>{
  const issues = [
    ...lintNode({id:'icon',name:'图标',type:'VECTOR',path:'Page / 图标',fills:[paint(17/255,17/255,17/255)]},DEFAULT_SETTINGS),
    ...lintNode(textNode('body','正文',{fills:[paint(15/255,17/255,21/255)]}),DEFAULT_SETTINGS),
    ...lintNode({id:'campaign',name:'活动图案',type:'RECTANGLE',path:'Page / 活动图案',fills:[paint(.4,.2,.7)]},DEFAULT_SETTINGS),
  ];
  const groups = groupIssues(issues);
  assert.deepEqual(groups.filter(group=>group.priority<5).map(group=>group.issue.nodeId),['body']);
  assert.ok(groups.some(group=>group.issue.nodeId==='icon'&&group.priority>=5));
  assert.ok(groups.some(group=>group.issue.nodeId==='campaign'&&group.priority>=5));
  assert.equal(groups.reduce((sum,group)=>sum+group.members.length,0),issues.length);
});

test('正文和价格按各自的字号、字重与行高规范通过检查',()=>{
  for (const [size,lineHeight,style] of [[22,32,'Regular'],[26,36,'Medium'],[30,42,'Regular'],[40,56,'Medium']] as const) {
    const body = textNode(`body-${size}`,'正文',{font:{family:'PingFang SC',style},size,lineHeight:{unit:'PIXELS',value:lineHeight}});
    assert.deepEqual(lintNode(body,DEFAULT_SETTINGS),[]);
  }
  for (const size of [40,56]) {
    const price = textNode(`price-${size}`,'88',{font:{family:'Akrobat',style:'ExtraBold'},size,lineHeight:{unit:'PERCENT',value:100}});
    assert.deepEqual(lintNode(price,DEFAULT_SETTINGS),[]);
  }
});
