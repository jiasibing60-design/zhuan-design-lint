import type { Issue } from './types';
export interface IssueGroup { id:string; issue:Issue; members:Issue[]; priority:number; reason:string }
const detailTypes=new Set(['VECTOR','BOOLEAN_OPERATION','STAR','POLYGON','ELLIPSE']);
export function importance(i:Issue):{priority:number;reason:string} {
  if(i.rule.includes('token-value-mismatch')||i.rule.includes('unresolved-'))return {priority:0,reason:'关联变量异常，先核对团队规范'};
  if(i.rule==='missing-text-style')return {priority:1,reason:'交付文字需要建立样式关联'};
  if(i.rule==='price-font-style'||i.rule==='font-family-outside-spec'||i.rule==='font-weight-outside-spec')return {priority:2,reason:'字体或字重与文字规范不同'};
  if(i.rule==='missing-color-binding'&&i.suggestions.length&&!detailTypes.has(i.nodeType))return {priority:3,reason:'规范色已有明确候选，优先建立关联'};
  if(i.rule==='font-size-outside-spec')return {priority:5,reason:'需结合文字层级与设计比例确认'};
  if(i.rule==='line-height-outside-spec')return {priority:5,reason:'按文字用途与字号核对固定行高'};
  if(i.rule==='text-neutral-color-outside-spec')return {priority:5,reason:'按主要、次要或禁用文字用途核对字色'};
  if(i.category==='layout')return {priority:5,reason:'辅助核对布局换算、组件用途与实际操作空间'};
  if(detailTypes.has(i.nodeType))return {priority:7,reason:'图标或图形细节，按用途核对'};
  if(i.rule==='missing-color-binding'||i.rule==='color-outside-spec')return {priority:6,reason:'可能是图片、插画或业务专用颜色'};
  return {priority:8,reason:'规范未明确用途，作为次级提醒'};
}
/** One task per repeated cause; all original issues remain available for locate, repair and export. */
export function groupIssues(issues:Issue[]):IssueGroup[] {
  const map=new Map<string,IssueGroup>();
  for(const i of issues) {
    const {priority,reason}=importance(i);
    const key=JSON.stringify([i.category,i.rule,i.actual,i.expected,priority<5?'focus':'review']);
    const group=map.get(key);
    if(group)group.members.push(i);else map.set(key,{id:i.id,issue:i,members:[i],priority,reason});
  }
  return [...map.values()].sort((a,b)=>a.priority-b.priority||new Set(b.members.map(i=>i.nodeId)).size-new Set(a.members.map(i=>i.nodeId)).size||a.id.localeCompare(b.id));
}
