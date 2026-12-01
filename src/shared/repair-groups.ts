import type { RepairItem } from './types';
/** Only share a selection when both the problem and available actions are identical. */
export function groupRepairItems(items:RepairItem[]) {
  const groups=new Map<string,{id:string;item:RepairItem;members:RepairItem[]}>();
  for(const item of items) {
    const i=item.issue;
    const key=JSON.stringify([i.rule,i.category,i.actual,i.expected,item.options.map(o=>[o.id,o.label,o.automatic])]);
    const group=groups.get(key);
    if(group)group.members.push(item);else groups.set(key,{id:i.id,item,members:[item]});
  }
  return [...groups.values()];
}
