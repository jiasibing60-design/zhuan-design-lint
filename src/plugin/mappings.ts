import type { FixCandidate, Issue, RepairOption, Scope } from '../shared/types';
import { tokenName } from '../shared/spec';

export interface ScopeIdentity {pageId:string;scope:Scope;roots:string[]}
/** A value fingerprint alone cannot distinguish a disabled label from a placeholder. */
export function mappingCondition(issue:Issue) {
  return JSON.stringify([issue.rule,issue.category,issue.field,issue.actual,issue.expected,issue.start!==undefined?'text':'shape',issue.nodeType,issue.nodeName,issue.path.split(' / ').slice(0,-1)]);
}
function targetIdentity(candidate:FixCandidate) {return JSON.stringify([candidate.kind,candidate.key||candidate.id,tokenName(candidate.name)]);}
function scopeIdentity(pageId:string,scope:Scope,roots:string[]) {return JSON.stringify([pageId,scope,scope==='page'?[]:[...new Set(roots)].sort()]);}
/** Session-only choices, cleared on a page or checked-root change. Only current genuine team candidates can be reused. */
export function createScopeMappings() {
  let scopeKey='';
  const choices=new Map<string,string>();
  return {
    bindScope(pageId:string,scope:Scope,roots:string[]) {
      const next=scopeIdentity(pageId,scope,roots);
      if(scopeKey!==next){scopeKey=next;choices.clear();}
    },
    remember(issue:Issue,option:RepairOption) {
      if(!scopeKey||!['fill','stroke'].includes(issue.category)||option.action.kind!=='candidate'||!option.action.candidate.trustedTeam||option.action.candidate.kind==='textStyle')return false;
      choices.set(mappingCondition(issue),targetIdentity(option.action.candidate));return true;
    },
    preferred(issue:Issue,options:RepairOption[]) {
      const target=choices.get(mappingCondition(issue));if(!target)return undefined;
      return options.find(o=>o.action.kind==='candidate'&&o.action.candidate.trustedTeam&&targetIdentity(o.action.candidate)===target);
    },
    clear() {const count=choices.size;choices.clear();return count;},
    count() {return choices.size;}
  };
}
