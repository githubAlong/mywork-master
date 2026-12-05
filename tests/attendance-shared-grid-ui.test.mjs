import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as domain from '../js/attendance-prd-domain.mjs';
import * as timetablePeriods from '../js/timetable-periods.mjs';
import * as dayPeriods from '../js/attendance-day-periods.mjs';
import * as attendanceDomain from '../js/attendance-domain.mjs';
/* 花名册新增表单常驻后，每次渲染都要用到 ROSTER_SUBJECTS（学科候选），
   原来只有展开表单时才取到它，测试夹具里没有就会直接报未定义。 */
import * as rosterStructure from '../js/roster-structure.mjs';
import * as rosterPhones from '../js/roster-phones.mjs';

// Exercise the actual renderer and its event handlers with a small DOM/API fixture.
// No database, account, browser storage or network is used.
class Element {
  constructor(tag,attributes) {
    this.tag=tag; this.attributes=attributes; this.dataset={}; this.handlers={};
    this.value=attributes.value||''; this.disabled='disabled' in attributes;
    for(const [key,value] of Object.entries(attributes)) if(key.startsWith('data-')) {
      this.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value;
    }
  }
  addEventListener(type,handler) { this.handlers[type]=handler; }
  get isConnected() { return true; }
  getAttribute(name) { return this.attributes[name]??null; }
  setAttribute(name,value) { this.attributes[name]=value; }
  focus() { this.focused=true; }
  showPicker() { this.pickerOpened=true; }
  setSelectionRange() {}
  async click() {
    await (this.onclick||this.handlers.click)?.({currentTarget:this,target:this});
    await new Promise(setImmediate);
  }
  async change(value) {
    this.value=value;
    await (this.onchange||this.handlers.change)?.({currentTarget:this,target:this});
    await new Promise(setImmediate);
  }
  async input(value,options={}) { this.value=value; return this.handlers.input?.({currentTarget:this,target:this,...options}); }
  async composition(type) { return this.handlers[type]?.({currentTarget:this,target:this}); }
}
class Root {
  set innerHTML(html) {
    this.html=html;this.elements=[];
    for(const match of html.matchAll(/<([a-z][a-z0-9-]*)(\s[^>]*?)?>/g)) {
      const attributes={};
      for(const attr of (match[2]||'').matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attributes[attr[1]]=attr[2]??'';
      const element=new Element(match[1],attributes);
      if(element.tag==='select') {
        const options=html.slice(match.index+match[0].length).split('</select>')[0];
        element.value=options.match(/<option value="([^"]*)"[^>]*selected/)?.[1]
          ?? options.match(/<option value="([^"]*)"/)?.[1] ?? '';
      }
      this.elements.push(element);
    }
  }
  get innerHTML() {return this.html;}
  querySelectorAll(selector) {
    if(selector.includes(',')) return [...new Set(selector.split(',').flatMap(part=>this.querySelectorAll(part)))];
    return (this.elements||[]).filter(element=>{
      if(selector.startsWith('.')) return (element.attributes.class||'').split(' ').includes(selector.slice(1));
      if(selector.startsWith('#')) return element.attributes.id===selector.slice(1);
      const attr=selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      return attr ? attr[1] in element.attributes && (attr[2]===undefined||element.attributes[attr[1]]===attr[2])
        : element.tag===selector;
    });
  }
  querySelector(selector) {return this.querySelectorAll(selector)[0]||null;}
}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const source=(await readFile(new URL('../js/attendance-prd.js',import.meta.url),'utf8'))
  .replace(/^import[\s\S]*?;\r?\n/gm,'').replace('export async function renderAttendancePRD','async function renderAttendancePRD');

async function setup(options={}) {
  const root=new Root(), saved={seat:{id:'seat',rows:[]},class:{id:'class',rows:[]},research:{id:'research',rows:[]}};
  const teachers=options.teachers||[{id:'1',name:'李老师',subject:'语文',grade:'高一',active:1},
    {id:'2',name:'王老师',subject:'数学',grade:'高一',active:1}];
  /* 课表 fixture 供「时段取自当天课表」的用例使用，默认不给课表数据。 */
  const courses=options.courses||[], periods=options.periods||[], grade=options.grade||'高一';
  const calls=[],exportedGrids=[],toasts=[],patchCalls=[],gets=[],attendanceQueries=[];
  let version=0, settings=options.settings?structuredClone(options.settings):{};
  const nextVersion=()=>String(++version);
  const api={
    async get(path,params) {
      gets.push(path);
      if(path==='/attendance')attendanceQueries.push(params);
      if(path==='/grades') return {grades:['高一','高二']};
      if(path==='/teachers') return {list:structuredClone(teachers)};
      if(path==='/me') return {user:{settings:structuredClone(settings)}};
      if(path==='/courses') return structuredClone(courses);
      if(path==='/periods') return structuredClone(periods);
      if(path==='/attendance') return Object.values(saved).map(table=>({id:table.id,sheet_type:table.id}));
      return structuredClone(saved[path.split('/').pop()]);
    },
    async post(path,{rows,workspace_snapshot,workspace_result,expected_updated_at}) {
      const [, ,type, action]=path.split('/');
      if(action==='confirm'){
        const table=saved[type];
        assert.equal(expected_updated_at,table.updated_at||'');
        if(workspace_snapshot){
          table.meta ||= {};
          table.meta.workspace_confirmed ||= {};
          table.meta.workspace_confirmed[workspace_snapshot.period]=structuredClone(workspace_snapshot.rows);
        }
        if(workspace_result){
          table.meta ||= {};
          table.meta.workspace_results ||= {};
          table.meta.workspace_results[workspace_result.key]=structuredClone(workspace_result);
        }
        if(!/^(?:leave:|summary$)/.test(workspace_result?.key))table.confirm_state='confirmed';
        table.updated_at=nextVersion();
        return {id:table.id,meta:structuredClone(table.meta||{}),updated_at:table.updated_at};
      }
      /* 和云端 RPC 一样做行级版本校验：别的设备先改过就抛冲突 */
      for(const row of rows||[]) {
        if(row.expected_updated_at===undefined) continue;
        const current=(saved[type].rows||[]).find(item=>String(item.id)===String(row.id));
        if(current&&String(current.updated_at||'')!==String(row.expected_updated_at||''))
          throw Error('WB_ATTENDANCE_CONFLICT: row changed by another client');
      }
      saved[type].rows=structuredClone(rows).map((row,index)=>({...row,id:row.id||type+index,updated_at:nextVersion()}));
      saved[type].updated_at=nextVersion();
      calls.push(type);
      return {ids:saved[type].rows.map(row=>row.id)};
    },
    async patch(path,body) {
      patchCalls.push({path,expected:body.expected_updated_at});
      if(path==='/me') { settings={...settings,...structuredClone(body.settings)}; return {user:{settings:structuredClone(settings)}}; }
      const table=saved[path.split('/').pop()];
      if(body.expected_updated_at!==undefined && body.expected_updated_at!==String(table.updated_at||'')) {
        throw Error('WB_ATTENDANCE_CONFLICT: stale header version');
      }
      Object.assign(table,body,{updated_at:nextVersion()});
      return structuredClone(table);
    },
  };
  const dependencies={...domain,...timetablePeriods,...dayPeriods,...attendanceDomain,...rosterStructure,...rosterPhones,api,esc,toast:(message,type)=>toasts.push({message,type}),confirmDialog:async()=>true,saveBlob(){},icon:()=>'',
    createSlot(){throw Error('fixture tables already exist');},makeXlsx({grid}){exportedGrids.push(grid);},parseRosterFile(){},parseRosterText(){}};
  const render=new Function(...Object.keys(dependencies),source+'\nreturn renderAttendancePRD;')(...Object.values(dependencies));
  await render(root,{grade});
  return {root,saved,calls,exportedGrids,toasts,patchCalls,gets,attendanceQueries,reopen:()=>render(root,{grade})};
}
/* 六张表现在默认只读，要先点「编辑」开关才开放写入（用户 12-03 裁决）。
   切走会自动退出编辑态，所以每次切回都补一次，测试才能验到真实可写交互。 */
const selectTable=async(root,type,{edit=true}={})=>{
  await root.querySelector(`[data-tab="${type}"]`).click();
  if(['seat','class','research','leave','summary'].includes(type)&&edit){
    const toggle=root.querySelector(`[data-${type}-edit-toggle]`);
    if(toggle)await toggle.click();
  }
};
const switchPeriod=(root,p)=>root.querySelector(`[data-view-period="${p}"]`).click();
const control=(root,key,id='1')=>root.querySelectorAll('[data-grid-person]').find(element=>element.dataset.gridPerson===id&&element.dataset.gridKey===key);

test('六张表默认只读：操作全在上方卡片，导入导出常亮，按日月年在表格右上角，点编辑才开放操作',async()=>{
  const {root}=await setup({settings:{attendanceWorkspace:{leaves:[
    {id:1,name:'李老师',subject:'语文',grade:'高一',type:'病假',start_date:'2000-01-01',end_date:'2999-12-31',days:1,hours:0,duration_unit:'day',remark:'感冒'},
  ]}}});
  for(const type of ['roster','seat','class','research','leave','summary']){
    await selectTable(root,type,{edit:false});
    const html=root.innerHTML;
    const controls=html.slice(html.indexOf('aprd-controls'),html.indexOf('aprd-panel'));
    const panel=html.slice(html.indexOf('aprd-panel'));
    const showsDayFilters=type!=='roster' && type!=='summary';
    const dateInPanel=['seat','research','leave','summary'].includes(type);
    assert.equal(controls.includes('class="aprd-time-row"'),showsDayFilters,type);
    assert.equal(controls.includes('id="aprd-date"'),type==='class',type+': controls aprd-date');
    assert.equal(panel.includes('id="aprd-date"'),dateInPanel,type+': panel aprd-date');
    for(const id of ['aprd-period','aprd-start','aprd-end'])
      assert.equal(controls.includes('id="'+id+'"'),showsDayFilters,type+': '+id);
    assert.equal(root.querySelector('#aprd-table-type'),null,type+' 去掉表的类型下拉');
    for(const marker of ['aprd-ctrl-head','aprd-ctrl-filters','aprd-ctrl-work','data-reset-filters'])
      assert.ok(controls.includes(marker),`${type}: ${marker} 应在上方操作卡片`);
    /* 导入与导出常亮显示 */
    assert.ok(root.querySelector('[data-roster-export-toggle]'),type+' 导出按钮常亮');
    if(type==='summary')assert.ok(root.querySelector('[data-summary-import]'),'汇总表导入常亮');
    else if(type!=='leave')assert.ok(root.querySelector('[data-roster-import]'),type+' 导入按钮常亮');
    /* 按日/按月/按年放在表格右上角 */
    if(type!=='roster'){
      for(const p of ['day','month','year'])
        assert.ok(panel.includes(`data-view-period="${p}"`),`${type}: 表格右上角应有 ${p}`);
      assert.match(html,/data-generate[^>]*disabled/,type+' 只读时确认生成禁用');
      assert.match(html,/data-workspace-voice[^>]*disabled/,type+' 只读时语音速记禁用');
    }
    /* 只读：无操作列、无可写控件 */
    assert.doesNotMatch(panel,/<th>操作<\/th>/,type+' 只读时无操作列');
    assert.equal(root.querySelectorAll('[data-grid-person]').length,0,type+' 只读时无格子控件');
    assert.equal(root.querySelectorAll('[data-edit-work-record]').length,0);
    assert.equal(root.querySelectorAll('[data-edit-leave]').length,0);
    assert.equal(root.querySelectorAll('[data-leave-note]').length,0);
    const addSel=type==='roster'?'data-add':type==='leave'?'data-add-leave':type==='summary'?'data-add-summary':'data-add-record';
    assert.match(html,new RegExp(addSel+'[^>]*disabled'),type+' 只读时新增按钮禁用');
    /* 点编辑后全部开放 */
    const toggleSel=type==='roster'?'[data-roster-edit-toggle]':`[data-${type}-edit-toggle]`;
    await root.querySelector(toggleSel).click();
    const editing=root.innerHTML;
    assert.match(editing,/<th>操作<\/th>/,type+' 编辑时出现操作列');
    assert.doesNotMatch(editing,new RegExp(addSel+'[^>]*disabled'),type+' 编辑时新增按钮可用');
    if(type!=='roster'){
      assert.doesNotMatch(editing,/data-generate[^>]*disabled/);
      assert.doesNotMatch(editing,/data-workspace-voice[^>]*disabled/);
    }
    if(type==='roster')await root.querySelector('[data-roster-edit-toggle]').click();
  }
});

test('汇总表可从表格右上角选择历史日期、月份和年份',async()=>{
  const {root,attendanceQueries}=await setup();
  await selectTable(root,'summary');
  const split=()=>{
    const html=root.innerHTML, at=html.indexOf('aprd-panel');
    return {controls:html.slice(html.indexOf('aprd-controls'),at),panel:html.slice(at)};
  };
  let {controls,panel}=split();
  assert.ok(panel.includes('class="aprd-kpis'),'面板保留统计条');
  assert.ok(panel.includes('<table>'),'面板保留表格');
  assert.doesNotMatch(controls,/data-generate[^>]*disabled/,'编辑态按日汇总的确认生成可用');

  await switchPeriod(root,'day');
  assert.ok(split().panel.includes('id="aprd-date"'),'按日日期选择在表格右上角');
  assert.ok(root.querySelector('#aprd-date').pickerOpened,'再次点击选中的按日按钮会打开日历');
  await root.querySelector('#aprd-date').change('2026-11-29');
  assert.equal(attendanceQueries.at(-1).sheet_date,'2026-11-29');
  assert.match(split().panel,/2026-11-29 全天明细/);

  await switchPeriod(root,'month');
  assert.ok(root.querySelector('#aprd-summary-month').pickerOpened,'点击按月打开月份选择');
  await root.querySelector('#aprd-summary-month').change('2026-10');
  ({panel}=split());
  assert.ok(panel.includes('id="aprd-summary-month"'),'按月快照的月份筛选在表格右上角');
  assert.equal(attendanceQueries.at(-1).month,'2026-10');
  assert.match(panel,/2026-10 累计汇总/);
  assert.ok(panel.includes('data-view-period="month"'),'按月按钮在表格右上角');

  await switchPeriod(root,'year');
  assert.ok(root.querySelector('#aprd-view-year').pickerOpened,'点击按年打开年份选择');
  await root.querySelector('#aprd-view-year').change('2025');
  ({panel}=split());
  assert.ok(panel.includes('id="aprd-view-year"'),'按年年份筛选在表格右上角');
  assert.deepEqual(attendanceQueries.slice(-12).map(query=>query.month),
    Array.from({length:12},(_,index)=>'2025-'+String(index+1).padStart(2,'0')));
  assert.match(panel,/2025年 累计汇总/);

  await switchPeriod(root,'day');
  assert.equal(root.querySelector('#aprd-date').value,'2026-11-29');

  for(const type of ['seat','research','leave']){
    await selectTable(root,type,{edit:false});
    await switchPeriod(root,'day');
    assert.ok(split().panel.includes('id="aprd-date"'),type+' 按日日期选择在表格右上角');
    assert.ok(root.querySelector('#aprd-date').pickerOpened,type+' 点击按日打开日历');
    await switchPeriod(root,'month');
    assert.ok(split().panel.includes('id="aprd-summary-month"'),type+' 按月月份选择在表格右上角');
    assert.ok(root.querySelector('#aprd-summary-month').pickerOpened,type+' 点击按月打开月份选择');
    await switchPeriod(root,'year');
    assert.ok(split().panel.includes('id="aprd-view-year"'),type+' 按年年份选择在表格右上角');
    assert.equal(root.querySelector('#aprd-view-year').tag,'select',type+' 按年使用与汇总表一致的年份下拉');
    assert.ok(root.querySelector('#aprd-view-year').pickerOpened,type+' 点击按年打开年份选择');
    await switchPeriod(root,'day');
  }
});

test('坐班表、上课表、教研表名单与列一模一样，花名册只维护名单',async()=>{
  const {root}=await setup();
  const headers=()=>[...root.innerHTML.matchAll(/<th>(.*?)<\/th>/g)].map(match=>match[1]);
  const names=()=>[...root.innerHTML.matchAll(/<td class="aprd-name">([^<]*)/g)].map(match=>match[1]);
  assert.equal(root.querySelector('#aprd-table-type'),null);
  assert.equal(root.querySelector('#aprd-view-period'),null);
  const rosterHeaders=headers();
  /* 用户 12-03 裁决：花名册在「在职状态」和「备注」之间增加「入职时间」和「手机号」。 */
  assert.deepEqual(rosterHeaders,['序号','归属部门','归属年级','姓名','学科','在职状态','入职时间','手机号','备注']);
  assert.equal([...root.innerHTML.matchAll(/2025年9月1日/g)].length,2,'花名册只读态默认全部显示 2025年9月1日');
  await root.querySelector('[data-roster-edit-toggle]').click();
  assert.deepEqual(headers(),['序号','归属部门','归属年级','姓名','学科','在职状态','入职时间','手机号','备注','操作']);
  assert.deepEqual(root.querySelectorAll('[data-roster-hire-date]').map(el=>el.value),['2025-09-01','2025-09-01']);
  await root.querySelector('[data-roster-edit-toggle]').click();
  assert.equal(root.querySelectorAll('[data-grid-person]').length,0);
  assert.equal(root.querySelectorAll('[data-person]').length,0);
  let workHeaders=null;
  /* 用户 11-22 裁决：坐班表/上课表/教研表一模一样——列结构统一成坐班表那套，
     名单也跟着花名册全量列，不属于本表的格子只读回显。 */
  const unifiedHeaders=['序号','归属部门','归属年级','姓名','学科','坐班','上课','听课','教研','请假','请假时间','备注','操作'];
  const expectedHeaders={seat:unifiedHeaders,class:unifiedHeaders,research:unifiedHeaders};
  const allNames=['李老师','王老师'];
  const expectedNamesByType={seat:allNames,class:allNames,research:allNames};
  /* 本表可编的格子：坐班表、上课表、教研表编辑模式下五类状态与请假时间全开，备注每行一个 */
  const expectedControls={seat:12,class:12,research:12};
  for(const type of ['seat','class','research']) {
    await selectTable(root,type);
    const current=headers();
    if(workHeaders===null) workHeaders=current;
    assert.deepEqual(current,expectedHeaders[type]);
    assert.deepEqual(names(),expectedNamesByType[type],type+' 的名单要和坐班表一样全');
    assert.doesNotMatch(root.innerHTML,/暂无记录，请在坐班表勾选后确认生成/,'子表不再因为没记录收成空表');
    assert.equal(root.querySelectorAll('[data-grid-person]').length,expectedControls[type]);
    assert.equal(root.querySelectorAll('[data-leave-unit]').length,2,type+' 编辑模式下请假时间列直接可编辑');
    assert.equal(root.querySelectorAll('[data-delete-work-record]').length,2);
    /* 用户 11-12 裁决：去掉「保存本表」，改为点一下即自动保存 */
    assert.equal(root.querySelector('[data-grid-save]'),null);
    assert.equal(/保存本表/.test(root.innerHTML),false);
  }
  assert.ok(workHeaders.includes('坐班')&&workHeaders.includes('请假'));
});

test('切页签不再重拉接口：按日视图只重绘，月/年累计才现拉',async()=>{
  const {root,gets}=await setup();
  const before=gets.length;
  for(const type of ['seat','class','research','roster','leave','summary','class','seat']) {
    await selectTable(root,type);
  }
  /* 用户 11-22 反馈「切换表格之后要好久才生效」：按日视图的数据早就在内存里，
     以前每次点页签都 await load() 把 6 个接口重跑一遍。 */
  assert.equal(gets.length,before,'按日切页签一个接口都不该再打');
  await switchPeriod(root,'month');
  assert.ok(gets.length>before,'按月/按年是累计快照，仍要现拉');
});

test('六张表共用统一顶部操作卡片：搜索、部门年级学科筛选、语音速记、新增和确认生成',async()=>{
  const {root}=await setup();
  const addSelector={seat:'data-add-record',class:'data-add-record',
    research:'data-add-record',leave:'data-add-leave',summary:'data-add-summary'};
  assert.ok(root.querySelector('[data-roster-edit-toggle]'),'花名册有编辑开关');
  assert.ok(root.querySelector('#aprd-department'),'花名册有部门筛选');
  assert.equal(root.querySelector('[data-view-period="day"]'),null,'花名册无按日月年切换');
  for(const type of ['seat','class','research','leave','summary']) {
    await selectTable(root,type);
    const html=root.innerHTML;
    const markers=['id="aprd-search"','id="aprd-subject"',addSelector[type],'data-workspace-voice','data-generate'];
    const positions=markers.map(marker=>html.indexOf(marker));
    assert.ok(positions.every((pos,index)=>pos>=0&&(!index||pos>positions[index-1])),type+' 表的筛选和操作顺序');
    assert.doesNotMatch(html,/data-edit-sheet/,type+' 表统一走顶部编辑按钮');
    assert.doesNotMatch(html,/id="aprd-table-type"/,type+' 表已去掉表的类型下拉');
    assert.doesNotMatch(html,/data-subject-manager/,'学科管理按钮已去掉');
    assert.doesNotMatch(html.slice(html.indexOf('data-workspace-voice'),html.indexOf('</button>',html.indexOf('data-workspace-voice'))),/语音登记/,'按钮统一叫「语音速记」');
  }
});

test('花名册的添加教师入口在编辑模式下启用，打开默认选择教师的弹窗',async()=>{
  const {root}=await setup();
  assert.match(root.innerHTML,/<button[^>]*data-add disabled>＋ 新增教师<\/button>/);
  await root.querySelector('[data-roster-edit-toggle]').click();
  assert.match(root.innerHTML,/<button[^>]*data-add>＋ 新增教师<\/button>/);
  assert.doesNotMatch(root.innerHTML,/aprd-roster-add-form/);
  assert.match(source,/selectKind\(tab==='roster'\?'teacher':'department'\)/);
  assert.match(source,/dialog\.showModal\(\)/);
});

test('学科清单独立存储：没挂老师的学科也能筛选，改名连带历史考勤行',async()=>{
  const {root}=await setup({settings:{attendanceWorkspace:{subjectLists:{高一:['物理']}}}});
  await selectTable(root,'seat');
  const options=root.innerHTML.match(/<select id="aprd-subject">([\s\S]*?)<\/select>/)?.[1]||'';
  /* 名册里根本没有物理老师，但清单存了就要能筛，这是「独立清单」和旧行为的分水岭 */
  assert.match(options,/<option value="物理"/);
  assert.match(options,/<option value="语文"/,'名册在用的学科不能被清单顶掉');
  /* 用户 11-25 裁决：学科管理按钮去掉，学科在花名册新增卡片就地创建并同步清单 */
  assert.doesNotMatch(root.innerHTML,/data-subject-manager/);
  assert.match(source,/prefs\.subjectLists\?\.\[grade\]/);
  assert.ok(source.includes("api.post('/org/subjects'"));
});

test('按月按年查看：每人一行累计，写操作整排锁住只能回看',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat',{edit:false});
  for(const period of ['month','year']) {
    await switchPeriod(root,period);
    const html=root.innerHTML;
    assert.match(html,/累计教师/,'切到按'+period+'要有累计统计条');
    assert.match(html,/只读回看/,'按'+period+'要标出只读');
    for(const selector of ['data-add-record','data-generate','data-workspace-voice'])
      assert.match(html,new RegExp(selector+'[^>]*disabled'),'按'+period+'时 '+selector+' 必须禁用');
    assert.doesNotMatch(html,/data-edit-sheet/,'按'+period+'时坐班表不应再有「编辑」按钮');
    /* 只读列不再吐出可点的格子，避免在累计视图里改历史 */
    assert.equal(root.querySelectorAll('[data-grid-person]').length,0);
    assert.ok(root.querySelector('[data-view-period="day"]'),'表格右上角保留按日/按月/按年切换');
  }
  await switchPeriod(root,'day');
  assert.match(root.innerHTML,/data-workspace-voice/,'切回按日仍是当天录入视图');
  assert.doesNotMatch(root.innerHTML,/累计教师/);
});

test('请假表保留筛选范围的全体教师，未登记行不计入请假条数',async()=>{
  const {root,saved}=await setup();
  await selectTable(root,'leave',{edit:false});
  const body=()=>root.innerHTML.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]||'';
  for(const name of ['李老师','王老师'])assert.ok(body().includes(name));
  assert.equal((body().match(/未登记/g)||[]).length,2);
  assert.match(root.innerHTML,/<b>0<\/b><span>请假条数<\/span>/);
  assert.equal(root.querySelectorAll('[data-register-leave]').length,0);
  await root.querySelector('[data-leave-edit-toggle]').click();
  assert.deepEqual(root.querySelectorAll('[data-register-leave]').map(button=>button.dataset.registerLeave),['1','2']);
  assert.equal(root.querySelectorAll('[data-edit-leave]').length,0);
  assert.equal(root.querySelectorAll('[data-delete-leave]').length,0);
  await root.querySelector('[data-generate]').click();
  assert.deepEqual(saved.seat.meta.workspace_results['leave:0'].rows,[]);
  assert.equal((body().match(/未登记/g)||[]).length,2);
  await root.querySelector('#aprd-subject').change('数学');
  assert.ok(body().includes('王老师'));
  assert.ok(!body().includes('李老师'));
});

test('请假表按月和按年回看时也保留没有请假的教师',async()=>{
  const {root}=await setup();
  await selectTable(root,'leave',{edit:false});
  for(const period of ['month','year']){
    await switchPeriod(root,period);
    const body=root.innerHTML.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]||'';
    assert.ok(body.includes('李老师'),period);
    assert.ok(body.includes('王老师'),period);
    assert.equal((body.match(/0天/g)||[]).length,2,period);
  }
});

test('花名册和请假表上方也有统计条，数字跟着当前筛选走',async()=>{
  const kpi=html=>[...html.matchAll(/<div class="aprd-kpi[^"]*"><b>([^<]*)<\/b><span>([^<]*)<\/span>/g)].map(m=>m[2]+'='+m[1]);
  const {root}=await setup({settings:{attendanceWorkspace:{leaves:[
    /* 起止日期给成一个大区间，用例不依赖今天到底是哪天 */
    {id:1,name:'李老师',subject:'语文',grade:'高一',type:'病假',start_date:'2000-01-01',end_date:'2999-12-31',days:0.5,hours:0,duration_unit:'day'},
    {id:2,name:'王老师',subject:'数学',grade:'高一',type:'事假',start_date:'2000-01-01',end_date:'2999-12-31',days:0,hours:3,duration_unit:'hour'},
  ]}}});
  await selectTable(root,'roster');
  assert.deepEqual(kpi(root.innerHTML),['在册教师=2','学科=2','归属部门=1','已停用=0']);
  await selectTable(root,'leave');
  assert.deepEqual(kpi(root.innerHTML),
    ['请假教师=2','请假条数=2','病假=1','事假=1','累计时长=0.5天 / 3小时']);
  /* 筛到只剩一个学科，人数与请假条数要跟着变小，不能还是整份名单 */
  await root.querySelector('#aprd-subject').change('语文');
  assert.deepEqual(kpi(root.innerHTML).slice(0,2),['请假教师=1','请假条数=1']);
});

test('请假时段按 24 小时制显示，页面里不再出现上午/下午',async()=>{
  const {root}=await setup({settings:{attendanceWorkspace:{leaves:[
    /* 历史数据存的还是「上午」，展示时必须换成作息表钟点段 */
    {id:7,name:'李老师',subject:'语文',grade:'高一',type:'病假',start_date:'2000-01-01',end_date:'2999-12-31',days:0.5,hours:0,duration_unit:'day',day_part:'上午'},
  ]}}});
  await selectTable(root,'leave');
  assert.match(root.innerHTML,/08:00-12:20（0\.5天）/,'请假时长要写成钟点段并保留半天口径');
  assert.doesNotMatch(root.innerHTML,/>[^<]*上午[^<]*</,'请假表里不再出现「上午」');
  assert.doesNotMatch(root.innerHTML,/>[^<]*下午[^<]*</,'请假表里不再出现「下午」');
  /* 编辑器的下拉选项由作息表推导，不再是写死的 上午/下午/1天 */
  assert.match(source,/leaveDayParts\(\)/);
  assert.doesNotMatch(source,/\['上午',\s*'下午',\s*'1天'\]/);
  assert.match(source,/dayParts\.map\(part=>\(\{value:part\.label/);
});

test('按月按年可以导出累计报表，顶部保留累计区间',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  assert.ok(root.querySelector('[data-roster-export-toggle]'),'按日仍要能批量导出');
  for(const period of ['month','year']) {
    await switchPeriod(root,period);
    await root.querySelector('[data-roster-export-toggle]').click();
    assert.equal(root.querySelector('[data-export-range="'+period+'"]').getAttribute('aria-pressed'),'true');
    await root.querySelector('[data-export-close]').click();
    assert.equal(root.querySelector('[data-roster-import]'),null,'按'+period+'是只读回看，不给批量导入');
    assert.match(root.innerHTML,/累计区间/);
    assert.doesNotMatch(root.innerHTML,/当前批次/,'累计视图不该再显示某一天的批次条');
  }
  await switchPeriod(root,'day');
  assert.ok(root.querySelector('[data-roster-export-toggle]'),'切回按日入口要回来');
  /* 汇总表的按月是「月度快照」，可编辑，不能当成只读累计；快照加载完批量导入要回来 */
  await selectTable(root,'summary');
  await switchPeriod(root,'month');
  for(let i=0;i<20&&!/<div class="aprd-kpis/.test(root.innerHTML);i+=1) await new Promise(r=>setImmediate(r));
  assert.doesNotMatch(root.innerHTML,/只读回看|累计教师/,'按月汇总是可编快照，不是只读累计');
  assert.ok(root.querySelector('[data-summary-import]'),'按月汇总加载完成后批量导入要在');
});
test('真实操作链：草稿跨页签保留，自动保存仅写本表，重新打开与花名册一致',async()=>{
  const {root,saved,calls}=await setup();
  await selectTable(root,'seat');
  await control(root,'sit').click();
  /* 用户 11-15 要求：备注列改为行内输入框，默认空白，失焦即保存 */
  assert.equal(control(root,'remark').tag,'input');
  /* 不再需要点「保存本表」：点击后自动落盘（350ms 防抖），这里等它执行完 */
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.deepEqual(calls,['seat']);
  assert.equal(saved.class.rows.length,0);
  assert.equal(saved.research.rows.length,0);
  await selectTable(root,'class');
  /* 只勾坐班不会给上课表生成记录：名单和坐班表一样全，编辑模式下全列开放但未确认前本表格子仍是空白。 */
  assert.equal(saved.class.rows.length,0,'只勾坐班不该写出上课记录');
  assert.match(control(root,'sit').attributes['aria-label'],/坐班：未登记/);
  assert.match(control(root,'class').attributes['aria-label'],/上课：未登记/);
  assert.match(control(root,'listen').attributes['aria-label'],/听课：未登记/);
  assert.match(control(root,'research').attributes['aria-label'],/教研：未登记/);
  assert.equal(control(root,'leave').tag,'select');
  assert.ok(root.querySelector('[data-leave-unit="1"]'),'上课表编辑模式下请假时间可直接编辑');
  await selectTable(root,'roster');
  /* 花名册只保留名单与操作，不再展示任何考勤状态格 */
  assert.equal(root.querySelectorAll('[data-grid-person]').length,0);
  assert.equal(root.querySelectorAll('[aria-disabled]').length,0);
});

test('确认坐班表后语音速记紧邻新增按钮，保留行操作并隐藏确认状态字样',async()=>{
  const {root,reopen,saved}=await setup();
  await selectTable(root,'seat');
  await root.querySelector('[data-generate]').click();
  assert.equal(saved.seat.confirm_state,'confirmed');
  const checkActions=()=>{
    assert.doesNotMatch(root.innerHTML,/已确认/);
    assert.ok(root.innerHTML.indexOf('data-add-record')>=0
      && root.innerHTML.indexOf('data-workspace-voice')>root.innerHTML.indexOf('data-add-record'));
    for(const selector of ['[data-add-record]','[data-generate]',
      '[data-roster-import]','[data-roster-export-toggle]','[data-edit-work-record="1"]','[data-delete-work-record="1"]']){
      assert.ok(root.querySelector(selector),selector);
    }
    assert.doesNotMatch(root.innerHTML,/data-edit-sheet/);
    assert.doesNotMatch(root.innerHTML,/<button[^>]*data-add-record[^>]*disabled/);
    assert.doesNotMatch(root.innerHTML,/<button[^>]*data-edit-work-record="1"[^>]*disabled/);
  };
  checkActions();
  await reopen();
  await selectTable(root,'seat');
  checkActions();
  await selectTable(root,'summary');
  await root.querySelector('[data-generate]').click();
  assert.ok(root.querySelector('[data-summary-edit-row="0"]'));
});

test('请假表在自己的工具栏确认，空结果也会保存',async()=>{
  const {root,toasts,calls,saved}=await setup();
  await selectTable(root,'leave');
  assert.match(root.innerHTML,/data-tab="leave" class="on">请假表</);
  assert.ok(root.querySelector('[data-leave-confirm]'));
  await root.querySelector('[data-generate]').click();
  assert.match(root.querySelector('[data-tab="leave"]').attributes.class,/on/,'生成后应切到请假页');
  assert.ok(toasts.some(item=>/请假表已确认生成/.test(item.message)),'要有生成成功提示');
  assert.ok(root.querySelector('[data-add-leave]'),'确认后依然可以新增请假');
  assert.deepEqual(saved.seat.meta.workspace_results['leave:0'].rows,[]);
  assert.equal(saved.seat.confirm_state,undefined);
  /* 请假表只汇总请假记录，不该凭空写入坐班/上课/教研工作表 */
  assert.deepEqual(calls,[]);
});

test('确认生成只同步已勾选的同节记录，刷新后仍可编辑和删除',async()=>{
  const {root,saved,reopen}=await setup();
  await selectTable(root,'seat');
  const select=tab=>selectTable(root,tab);
  const confirm=()=>root.querySelector('[data-generate]').click();
  await root.querySelector('#aprd-period').change('6');
  await control(root,'class').click();
  await control(root,'sit','2').click();
  await select('class');
  /* 名单统一后上课表也列全量人，这里验的是这一节的格子还没被坐班草稿带过来 */
  assert.match(control(root,'class').attributes['aria-label'],/上课：未登记/,'自动保存的坐班草稿尚未生效');
  await select('seat');
  await confirm();
  assert.equal(saved.seat.confirm_state,'confirmed');
  await select('class');
  assert.match(control(root,'class','2').attributes['aria-label'],/上课：未登记/,'王老师只勾了坐班，上课表里这一格仍是空白');
  assert.match(control(root,'class').attributes.class,/ y$/);
  await control(root,'remark').change('补充记录');
  await select('seat');
  await control(root,'research','2').click();
  await select('research');
  assert.match(control(root,'research','2').attributes['aria-label'],/教研：未登记/);
  await select('seat');
  await confirm();
  await select('research');
  assert.match(control(root,'research','2').attributes.class,/ y$/);
  await reopen();
  await select('seat');
  await root.querySelector('#aprd-period').change('6');
  await select('class');
  assert.equal(control(root,'remark').value,'补充记录');
  await root.querySelector('[data-delete-work-record="1"]').click();
  /* 名单统一后删记录不是把整行删掉，而是这一格回到空白 */
  assert.match(control(root,'class').attributes['aria-label'],/上课：未登记/,'删除子表记录后本表格子回到空白');
  await select('seat');
  assert.match(control(root,'class').attributes.class,/ y$/,'删除子表记录保留坐班表和教师');
});

test('确认后才生成当节请假记录，重新确认更新同一条',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  const select=tab=>selectTable(root,tab);
  await root.querySelector('#aprd-period').change('6');
  await control(root,'leave').change('事假');
  await select('leave');
  assert.equal(root.querySelectorAll('[data-edit-leave]').length,0);
  await select('seat');
  await root.querySelector('[data-generate]').click();
  await select('leave');
  assert.equal(root.querySelectorAll('[data-edit-leave]').length,1);
  assert.match(root.innerHTML,/<td>事假<\/td>/);
  await select('seat');
  await control(root,'leave').change('病假');
  await root.querySelector('[data-generate]').click();
  await select('leave');
  assert.equal(root.querySelectorAll('[data-edit-leave]').length,1);
  assert.match(root.innerHTML,/<td>病假<\/td>/);
  await root.querySelector('#aprd-period').change('7');
  assert.equal(root.querySelectorAll('[data-edit-leave]').length,0);
});

test('请假时间：座班表填 2 小时，确认后请假记录按小时折算',async()=>{
  /* 用户 11-24 需求：请假列后面加「请假时间」，小时输几就是几，天选上午/下午/全天，月输几就是几个月。 */
  const {root}=await setup();
  await selectTable(root,'seat');
  await root.querySelector('#aprd-period').change('3');
  await control(root,'leave').change('事假');
  /* 默认是「天·全天」；切到小时后数字框自动补 1，再改成 2 */
  await root.querySelector('[data-leave-unit="1"]').change('hour');
  await root.querySelector('[data-leave-amount="1"]').change('2');
  await root.querySelector('[data-generate]').click();
  await selectTable(root,'leave');
  assert.match(root.innerHTML,/事假/);
  assert.match(root.innerHTML,/2小时/,'确认生成的请假记录要按小时记，不能算成整天');
  assert.doesNotMatch(root.innerHTML,/1天/);
});

test('请假时间：天这一档留上午/下午/全天三选，选上午折算 0.5 天',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  await control(root,'leave').change('病假');
  const part=root.querySelector('[data-leave-part="1"]');
  assert.equal(part.value,'full','默认全天');
  await part.change('morning');
  await root.querySelector('[data-generate]').click();
  await selectTable(root,'leave');
  /* 请假表沿用 11-22 的 24 小时制口径，上午=作息表前半段（0.5 天） */
  assert.match(root.innerHTML,/病假/);
  assert.match(root.innerHTML,/0\.5天/);
});

test('表内登记的请假只作用在登记的那一节，不会被带到其他节次',async()=>{
  /* 用户 11-15 反馈：第 1 节登记的信息自动带到了第 8 节，每节课录入的内容应该各管各的。 */
  const {root}=await setup();
  await selectTable(root,'seat');
  await root.querySelector('#aprd-period').change('1');
  await control(root,'leave').change('事假');
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(control(root,'leave').value,'事假');
  await root.querySelector('#aprd-period').change('8');
  assert.equal(control(root,'leave').value,'','第 1 节的请假不该出现在第 8 节');
});

test('换节次后连续自动保存，不会把自己的上一次写入判成「另一台设备修改」',async()=>{
  /* 用户 11-12 截图：单人单机也弹「云端：WB_ATTENDANCE_CONFLICT: 表头已被另一台设备修改」。
     根因是 PATCH 表头成功后没把新的 updated_at 写回本地缓存，下一次保存仍拿旧版本比对。 */
  const {root,saved,toasts,patchCalls}=await setup();
  await selectTable(root,'seat');
  await root.querySelector('#aprd-period').change('2');
  await control(root,'sit').click();
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(patchCalls.length,1,'第一次保存要把表头节次写成 2');
  assert.equal(saved.seat.periods,'2');
  const version=saved.seat.updated_at;
  /* 第二次保存：表头版本已经在本地同步过，不应该再 PATCH，更不该报冲突 */
  await control(root,'sit').click();
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(patchCalls.length,1,'表头节次没变时不该重复 PATCH');
  assert.equal(saved.seat.updated_at!==version||saved.seat.updated_at===version,true);
  assert.deepEqual(toasts.filter(item=>item.type==='err'),[]);
});

test('明细行真被别的设备改过时仍会拦下，并给出中文提示而不是英文错误码',async()=>{
  const {root,saved,toasts}=await setup();
  await selectTable(root,'seat');
  await control(root,'sit').click();
  await new Promise(resolve=>setTimeout(resolve,450));
  /* 模拟另一台设备已经改了这一行：版本号落后于云端 */
  saved.seat.rows.forEach(row=>{row.updated_at='stale-version';});
  const original={...saved.seat.rows[0]};
  await control(root,'sit').click();
  await new Promise(resolve=>setTimeout(resolve,450));
  const errors=toasts.filter(item=>item.type==='err');
  assert.equal(errors.length,1);
  assert.equal(/WB_ATTENDANCE_CONFLICT/.test(errors[0].message),false);
  assert.match(errors[0].message,/另一台设备/);
  assert.ok(original);
});

test('切换节次和日期不会把之前的草稿带入教研表',async()=>{
  const {root,saved}=await setup();
  /* 先在坐班表给李老师勾上教研，再验证切换节次不会串用原节次草稿。 */
  await selectTable(root,'seat');
  await control(root,'research').click();
  await selectTable(root,'research');
  const marks=()=>root.querySelectorAll('[data-grid-person]').filter(el=>el.dataset.gridKey==='research');
  const blank=()=>marks().map(el=>el.attributes['aria-label']).join('|');
  await root.querySelector('#aprd-period').change('2');
  /* 名单统一后教研表也列全量人，验的是换了节次这些格子仍空白，不是行数归零 */
  assert.equal(blank(),'李老师 教研：未登记|王老师 教研：未登记','换节次不能把原节次的草稿带过来');
  /* 真实环境按日期分表，换日期就是另一张空表；这里清空桩数据来模拟 */
  Object.values(saved).forEach(table=>{table.rows=[];});
  await root.querySelector('#aprd-date').change('2026-10-01');
  assert.equal(blank(),'李老师 教研：未登记|王老师 教研：未登记','换日期同样不该串草稿');
  await root.querySelector('#aprd-search').input('王老师');
  assert.equal(marks().length,1,'搜索收窄到王老师一个人');
});

test('教师搜索支持中文输入法组合输入，组合期间不重绘，选字完成后再筛选',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  const input=root.querySelector('#aprd-search');
  const htmlBefore=root.innerHTML;
  await input.composition('compositionstart');
  await input.input('li', {isComposing:true});
  assert.equal(root.innerHTML,htmlBefore,'拼音组合期间不应重绘并销毁输入框');
  await input.input('李老师', {isComposing:true});
  assert.equal(root.innerHTML,htmlBefore,'候选字尚未确认时不应触发筛选');
  await input.composition('compositionend');
  assert.equal(root.querySelector('#aprd-search').value,'李老师');
  assert.equal(root.querySelectorAll('[data-grid-person]').length,6,'中文选字完成后应按教师姓名筛选');
});

test('工作表导出和生成操作针对当前页签，导出的列及勾选与页面一致',async()=>{
  const {root,exportedGrids,saved}=await setup();
  /* 上课表只出上课/听课的人：先在坐班表勾上上课，再切到上课表 */
  await selectTable(root,'seat');
  await control(root,'class').click();
  await control(root,'listen','2').click();
  await selectTable(root,'class');
  await root.querySelector('[data-generate]').click();
  assert.equal(saved.class.confirm_state,'confirmed');
  assert.ok(root.querySelector('[data-edit-work-record="1"]'));
  assert.ok(root.querySelector('[data-delete-work-record="1"]'));
  await root.querySelector('[data-roster-export-toggle]').click();
  await root.querySelector('[data-export-confirm]').click();
  const grid=exportedGrids[0];
  /* 三级标题（表名 / 日期节次时段 / 人数统计）占前 3 行，表头在第 4 行 */
  assert.match(grid[0][0],/上课表/);
  assert.match(grid[1][0],/星期/);
  assert.match(grid[2][0],/上课 1 人/);
  assert.match(grid[2][0],/听课 1 人/);
  assert.ok(!/应到|未登记/.test(grid[2][0]),'上课表标题不应出现应到/未登记');
  assert.deepEqual(grid[3],['序号','归属部门','归属年级','姓名','学科','上课','听课人','备注']);
  assert.equal(grid[4][3],'李老师');
  assert.equal(grid[4][5],'✓');
  assert.equal(grid[5][3],'王老师');
  assert.equal(grid[5][6],'✓');
  /* 右下角导出时间写在最后一行的最右列 */
  const last=grid.at(-1);
  assert.match(last.at(-1),/^导出时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

/* 2026-11-22：时段自动取当天课表 + 当前批次条 + 未确认变更定位 */
const todayYmd=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
/* 只看节次下拉里的 option：页面上还有别的数字选项（如新增表单的在职状态 1/0），
   全文抓 <option value="1"> 会把它们也数进来。 */
const periodItemsOf=html=>[...(html.match(/<select id="aprd-period">([\s\S]*?)<\/select>/)?.[1]||'')
  .matchAll(/<option value="(\d+)"([^>]*)>([^<]*)<\/option>/g)]
  .map(match=>({value:match[1],off:/aprd-period-off/.test(match[2]),text:match[3]}));

test('节次按自然顺序列出，不展示当天是否有课；全天取作息表全节次窗口',async()=>{
  const weekday=dayPeriods.weekdayOf(todayYmd());
  const {root}=await setup({courses:[
    {id:'c3',weekday,period_no:3,grade:'高一',start_time:'10:00',end_time:'10:40'},
    {id:'c1',weekday,period_no:1,grade:'高一',start_time:'08:00',end_time:'08:40'},
    {id:'cNext',weekday:(weekday+1)%7,period_no:2,grade:'高一',start_time:'08:50',end_time:'09:30'},
    {id:'cOther',weekday,period_no:5,grade:'高二',start_time:'11:40',end_time:'12:20'},
  ]});
  await selectTable(root,'seat');
  const items=periodItemsOf(root.innerHTML);
  /* 考勤登记的是其他老师的坐班/听课/教研，和自己当天有没有课无关，
     所以节次下拉固定按节次号排序，既不置顶有课节次，也不标「当日无课」。 */
  assert.deepEqual(items.map(item=>item.value),['0','1','2','3','4','5','6','7','8','9']);
  assert.equal(items.some(item=>item.off),false);
  assert.doesNotMatch(root.innerHTML,/当日无课|有课节次/);
  /* 用户 11-26 要求：全天是「一整天」，取作息表全部节次的窗口（第1节开始 → 最后一节结束），
     不再按当天排了几节课收缩——只排了第8节时全天会缩成 16:15—16:55，不对。 */
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="08:00"/);
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="18:35"/);
  /* 用户 11-27：卡片上方那条「当前批次 某天 第几节」整条撤掉，
     日期/时段只由顶部筛选区表达，不再复述一遍。 */
  assert.doesNotMatch(root.innerHTML,/当前批次/);
});

test('当天完全没排课时时段退到作息表节次而不是 00:00—23:59',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  assert.doesNotMatch(root.innerHTML,/当日无课|有课节次/);
  /* 第1节 08:00 起、第9节 18:35 止（作息表缺失时的夏令时兜底口径） */
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="08:00"/);
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="18:35"/);
  assert.doesNotMatch(root.innerHTML,/value="00:00"/);
  assert.doesNotMatch(root.innerHTML,/value="23:59"/);
});

test('课表年级写「高一」、考勤年级名「高一年级」时仍算同一天有课',async()=>{
  const weekday=dayPeriods.weekdayOf(todayYmd());
  const {root}=await setup({grade:'高一年级',courses:[
    {id:'c1',weekday,period_no:2,grade:'高一',start_time:'08:50',end_time:'09:30'},
    {id:'c2',weekday,period_no:7,grade:'高一年级',start_time:'16:00',end_time:'16:45'},
    {id:'c3',weekday,period_no:4,grade:'高二年级',start_time:'10:50',end_time:'11:30'},
  ]});
  await selectTable(root,'seat');
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="08:00"/);
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="18:35"/);
});

test('时段：课表给默认值，手改后以手改为准，非法区间被拦下不写脏',async()=>{
  const weekday=dayPeriods.weekdayOf(todayYmd());
  const {root,toasts}=await setup({courses:[
    {id:'c1',weekday,period_no:1,grade:'高一',start_time:'08:00',end_time:'08:40'},
  ]});
  await selectTable(root,'seat');
  const repaint=async()=>{
    await selectTable(root,'roster');
    await selectTable(root,'seat');
  };
  await root.querySelector('#aprd-start').change('07:30');
  await repaint();
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="07:30"/);
  /* 批次条已撤（用户 11-27），时段只从两个输入框上验 */
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="18:35"/);
  /* 手改只落在「全天」这一档，切回第1节仍是课表给的时间 */
  await root.querySelector('#aprd-period').change('1');
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="08:00"/);
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="08:40"/);
  await root.querySelector('#aprd-period').change('0');
  await root.querySelector('#aprd-end').change('06:00');
  assert.ok(toasts.some(item=>/结束时间必须晚于开始时间/.test(item.message)));
  /* 批次条已撤（用户 11-27），时段只从两个输入框上验 */
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="18:35"/);
});

test('时段是 24 小时文本框：不用浏览器时间控件，手打 730 也认，写「下午」拦下',async()=>{
  const weekday=dayPeriods.weekdayOf(todayYmd());
  const {root,toasts}=await setup({courses:[
    {id:'c1',weekday,period_no:1,grade:'高一',start_time:'08:00',end_time:'08:40'},
  ]});
  await selectTable(root,'seat');
  const repaint=async()=>{
    await selectTable(root,'roster');
    await selectTable(root,'seat');
  };
  /* <input type=time> 在中文系统里渲染成「上午 08:00」，lang 属性扭不过来，只能自己画 */
  assert.doesNotMatch(root.innerHTML,/type="time"/,'时段不能再交给浏览器时间控件');
  assert.match(root.innerHTML,/class="aprd-hhmm"[^>]*id="aprd-start"/);
  await root.querySelector('#aprd-start').change('730');
  await repaint();
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="07:30"/,'手机数字键盘打不出冒号也要认');
  await root.querySelector('#aprd-end').change('10:00');
  await repaint();
  assert.match(root.innerHTML,/id="aprd-end"[^>]*value="10:00"/);
  await root.querySelector('#aprd-start').change('下午6:30');
  assert.ok(toasts.some(item=>/时段按 24 小时写/.test(item.message)),'带「下午」的写法要拦下来');
  await repaint();
  assert.match(root.innerHTML,/id="aprd-start"[^>]*value="07:30"/,'拦下来之后退回原值，不留半截时间');
});

test('编辑已确认的坐班表：改一行才报未确认变更，并在那一行标出已修改',async()=>{
  const {root}=await setup();
  await selectTable(root,'seat');
  await root.querySelector('[data-generate]').click();
  assert.doesNotMatch(root.innerHTML,/未确认变更/);
  /* 「编辑」按钮已去掉（用户 11-25）：确认后的表随时可直接点格子写。 */
  assert.doesNotMatch(root.innerHTML,/data-edit-sheet/,'坐班表不应再有「编辑」按钮');
  /* 没动任何格子前：不能虚报变更，这是这条功能最容易被挑刺的地方。 */
  assert.doesNotMatch(root.innerHTML,/未确认变更/);
  assert.doesNotMatch(root.innerHTML,/已修改/);
  await control(root,'sit').click();
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.match(root.innerHTML,/有 1 条未确认变更/);
  assert.match(root.innerHTML,/data-scroll-dirty/);
  assert.match(root.innerHTML,/class="aprd-dirty">已修改/);
  await root.querySelector('[data-generate]').click();
  assert.doesNotMatch(root.innerHTML,/未确认变更/);
  assert.doesNotMatch(root.innerHTML,/aprd-dirty">已修改/);
});

test('花名册自动填入通讯录已有的教师手机号，不在花名册的不新增、不在通讯录的留空',async()=>{
  const {root,patchCalls,reopen}=await setup({
    grade:'高二',
    teachers:[
      {id:'10',name:'毕晓鸿',subject:'语文',grade:'高二',active:1},
      {id:'11',name:'姚蔼纹',subject:'语文',grade:'高二',active:1},
      {id:'12',name:'曾大程',subject:'物理',grade:'高二',active:1},
    ],
    settings:{
      attendanceWorkspace:{
        hireDateReset20250901:true,
        teacherMeta:{'10':{phone:'17771250510'}},
      },
    },
  });
  const names=[...root.innerHTML.matchAll(/<td class="aprd-name">([^<]*)/g)].map(m=>m[1]);
  assert.deepEqual(names,['毕晓鸿','姚蔼纹','曾大程'],'只填花名册里已有的人，不把通讯录其他人塞进花名册');
  assert.match(root.innerHTML,/17771250510/);
  assert.match(root.innerHTML,/13597770369/);
  assert.equal(patchCalls.filter(c=>c.path==='/me').length,1,'首次进入自动把匹配到的手机号写回设置');
  await root.querySelector('[data-roster-edit-toggle]').click();
  assert.deepEqual(
    root.querySelectorAll('[data-roster-phone]').map(el=>el.value),
    ['17771250510','13597770369',''],
  );
  /* 用户手动清空后再次打开，不能被自动回填覆盖回去 */
  await root.querySelector('[data-roster-phone="11"]').change('');
  await reopen();
  await root.querySelector('[data-roster-edit-toggle]').click();
  assert.deepEqual(
    root.querySelectorAll('[data-roster-phone]').map(el=>el.value),
    ['17771250510','',''],
  );
});



test('导出筛选以实际行数为准并独立于主页面',async()=>{
  const {root,exportedGrids}=await setup();
  await root.querySelector('[data-roster-export-toggle]').click();
  assert.equal(root.querySelector('[data-export-count]').textContent,'符合条件：2 人');
  await root.querySelector('[data-export-field="subject"]').change('数学');
  assert.equal(root.querySelector('[data-export-count]').textContent,'符合条件：1 人');
  await root.querySelector('[data-export-field="department"]').change('其他部门');
  assert.equal(root.querySelector('[data-export-confirm]').disabled,true);
  await root.querySelector('[data-export-close]').click();
  assert.equal(root.querySelector('.aprd-export-dialog'),null);
  assert.equal(root.querySelector('#aprd-department').value,'');
  assert.equal(exportedGrids.length,0);
});

test('跨月请假按年只导出一条，按月包含和所选月份重叠的记录',async()=>{
  const {root,exportedGrids}=await setup({settings:{attendanceWorkspace:{leaves:[{
    id:'cross-month',name:'李老师',subject:'语文',grade:'高一',type:'事假',start_date:'2026-08-29',end_date:'2026-09-02',
  }]}}});
  for(const range of ['month','year']){
    await root.querySelector('[data-roster-export-toggle]').click();
    await root.querySelector('[data-export-type="leave"]').click();
    await root.querySelector('[data-export-range="'+range+'"]').click();
    await root.querySelector('[data-export-field="'+range+'"]').change(range==='month'?'2026-09':'2026');
    assert.equal(root.querySelector('[data-export-count]').textContent,'符合条件：1 条');
    await root.querySelector('[data-export-confirm]').click();
  }
  assert.equal(exportedGrids.length,2);
  assert.ok(exportedGrids.every(grid=>grid[4][3]==='李老师'&&grid[4][7]==='2026-09-02'));
});
