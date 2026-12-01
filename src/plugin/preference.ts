import type { FixCandidate, Issue } from '../shared/types';
import { SEMANTICS,tokenName } from '../shared/spec';

/** A compatible verified team binding takes priority; choose exact values within that library before approximate matches. */
export function preferredCandidates(issue:Issue,candidates:FixCandidate[]) {
  const team=candidates.filter(c=>c.trustedTeam&&(c.similarity??100)>=95);
  const pool=team.length?team:candidates;
  const exact=pool.filter(c=>(c.similarity??100)>=99.9999);
  let preferred=exact.length?exact:pool.filter(c=>c.trustedTeam&&c.similarity!==undefined&&c.similarity>=95);
  if(issue.category==='text')return preferred;
  const category=issue.category==='stroke'?'边框':issue.start!==undefined?'文字':'背景';
  const semantic=preferred.filter(c=>tokenName(c.name).startsWith(category+'/'));
  if(semantic.length)preferred=semantic;
  else {
    const semanticTokens=preferred.filter(c=>SEMANTICS.some(t=>t.name===tokenName(c.name)));
    if(semanticTokens.length)preferred=semanticTokens;
  }
  if(!exact.length&&preferred.length) {
    const best=Math.max(...preferred.map(c=>c.similarity??0));
    preferred=preferred.filter(c=>Math.abs((c.similarity??0)-best)<0.000001);
  }
  // A variable and paint style representing one token are interchangeable only at the same matching score.
  const names=new Set(preferred.map(c=>tokenName(c.name)));
  const variables=preferred.filter(c=>c.kind==='colorVariable');
  if(names.size===1&&variables.length)preferred=variables;
  return preferred;
}
