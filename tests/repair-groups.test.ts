import test from 'node:test';
import assert from 'node:assert/strict';
import { groupRepairItems } from '../src/shared/repair-groups';
import type { RepairItem } from '../src/shared/types';
const item=(id:string,target='s'):RepairItem=>({issue:{id,nodeId:id,rule:'missing-text-style',category:'text',actual:'24 Regular',expected:'关联样式'} as any,target:id,options:[{id:target,label:'正文',detail:'关联样式',action:{kind:'candidate',candidate:{id:target,name:'正文',kind:'textStyle'}}}],note:''});
test('相同问题和候选合并，一次选值保留每个图层修复项；不同候选独立选择',()=>{
  const groups=groupRepairItems([item('a'),item('b'),item('c','other')]);
  assert.equal(groups.length,2);assert.deepEqual(groups[0].members.map(i=>i.issue.id),['a','b']);assert.equal(groups[1].members.length,1);
});
