import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const src = (await readFile(new URL('../student.html', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const sw = (await readFile(new URL('../sw.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const css = (await readFile(new URL('../css/student-dashboard.css', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

test('新样式层必须在紫色主题之后加载，并进 SW 缓存清单', () => {
  const purple = src.indexOf('href="css/student-purple.css"');
  const dash = src.indexOf('href="css/student-dashboard.css"');
  assert.ok(purple > 0 && dash > purple, '加载顺序：workbench → purple → dashboard');
  assert.match(sw, /'\.\/css\/student-dashboard\.css'/, 'SW 要预缓存新样式');
  /* 缓存版本每次发布都会递增，不能写死某一个版本号，否则后续任何发布都会挂在这里。
     只校验「符合 wb-v<数字>-<名字> 规范」且版本数字不低于本次引入的 415。 */
  const cache = /const CACHE = 'wb-v(\d+)-[a-z0-9-]+'/.exec(sw);
  assert.ok(cache, 'SW 缺少符合 wb-v<数字>-<名字> 规范的 CACHE');
  assert.ok(Number(cache[1]) >= 415, '缓存版本要递增');
  assert.match(css, /\.sd-flat-grid/);
  assert.match(css, /grid-template-columns: minmax\(0, 1\.27fr\) repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 550px\)[\s\S]*\.sd-flat-grid \{ grid-template-columns: minmax\(0, 1fr\);/);
});

test('平铺首页按开放模块和真实数据生成卡片', () => {
  const start = src.indexOf('function flatAction(');
  const end = src.indexOf('function paintSelfstudy()', start);
  const render = new Function('availTabs', 'data', 'visibleTasks', 'recentReplies', 'passcodeFor', 'esc',
    'TAB_DEF', 'SD_ICON', 'ICON', 'sdTaskDeadline', 'taskLines', '$',
    src.slice(start, end) + '\npaintOverview();');
  const mockBody = { innerHTML: '', querySelectorAll: () => [] };
  const ids = ['selfstudy', 'roll', 'checkin', 'material', 'bulletin', 'punish', 'misconduct'];
  const data = {
    roll: [{ subject: '数学', period_no: 6, grade: '高二', class_name: '2班' }],
    materials: [{ id: 19, title: '函数<讲义>', locked: true }],
    bulletin: [{ reply: '请订正练习' }],
    punishments: [{ id: 1 }],
    misconduct: [{ id: 1 }, { id: 2 }],
  };
  const run = (tabs) => {
    render(tabs, data, () => [{ id: 7, title: '函数复习' }], () => data.bulletin, () => '',
      (text) => String(text).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
      Object.fromEntries(ids.map((id) => [id, { icon: '' }])), { arrow: '', doc: '' }, { lockSm: '' },
      () => '今天 17:30', () => ['完成练习'], () => mockBody);
    return mockBody.innerHTML;
  };
  const full = run(ids);
  assert.equal((full.match(/<section /g) || []).length, 6);
  assert.match(full, /函数复习/);
  assert.match(full, /data-task="7"/);
  assert.match(full, /data-flat-tab="checkin"/);
  assert.match(full, /data-material="19"[^>]*>[\s\S]*函数&lt;讲义&gt;[\s\S]*需要口令/);
  assert.match(full, /请订正练习/);
  assert.match(full, /2 条记录/);
  assert.doesNotMatch(full, /高二|2班/);
  assert.equal((run(['material']).match(/<section /g) || []).length, 1);
  assert.doesNotMatch(run(['checkin']), /data-flat-tab="roll"/);
  assert.doesNotMatch(run(['material']), /函数复习|请订正练习/);
});

test('旧模块链接、搜索通知和任务详情继续通向真实功能', () => {
  assert.match(src, /tab = availTabs\.includes\(wanted\) \? wanted : null/);
  assert.match(src, /if \(tab === null\) paintOverview\(\)/);
  assert.match(src, /sd-search-input/);
  assert.match(src, /sd-bell-pop/);
  assert.match(src, /sdSearchItems\(/);
  assert.match(src, /studentCardHtml\(selected\)/);
  assert.match(src, /if \(tab === 'checkin'\) paintCheckin\(\)/);
  assert.match(src, /if \(tab === 'material'\) paintMaterials\(\)/);
});

test('违纪 / 留言板字数统计与教材、点名、盲盒的设计稿细节', () => {
  assert.match(src, /maxlength="200"/, '违纪 200 字');
  assert.match(src, /maxlength="500"/, '留言 500 字');
  assert.match(src, /id="mc-count"/);
  assert.match(src, /id="bl-count"/);
  assert.match(src, /sd-reply-empty/, '教师回复空态插画');
  assert.match(src, /sd-section-title">\$\{SD_ICON\.book\} 全部资料/, '教材页标题');
  assert.match(src, /id="pk-norepeat" checked/, '点名默认不重复');
  assert.match(src, /sd-box-card/, '盲盒装饰卡');
});
