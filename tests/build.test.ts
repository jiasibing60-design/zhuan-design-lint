import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('交付包内的 UI 脚本可执行；打包保留 $&，不把模板占位符插入按钮逻辑',async()=>{
  await promisify(execFile)(process.execPath,['scripts/build.mjs']);
  const html=await readFile('dist/ui.html','utf8');const script=html.match(/<script>([\s\S]*)<\/script>/)![1];
  assert.doesNotThrow(()=>new vm.Script(script));assert.ok(!html.includes('/* INLINE_JS */'));assert.ok(!html.includes('/* INLINE_CSS */'));
  assert.ok(html.includes('id="auto-repair"'));assert.ok(html.includes('id="cleanup"'));
  const manifest=JSON.parse(await readFile('manifest.json','utf8'));assert.match(manifest.id,/^\d+$/);assert.ok(manifest.permissions.includes('teamlibrary'));
});
