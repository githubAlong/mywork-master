import { api, classPicker, esc, toast, confirmDialog, saveBlob } from './core.js';
import { icon } from './ui.js';
import { createSlot } from './attday.js';
import { makeXlsx } from './attendance.js';
import { voiceSheet } from './attvoice.js';
import { cleanPeriodTime, getCanonicalPeriodNumber, normalizeTimetablePeriods } from './timetable-periods.mjs';
import { dayTimeRange, sameGrade } from './attendance-day-periods.mjs';
import { parseRosterFile, parseRosterText } from './roster-batch.mjs';
import { readXlsx, readDelimited } from './xlsx-lite.js';
import { ROSTER_SUBJECTS } from './roster-structure.mjs';
import { applyDefaultRosterPhones, lookupRosterPhone } from './roster-phones.mjs';
import { keeperForDailySlot, normalizeTeacherName, normalizeSubject } from './attendance-domain.mjs';
import {
  DEFAULT_PERIODS, LEAVE_TYPES, ATTENDANCE_COLUMNS, buildAttendanceExportGrid, calculateLeaveDuration, formatLeaveDuration,
  nextTriState, activeLeavesFor, deriveRosterState, calculateDailySummary,
  matchesAttendancePeriod, deriveTableGridState, updateTeacherGrid, mergeTeacherGridRows, matchesGridTeacher, paginateExportGrid,
  splitAttendanceExportGrid, resolveSingleGridState,
  SUMMARY_COUNT_FIELDS, attendanceSummaryTotals, attendanceSummaryMonthBounds, summarizeAttendanceMonth,
  updateAttendanceSummaryRow, importAttendanceSummary, leaveDayParts, leaveDayPartLabel,
  LEAVE_TIME_UNITS, LEAVE_TIME_PARTS, normalizeLeaveTime, formatLeaveTime, leaveTimeFromRecord,
} from './attendance-prd-domain.mjs';

const TABS = [
  ['roster','花名册'],['seat','坐班表'],['class','上课表'],
  ['research','教研表'],['leave','请假表'],['summary','汇总表'],
];
/* 各表只显示本表相关的状态列（用户 11-15 规定）：坐班表是数据源、全量显示，
   上课表只看上课/听课，教研表只看教研/请假；数据仍来自同一份坐班记录。 */
const GRID_STATE_COLUMNS = { seat:['sit','class','listen','research','leave'], class:['sit','class','listen','research','leave'], research:['sit','class','listen','research','leave'] };
/* 用户 11-22 要求：坐班表和上课表、教研表默认展示一模一样。
   展示列统一取坐班表那套状态列；本表能直接勾选的格子仍按 GRID_STATE_COLUMNS 归属走，
   不属于本表的格子只读回显当天坐班总表的状态，避免出现第二条写入路径。 */
const SHEET_STATE_COLUMNS = GRID_STATE_COLUMNS.seat;
const GRID_STATE_LABELS = { sit:'坐班', class:'上课', listen:'听课', research:'教研', leave:'请假' };
/* 用户 11-23 要求：一个人同一节只能有一个状态。四列勾选项按这个优先级裁决，
   和 attendance-prd-domain.mjs 里单表内的顺序保持一致，谁先看谁后看都算得出同一个赢家。 */
const GRID_STATE_PRIORITY = ['class', 'sit', 'listen', 'research'];
const GRID_STATE_OWNERS = { sit:['seat'], class:['seat','class'], listen:['seat','class'], research:['seat','research'] };
const TYPE = { seat:'seat', class:'class', research:'research' };
const SHEET_LABELS = { seat:'坐班表', class:'上课表', research:'教研表', leave:'请假表', summary:'汇总表' };
const DEFAULT_HIRE_DATE = '2025-09-01';
const formatHireDate = (value) => {
  const m = String(value || '').trim().match(/^(\d{4})-0?(\d{1,2})-0?(\d{1,2})$/);
  return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : String(value || '');
};
const TODAY = () => new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
const rowData = (r) => r?.data && typeof r.data === 'object' ? r.data : {};
const objectValue = (value) => {
  if (value && typeof value === 'object') return value;
  try { const parsed = JSON.parse(String(value || '')); return parsed && typeof parsed === 'object' ? parsed : {}; }
  catch { return {}; }
};
/* 按键名排序后再序列化：判断「云端这行和本地这行内容是否一模一样」用，
   顺序不同不能算不同，否则每次都会误判成真冲突。 */
const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => { out[key] = stableValue(value[key]); return out; }, {});
  }
  return value;
};
const SUMMER_SCHEDULE = '夏令时课表';
const WINTER_SCHEDULE = '冬令时课表';
const FALLBACK_PERIOD_TIMES = {
  [SUMMER_SCHEDULE]: {
    0:['07:00','07:50'],1:['08:00','08:45'],2:['08:55','09:40'],3:['09:50','10:35'],
    4:['10:55','11:40'],5:['14:10','14:55'],6:['15:05','15:50'],7:['16:00','16:45'],
    8:['16:55','17:40'],9:['17:50','18:35'],10:['19:00','19:45'],
  },
  [WINTER_SCHEDULE]: {
    0:['07:20','08:00'],1:['08:00','08:40'],2:['08:50','09:30'],3:['10:00','10:40'],
    4:['10:50','11:30'],5:['11:40','12:20'],6:['14:10','14:50'],7:['15:20','16:00'],
    8:['16:15','16:55'],9:['17:05','17:45'],10:['19:10','19:55'],
  },
};
const escAttr = esc;

async function chooseResearchAttendees(members, selected = members){
  return new Promise(resolve=>{
    const chosen=new Set(selected);
    const dialog=document.createElement('div');dialog.className='aprd-dialog';
    dialog.innerHTML='<div class="aprd-editor"><h3>教研签到 · 勾选到场教师</h3><div class="aprd-check-list">'+members.map(name=>'<label style="display:flex;grid-template-columns:auto 1fr;align-items:center"><input type="checkbox" value="'+esc(name)+'" '+(chosen.has(name)?'checked':'')+'> '+esc(name)+'</label>').join('')+'</div><div class="aprd-foot"><button data-cancel>取消</button><button class="primary" data-ok>确定登记</button></div></div>';
    document.body.append(dialog);
    dialog.querySelector('[data-cancel]').onclick=()=>{dialog.remove();resolve(null);};
    dialog.querySelector('[data-ok]').onclick=()=>{const picked=[...dialog.querySelectorAll('input:checked')].map(x=>x.value);dialog.remove();resolve(picked);};
  });
}


export async function renderAttendancePRD(root, { grade: initialGrade = '', tab: initialTab = '' } = {}) {
  let grades = [], grade = initialGrade, rosterTeachers = [];
  let allGrades = !initialGrade, department = '';
  let date = TODAY(), period = 0, tab = TABS.some(([id]) => id === initialTab) ? initialTab : 'roster', search = '', subject = '';
  let orgDepartments = [], orgSubjects = [];
  let isComposingSearch = false;
  let teachers = [], allTeachers = [], tables = [], details = {}, leaveRecords = [], prefs = {};
  let timetableSettings = {}, timetableCourses = [], timetablePeriods = [], periodTimeEdits = {};
  let generating = false, editingSheet = '', rosterEditing = false;
  /* 坐班/上课/教研/请假/汇总表默认只读、操作区全部上移；仅在编辑模式开放新建、修改、删除及确认生成。 */
  const TOP_EDIT_TABS = new Set(['seat', 'class', 'research', 'leave', 'summary']);
  const isTopEditTab = type => TOP_EDIT_TABS.has(type);
  const TOP_CONTROL_TABS = new Set([...TOP_EDIT_TABS, 'roster']);
  const isTopControlsTab = type => TOP_CONTROL_TABS.has(type);
  let topEditTab = '';
  const isTopEditOpen = type => topEditTab === type;
  let seatEditSnapshot = null;
  /* 查看周期：日 = 当天逐节录入；月 / 年 = 每人一行累计、只读回看，六张表共用同一个开关。
     汇总表例外：它的「按月」一直是可编辑可生成的月快照，只有「按年」退成只读累计。 */
  let viewPeriod = 'day', summaryMonth = date.slice(0,7), viewYear = date.slice(0,4);
  const viewPeriodFieldIds = {day:'aprd-date',month:'aprd-summary-month',year:'aprd-view-year'};
  let monthly = null, rangeState = null;
  const summaryDrafts = new Map();
  const isMonthlySummary = type => type==='summary' && viewPeriod==='month';
  /* 只读累计视图：非汇总表切到月/年就是累计，汇总表只有年是累计。 */
  const isRangeView = type => type==='summary' ? viewPeriod==='year' : viewPeriod!=='day';
  const monthKey = () => grade+'|'+summaryMonth;
  const summaryDraftKey = () => isMonthlySummary('summary') ? monthKey() : grade+'|'+date;
  const resultKey = type => isMonthlySummary(type) ? 'summary:month' : type==='summary' ? type : type+':'+period;
  // 请假与汇总没有独立的工作表表头，随当前年级和日期的坐班表同步。
  const resultTableType = type => TYPE[type] || 'seat';
  const confirmedResult = type => {
    const table=isMonthlySummary(type) ? (monthly?.key===monthKey()?monthly.table:null) : details[resultTableType(type)];
    return objectValue(table?.meta).workspace_results?.[resultKey(type)];
  };
  const editKey = type => (type==='summary' ? summaryDraftKey() : grade+'|'+date)+'|'+resultKey(type);
  const isEditing = type => editingSheet===editKey(type);
  /* 「编辑」按钮已全部去掉（用户 11-25）：坐班/上课/教研的表格随时可直接点写，
     第一次写已确认的表时自动切回「编辑中」，确认生成语义保持不变。 */
  const beginSheetEdit = type => { if (TYPE[type] && confirmedResult(type) && !isEditing(type)) editingSheet = editKey(type); };
  const editConfirmedSheet = () => {
    if (confirmedResult(tab)) editingSheet=editKey(tab);
  };
  /* 生成请假表后，请假页只显示所选日期的请假记录；点「查看全部」恢复。 */
  let leaveOnlyDate = date;
  let watermarkOn = false, watermarkText = '';
  let exportSession = null;
  const draftCache = new Map();
  const currentScheduleType = () => {
    try {
      const saved = objectValue(typeof window !== 'undefined' ? window.localStorage?.getItem('wb_timetable_view_v1') : '');
      return saved.type === WINTER_SCHEDULE ? WINTER_SCHEDULE : SUMMER_SCHEDULE;
    } catch { return SUMMER_SCHEDULE; }
  };
  const periodTimeOf = (number, selectedGrade = grade, selectedDate = date) => {
    const periodNo = Number(number);
    const scheduleType = currentScheduleType();
    const periodTimes = objectValue(timetableSettings.periodTimes);
    const periodDefinitions = objectValue(timetableSettings.periodDefinitions);
    const courseTypes = objectValue(timetableSettings.courseTypes);
    const definitionRows = [
      ...(Array.isArray(periodDefinitions[scheduleType + '|' + selectedGrade]) ? periodDefinitions[scheduleType + '|' + selectedGrade] : []),
      ...(Array.isArray(periodDefinitions[scheduleType + '|全部']) ? periodDefinitions[scheduleType + '|全部'] : []),
    ];
    const configuredPeriod = definitionRows.find(item => Number(item.period_no) === periodNo);
    const normalizedPeriods = normalizeTimetablePeriods(timetablePeriods, {periodTimes,scheduleType});
    const sharedPeriod = normalizedPeriods.find(item =>
      Number(getCanonicalPeriodNumber(item,{periodTimes,scheduleType}) ?? item.period_no) === periodNo
    );
    const course = timetableCourses.find(item => {
      const active = (!item.start_date || selectedDate >= String(item.start_date).slice(0,10))
        && (!item.end_date || selectedDate <= String(item.end_date).slice(0,10));
      const itemType = courseTypes[String(item.id)] || SUMMER_SCHEDULE;
      const itemPeriod = getCanonicalPeriodNumber(item,{periodTimes,scheduleType});
      return active && itemType === scheduleType
        && sameGrade(item.grade, selectedGrade)
        && Number(itemPeriod) === periodNo
        && cleanPeriodTime(item.start_time) && cleanPeriodTime(item.end_time);
    });
    const override = objectValue(periodTimes[scheduleType])?.[String(periodNo)] || {};
    const fallback = FALLBACK_PERIOD_TIMES[scheduleType]?.[periodNo] || [];
    const defaultPeriod = DEFAULT_PERIODS.find(item => Number(item.no) === periodNo) || {};
    const start = cleanPeriodTime(override.start_time) || cleanPeriodTime(course?.start_time)
      || cleanPeriodTime(configuredPeriod?.start_time) || cleanPeriodTime(sharedPeriod?.start_time)
      || fallback[0] || cleanPeriodTime(defaultPeriod.start) || '08:00';
    const end = cleanPeriodTime(override.end_time) || cleanPeriodTime(course?.end_time)
      || cleanPeriodTime(configuredPeriod?.end_time) || cleanPeriodTime(sharedPeriod?.end_time)
      || fallback[1] || cleanPeriodTime(defaultPeriod.end) || '08:45';
    const editKey = [selectedDate,scheduleType,selectedGrade,periodNo].join('|');
    const edited = periodTimeEdits[editKey];
    return edited ? [edited.start || start, edited.end || end] : [start,end];
  };
  const resolvePeriodRange = (number, selectedGrade = grade, selectedDate = date) => {
    const periodNo = Number(number);
    if (periodNo !== 0) return periodTimeOf(periodNo,selectedGrade,selectedDate);
    /* 全天 = 作息表里全部节次的窗口（冬令时 08:00—17:45），固定按课表算。
       以前取「当天真正排了课的节次的最早—最晚」，只排了一节课时全天就缩成那一节
       （用户 11-26 反馈全天显示 16:15—16:55）；全天是一整天，不该随当天课多课少变。
       手改过全天的话仍以手改为准。 */
    const times = DEFAULT_PERIODS.map(item => {
      const [start,end] = periodTimeOf(item.no,selectedGrade,selectedDate);
      return { no:item.no, start, end };
    });
    const derived = dayTimeRange(times) || ['00:00','23:59'];
    const edited = periodTimeEdits[[selectedDate,currentScheduleType(),selectedGrade,0].join('|')];
    return edited ? [edited.start || derived[0], edited.end || derived[1]] : derived;
  };
  let busy = false;
  const loadMonth = async () => {
    const state = {key:monthKey(), loading:true};
    const month=summaryMonth, selectedGrade=grade;
    const roster=teachers, leaves=leaveRecords;
    monthly=state;
    paint();
    try {
      const tables = await api.get('/attendance',{grade:selectedGrade,month,include_rows:'1'});
      if(monthly!==state) return;
      const {start} = attendanceSummaryMonthBounds(month);
      state.table=keeperForDailySlot(tables,start,selectedGrade,'seat');
      state.rows=summarizeAttendanceMonth({month,grade:selectedGrade,teachers:roster,tables,leaveRecords:leaves});
    } catch(error) {
      state.error=attendanceErrorText(error);
    } finally {
      state.loading=false;
      if(monthly===state && tab==='summary' && isMonthlySummary(tab) && state.key===monthKey())paint();
    }
  };
  const load = async () => {
    if (busy) return; busy = true;
    try {
      const [g, roster, me, courses, periods, departments, subjects] = await Promise.all([
        api.get('/grades'), api.get('/teachers',{active:'all'}),
        api.get('/me').catch(()=>({user:{settings:{}},settings:{}})),
        api.get('/courses').catch(()=>[]), api.get('/periods').catch(()=>[]),
        api.get('/departments').catch(()=>null), api.get('/org/subjects').catch(()=>null),
      ]);
      orgDepartments = departments?.list || [];
      orgSubjects = (subjects?.list || []).map(item=>item.name).filter(Boolean);
      rosterTeachers = roster.list || [];
      grades = [...new Set([...(g.grades || []),...rosterTeachers.map(t=>t.grade).filter(Boolean)])];
      if(!grades.includes(grade)){grade=grades[0] || '';allGrades=true;}
      allTeachers = rosterTeachers.filter(t=>t.grade===grade);
      teachers = allTeachers.filter(t => Number(t.active ?? 1) === 1);
      tables = grade ? await api.get('/attendance',{grade,sheet_date:date}) || [] : [];
      const userSettings = objectValue(me.user?.settings ?? me.settings);
      timetableSettings = objectValue(userSettings.timetable);
      timetableCourses = Array.isArray(courses) ? courses : [];
      timetablePeriods = Array.isArray(periods) ? periods : [];
      prefs = objectValue(userSettings.attendanceWorkspace);
      if (!prefs.hireDateReset20250901) {
        const existingMeta = prefs.teacherMeta && typeof prefs.teacherMeta === 'object' ? prefs.teacherMeta : null;
        const needsUpdate = existingMeta && Object.values(existingMeta).some(item =>
          item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'hireDate') && item.hireDate !== DEFAULT_HIRE_DATE);
        if (needsUpdate) {
          const teacherMeta = Object.fromEntries(Object.entries(existingMeta).map(([id, item]) => [
            id, item && typeof item === 'object' ? { ...item, hireDate: DEFAULT_HIRE_DATE } : item,
          ]));
          await savePrefs({ teacherMeta, hireDateReset20250901: true });
        }
      }
      if (!prefs.rosterPhonesFilled20261204) {
        const { teacherMeta, changed } = applyDefaultRosterPhones(rosterTeachers, prefs.teacherMeta || {});
        if (changed) {
          await savePrefs({ teacherMeta, rosterPhonesFilled20261204: true });
        }
      }
      leaveRecords = Array.isArray(prefs.leaves) ? prefs.leaves : [];
      details = {};
      for (const type of ['seat','class','research']) {
        const t = tables.find(x => (x.sheet_type || x.kind) === type && !x.deleted_at);
        if (t) details[type] = await api.get('/attendance/'+t.id);
      }
      if(isRangeView(tab))await loadRange();
      else if(isMonthlySummary(tab))await loadMonth();
      else paint();
    } catch(e) {
      const msg = String(e?.message || '考勤数据加载失败');
      const authExpired = e?.code === 401 || e?.status === 401 || /请先登录|登录已过期/.test(msg);
      root.innerHTML = '<div class="att-work-error">'
        + '<div>'+esc(msg)+'</div>'
        + '<div style="display:flex;gap:10px;margin-top:6px">'
        + (authExpired ? '<button type="button" class="btn primary sm" data-att-relogin>重新登录</button>' : '')
        + '<button type="button" class="btn'+(authExpired ? '' : ' primary')+' sm" data-att-retry>重新加载</button>'
        + '</div></div>';
      root.querySelector('[data-att-retry]')?.addEventListener('click',()=>{ load(); });
      root.querySelector('[data-att-relogin]')?.addEventListener('click',()=>{
        try { window.dispatchEvent(new Event('wb:signout')); } catch {}
      });
    } finally { busy = false; }
  };
  /* 保存后要把结果同步到下面的名单：load 一次要拉六个接口，
     上一次还没回来时再调会被 busy 挡回去，名单就停在旧数据上。这里等它空下来再拉。 */
  const reloadRoster = async () => {
    for (let i = 0; i < 40 && busy; i += 1) await new Promise(resolve => setTimeout(resolve, 80));
    await load();
  };
  /* 保存完把那一行滚进视野并闪一下，用户一眼能看到刚存进去的人落在哪一行。 */
  const flashRosterRow = name => {
    const label = String(name || '').trim();
    if (!label) return;
    const row = [...root.querySelectorAll('.aprd-table-wrap tbody tr')]
      .find(tr => String(tr.querySelector('.aprd-name')?.textContent || '').trim() === label);
    if (!row) return;
    row.classList.add('aprd-row-flash');
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => row.classList.remove('aprd-row-flash'), 1600);
  };
  const savePrefs = async (patch) => {
    const next = {...prefs,...patch};
    const result = await api.patch('/me',{settings:{attendanceWorkspace:next}});
    prefs = result?.user?.settings?.attendanceWorkspace || next;
  };
  const getTable = async (type, { seedClass = true } = {}) => {
    let t = details[type];
    if (!t) {
      t = await createSlot({date,grade,type,period:String(period)});
      t = await api.get('/attendance/'+t.id);
      details[type] = t;
    }
    if (type === 'class' && seedClass) {
      const rows = Array.isArray(t.rows) ? t.rows.slice() : [];
      let changed = false;
      for (const teacher of teachers) {
        const hasPeriodRow = rows.some(row => {
          const data = rowData(row), record = data.__classRecord || {};
          return !data.__deleted && row.teacher === teacher.name
            && Number(record.period ?? period) === Number(period);
        });
        if (hasPeriodRow) continue;
        let row = rows.find(item => item.teacher === teacher.name
          && !rowData(item).__classRecord && !rowData(item).__deleted);
        if (!row) {
          row = {teacher:teacher.name,subject:teacher.subject||'',data:{}};
          rows.push(row);
        }
        row.data = {...rowData(row),__classRecord:{
          class_name:'',period:Number(period),status:'u',listeners:[],remark:'',
        }};
        changed = true;
      }
      if (changed) {
        await saveRows('class',t,rows);
        t = await api.get('/attendance/'+t.id);
        details[type] = t;
      }
    }
    return t;
  };
  /* 表头版本就地同步：PATCH 表头、写明细（表上有 touch 触发器，已确认的表还会改
     meta.confirm_dirty）都会推进云端的 updated_at。本地 details 里的版本号不跟着换，
     下一次保存就拿过期版本去比对，云端匹配 0 行，于是单人单机也弹
     「表头已被另一台设备修改」——自动保存一开就必撞。 */
  const syncHeader = (type, table, header) => {
    if (!header || !header.id) return table;
    Object.assign(table, header);
    if (type) details[type] = table;
    return table;
  };
  /* 保存串行化：自动保存的 350ms 防抖回调和「切页签/节次前落盘」会撞在一起，
     两个请求拿同一个表头版本，后一个必然被判成冲突。排队执行，谁都不用抢。 */
  let saveQueue = Promise.resolve();
  const queueSave = (task) => {
    const run = saveQueue.then(task, task);
    saveQueue = run.then(() => null, () => null);
    return run;
  };
  /* 云端冲突原文（WB_ATTENDANCE_CONFLICT: …）不该直接怼到用户脸上：
     表头版本对不上属内部时序问题，下面已自动重试；只有明细行真被别的设备改过
     才需要用户核对，那时候也必须说清「这次没保存」。 */
  const attendanceErrorText = (error) => {
    const text = String(error?.message || error || '');
    if (error?.conflictScope === 'rows') {
      return '这张考勤表刚在另一台设备上改过。为避免覆盖，本次未保存；请刷新后核对再改。';
    }
    if (/WB_ATTENDANCE_CONFLICT/.test(text)) {
      return '表头版本刚被更新过，已自动重新同步；如果反复出现，请刷新页面后再试。';
    }
    return text || '保存失败，请检查网络后重试';
  };
  const saveRows = async (type, table, rows, { alignPeriod = true } = {}) => {
    /* 保存成功后把云端的最新版本回填到本地缓存。
       表头、每一行都有自己的 updated_at，写入一次就全变；不回填的话，
       下一次点击（或切回别的节次草稿）还拿旧版本去比对，
       刚被自己保存过的行会被判成「另一台设备改过」，与表头那条同源。 */
    const refreshSavedVersions = async () => {
      const fresh = await api.get('/attendance/'+table.id).catch(() => null);
      if (!fresh?.id) return;
      const header = {...fresh};
      delete header.rows;
      syncHeader(type, table, header);
      const byId = new Map((fresh.rows||[]).map(row=>[String(row.id), row]));
      const stamp = row => {
        const saved = row?.id ? byId.get(String(row.id)) : null;
        if (saved?.updated_at) row.updated_at = saved.updated_at;
      };
      (rows||[]).forEach(stamp);
      draftCache.forEach(cached=>(cached||[]).forEach(stamp));
      (details[type]?.rows||[]).forEach(stamp);
    };
    /* 写明细会让表头版本前进，所以表头节次要在写明细之前对齐，
       并且一律用云端最新版本号去比对。 */
    if (alignPeriod && String(table.periods || '') !== String(period)) {
      const patchHeader = (expected) => api.patch('/attendance/'+table.id,
        {expected_updated_at:expected || '',periods:String(period)});
      let header;
      try {
        header = await patchHeader(table.updated_at);
      } catch (error) {
        /* 版本号过期多半是刚被自己上一次保存推进的：表头只存节次这类元数据，
           不该因此打断录入 —— 取最新版本重试一次，仍失败才算真冲突。 */
        if (!/WB_ATTENDANCE_CONFLICT/.test(String(error?.message || error || ''))) throw error;
        const latest = await api.get('/attendance/'+table.id).catch(() => null);
        header = await patchHeader(latest?.updated_at || '');
      }
      /* 这一步不能省：PATCH 成功后云端 updated_at 已经变了，
         本地还留旧值的话，下一次保存必定再被判成冲突。 */
      syncHeader(type, table, header);
    }
    const payload = rows.map(r => ({id:r.id,teacher:r.teacher,subject:r.subject,data:rowData(r),expected_updated_at:r.updated_at || ''}));
    try {
      const res = await api.post('/attendance/'+table.id+'/rows',{rows:payload,dirty:true});
      if (Array.isArray(res?.ids)) rows.forEach((r,i)=>{ if(!r.id && res.ids[i]) r.id=res.ids[i]; });
      await refreshSavedVersions();
      return res;
    } catch (error) {
      if (!/WB_ATTENDANCE_CONFLICT/.test(String(error?.message || error || ''))) throw error;
      /* 版本冲突先比内容：如果云端每一行都和这次要写的一模一样，说明只是自己
         上一次保存把版本推进了（重复写同样的值），回填最新版本重发一次就行；
         内容真的不同才算「另一台设备改过」，那种才必须让用户核对。 */
      const latest = await api.get('/attendance/'+table.id).catch(() => null);
      if (latest?.id) {
        const byId = new Map((latest.rows||[]).map(row=>[String(row.id), row]));
        const identical = rows.every(row=>{
          if (!row.id) return true;
          const current = byId.get(String(row.id));
          if (!current) return false;
          return String(current.teacher||'')===String(row.teacher||'')
            && String(current.subject||'')===String(row.subject||'')
            && JSON.stringify(stableValue(current.data||{}))===JSON.stringify(stableValue(rowData(row)));
        });
        if (identical) {
          rows.forEach(row=>{
            const current = row.id ? byId.get(String(row.id)) : null;
            if (current?.updated_at) row.updated_at = current.updated_at;
          });
          const latestHeader = {...latest};
          delete latestHeader.rows;
          syncHeader(type, table, latestHeader);
          const retry = rows.map(r => ({id:r.id,teacher:r.teacher,subject:r.subject,data:rowData(r),expected_updated_at:r.updated_at || ''}));
          const res = await api.post('/attendance/'+table.id+'/rows',{rows:retry,dirty:true});
          if (Array.isArray(res?.ids)) rows.forEach((r,i)=>{ if(!r.id && res.ids[i]) r.id=res.ids[i]; });
          await refreshSavedVersions();
          return res;
        }
      }
      /* 明细行版本冲突才是真的「另一台设备改过」：留给用户核对，不能被自动重试掩盖。 */
      error.conflictScope = 'rows';
      throw error;
    }
  };
  const persistAndReload = async (type, rows, message='已保存') => queueSave(async () => {
    const t = await getTable(type);
    await saveRows(type,t,rows);
    toast(message,'ok'); await load();
  });
  /* 在职状态（用户 11-26 要求）：花名册是「整份名单」，在职和已停用都要列出来，
     否则把一个人改成停用后整行消失，用户会以为被删了，也没地方改回来。
     老数据没有 active 字段（v411 之前导入的名册），按「在职」算，所以默认全部在职。
     考勤四张表仍然只算在职的人，免得给已经走了的人排班。 */
  const isOnDuty = t => Number(t?.active ?? 1) !== 0;
  const rosterScope = () => allGrades && viewPeriod==='day' ? rosterTeachers : allTeachers;
  const deptOf = t => prefs.teacherMeta?.[String(t.id)]?.department || t.department || orgDepartments.find(item=>item.grades?.some(entry=>entry.name===t.grade))?.name || '高中部';
  const visibleRoster = () => rosterScope().filter(matchesSheetFilter);
  const noteOf = (t) => prefs.teacherMeta?.[String(t.id)]?.remark || '';
  const hireDateOf = (t) => {
    const meta = prefs.teacherMeta?.[String(t.id)];
    if (meta && Object.prototype.hasOwnProperty.call(meta, 'hireDate')) return meta.hireDate;
    return DEFAULT_HIRE_DATE;
  };
  const phoneOf = (t) => {
    const meta = prefs.teacherMeta?.[String(t.id)];
    if (meta && Object.prototype.hasOwnProperty.call(meta, 'phone')) return meta.phone;
    return lookupRosterPhone(t);
  };
  const setTeacherMeta = async (t, patch) => {
    const teacherMeta = {...(prefs.teacherMeta || {}),[String(t.id)]:{...(prefs.teacherMeta?.[String(t.id)] || {}),...patch}};
    const extra = {
      ...(Object.prototype.hasOwnProperty.call(patch || {}, 'hireDate') ? { hireDateReset20250901: true } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch || {}, 'phone') ? { rosterPhonesFilled20261204: true } : {}),
    };
    await savePrefs({teacherMeta, ...extra});
  };

  const draftKey = type => [grade,date,period,type].join('|');
  const cloneAttendanceRow = row => ({...row,data:{...rowData(row)}});
  const getDraftRows = type => {
    const key=draftKey(type);
    if(!draftCache.has(key)){
      const source=(details[type]?.rows||[]).map(cloneAttendanceRow);
      let rows=[];
      if(type==='seat')rows=source;
      else if(type==='class')rows=source.filter(row=>(!!rowData(row).__classRecord
        && Number(rowData(row).__classRecord.period??period)===Number(period)) || rowData(row).__teacherGrid?.[String(period)]);
      else if(type==='research')rows=source.filter(row=>(!!rowData(row).__research
        && matchesAttendancePeriod(rowData(row).__research.period_time,period)) || rowData(row).__teacherGrid?.[String(period)]);
      draftCache.set(key,rows);
    }
    const rows=draftCache.get(key);
    if(type==='seat'){
      for(const teacher of teachers)if(!rows.some(row=>row.teacher===teacher.name))
        rows.push({teacher:teacher.name,subject:teacher.subject||'',data:{__periods:{}}});
    }else if(type==='class'){
      for(const teacher of teachers){
        const exists=rows.some(row=>!rowData(row).__deleted&&row.teacher===teacher.name
          && Number(rowData(row).__classRecord?.period??period)===Number(period));
        if(!exists)rows.push({teacher:teacher.name,subject:teacher.subject||'',data:{__classRecord:{
          class_name:'',period:Number(period),status:'u',listeners:[],remark:'',
        }}});
      }
    }else if(type==='research'){
      const subjects=[...new Set(teachers.map(item=>String(item.subject||'').trim()).filter(Boolean))];
      for(const subjectName of subjects){
        const exists=rows.some(row=>!rowData(row).__deleted
          && String(rowData(row).__research?.subject||row.subject||row.teacher||'').trim()===subjectName
          && matchesAttendancePeriod(rowData(row).__research?.period_time,period));
        if(!exists){
          const members=teachers.filter(item=>String(item.subject||'').trim()===subjectName).map(item=>item.name);
          rows.push({teacher:subjectName,subject:subjectName,data:{__research:{
            subject:subjectName,period_time:(period===0?'全天':'第'+period+'节'),location:'',host:'',
            expected:members.length,attendees:[],absent:members,status:'待登记',remark:'',
          }}});
        }
      }
    }
    return rows;
  };
  const mergeDraftRows = (type,table,draftRows) => {
    const rows=(table.rows||[]).map(cloneAttendanceRow);
    if(type==='seat'){
      for(const draft of draftRows){
        let target=rows.find(row=>row.teacher===draft.teacher);
        if(!target){target=cloneAttendanceRow(draft);rows.push(target);}
        const data=rowData(target),draftData=rowData(draft),periods={...(data.__periods||{})};
        const periodValue=draftData.__periods?.[String(period)]||{};
        periods[String(period)]={...(periods[String(period)]||{}),...periodValue};
        target.data={...data,__periods:periods};
      }
    }else if(type==='class'){
      for(const draft of draftRows){
        const draftData=rowData(draft),record=draftData.__classRecord;
        if(!record)continue;
        let target=draft.id?rows.find(row=>String(row.id)===String(draft.id)):null;
        if(!target&&!draft.__draftNew)target=rows.find(row=>row.teacher===draft.teacher
          && Number(rowData(row).__classRecord?.period??period)===Number(period)
          && String(rowData(row).__classRecord?.class_name||'')===String(record.class_name||''));
        if(draftData.__deleted){
          if(target)target.data={...rowData(target),__deleted:true};
          else if(draft.id)rows.push(cloneAttendanceRow(draft));
          continue;
        }
        if(!target&&!draft.__draftNew)target=rows.find(row=>row.teacher===draft.teacher
          && !rowData(row).__classRecord&&!rowData(row).__deleted);
        if(target)target.data={...rowData(target),__classRecord:{...record}};
        else{
          const added=cloneAttendanceRow(draft);delete added.__draftNew;rows.push(added);
        }
      }
    }else if(type==='research'){
      for(const draft of draftRows){
        const draftData=rowData(draft),record=draftData.__research;
        if(!record)continue;
        let target=draft.id?rows.find(row=>String(row.id)===String(draft.id)):null;
        if(!target)target=rows.find(row=>!!rowData(row).__research
          && String(rowData(row).__research.subject||row.subject||row.teacher||'').trim()===String(record.subject||'').trim()
          && matchesAttendancePeriod(rowData(row).__research.period_time,period));
        if(draftData.__deleted){if(target)target.data={...rowData(target),__deleted:true};continue;}
        if(target)target.data={...rowData(target),__research:{...record}};
        else rows.push(cloneAttendanceRow(draft));
      }
    }
    return mergeTeacherGridRows(rows,draftRows,period);
  };
  /* 表内登记的请假自动进请假总表：一个格子对应一条可追溯记录。
     清空格子删掉对应记录，手写的请假记录不受影响；同一个格子重复登记只更新不新增。 */
  const gridLeaveId = (tableId, person, atPeriod) => ['grid', tableId, atPeriod, String(person||'').trim()].join(':');
  /* 某位教师当前这一节生效的请假记录：请假表手写的整日记录、表内生成的分节记录都认，
     分节记录优先（它跟着这一节走）。请假时间列从这里回显。 */
  const leaveRecordOf = (teacher) => {
    const name = String(teacher?.name || '').trim();
    if (!name) return null;
    const scoped = activeLeavesFor(leaveRecords, date, grade).filter(record => {
      if (String(record.name || record.teacher || '').trim() !== name) return false;
      if (record.source !== 'grid') return true;
      const at = Number(record.source_period ?? 0);
      return at === 0 || at === Number(period);
    });
    return scoped.find(record => record.source === 'grid') || scoped[0] || null;
  };
  const leavesForSelection = (selectedDate = date) => activeLeavesFor(leaveRecords,selectedDate,grade).filter(record=>
    period===0 || record.source!=='grid' || Number(record.source_period)===0 || Number(record.source_period)===period);
  const syncGridLeaves = async (types) => {
    const next = new Map(leaveRecords.map(record => [String(record.id),record]));
    const seen = new Set(), sources = new Set();
    let changed = false;
    for(const type of types){
      const table=details[type];
      if(!table?.id)continue;
      sources.add(String(table.id));
      for(const row of table.rows||[]){
        const data=rowData(row);
        if(data.__deleted)continue;
        const teacher=allTeachers.find(item=>matchesGridTeacher(row,item));
        if(!teacher)continue;
        const mark=data.__teacherGrid?.[String(period)];
        const leaveType=String(mark?.leave||'').trim();
        if(!leaveType)continue;
        const id=gridLeaveId(table.id,teacher.name,period);
        const existing=next.get(id);
        seen.add(id);
        /* 请假时间（用户 11-24）：格子里填了小时/天/月就按它折算，没填按整天算。
           折算结果同时写进 days/hours/months，汇总和导出只认这几个字段。 */
        const time=normalizeLeaveTime(mark?.leave_time);
        const durationFields={
          days:time?time.days:1, hours:time?time.hours:0, months:time?time.months:0,
          duration_unit:time?time.duration_unit:'day', duration:time?time.amount:1,
          day_part:time?time.day_part:'',
          leave_time:time?{unit:time.unit,amount:time.amount,part:time.part}:null,
        };
        const sameTime=String(existing?.leave_time?JSON.stringify(existing.leave_time):'')
          ===String(durationFields.leave_time?JSON.stringify(durationFields.leave_time):'');
        if(existing?.type===leaveType&&sameTime)continue;
        next.set(id, existing ? {...existing,type:leaveType,...durationFields} : {
          id,grade,name:teacher.name,subject:teacher.subject||'',type:leaveType,
          start_date:date,end_date:date,...durationFields,status:'已批',remark:mark.remark||'',
          source:'grid',source_table:table.id,source_period:period,
        });
        changed=true;
      }
    }
    for (const [id,record] of next) {
      if (record.source!=='grid' || Number(record.source_period)!==period || !sources.has(String(record.source_table)) || seen.has(id)) continue;
      next.delete(id);
      changed = true;
    }
    if(changed){
      const leaves=[...next.values()];
      await savePrefs({leaves});
      leaveRecords=leaves;
    }
  };
  /* 在请假总表里改/删同步记录时，把表格格子一起改掉，避免下次回填又冒出来。 */
  const setGridLeaveMark = (record, leaveType) => queueSave(async () => {
    if(record?.source!=='grid')return;
    const type=['seat','class','research'].find(item=>String(details[item]?.id)===String(record.source_table));
    const atPeriod=String(record.source_period??'');
    if(!record.source_table||!atPeriod)return;
    const table=details[type] || await api.get('/attendance/'+record.source_table);
    const rows=(table.rows||[]).map(row=>({...row,data:{...rowData(row)}}));
    const row=rows.find(item=>!rowData(item).__deleted&&String(item.teacher||'').trim()===String(record.name||'').trim());
    if(!row)return;
    const grid={...(rowData(row).__teacherGrid||{})};
    grid[atPeriod]={...(grid[atPeriod]||{}),leave:leaveType||''};
    row.data={...rowData(row),__teacherGrid:grid};
    await saveRows(type,table,rows,{alignPeriod:false});
    if(type){
      details[type]={...table,rows};
      draftCache.delete([grade,date,atPeriod,type].join('|'));
    }
  });
  const persistDraft = async (type,{reload=true,key:overrideKey=null}={}) => queueSave(async () => {
    /* overrideKey：自动保存可能在用户切了日期/节次之后才触发，必须写回点击时
       那张草稿，否则会把改动写进新节次的空草稿里、旧改动丢掉。 */
    const key=overrideKey||draftKey(type),draftRows=draftCache.get(key)||getDraftRows(type),table=await getTable(type);
    const rows=mergeDraftRows(type,table,draftRows);
    await saveRows(type,table,rows);
    if(reload){
      draftCache.delete(key);
      await load();
    }else{
      /* 自动保存：不重载页面（每点一次都闪一下没法用），但要把刚写入的行同步回
         details 和草稿缓存，否则切页签回来会从旧数据重建草稿、刚点的状态丢掉。 */
      if(details[type])details[type]={...details[type],rows};
      draftCache.set(key,draftRows);
    }
  });
  /* 用户 11-12 裁决：去掉「保存本表」，点一下单元格就自动落盘。成功静默，
     只在失败时提示，避免每点一次弹一次「已保存」。 */
  let autoSaveTimer=null,pendingAutoSave=null,autoSaveInFlight=null;
  const flushAutoSave = async () => {
    clearTimeout(autoSaveTimer);
    while(autoSaveInFlight || pendingAutoSave){
      if(!autoSaveInFlight){
        const pending=pendingAutoSave;
        autoSaveInFlight=persistDraft(pending.type,{reload:false,key:pending.key})
          .then(()=>{if(pendingAutoSave===pending)pendingAutoSave=null;})
          .finally(()=>{autoSaveInFlight=null;});
      }
      await autoSaveInFlight;
    }
  };
  const flushBeforeSwitch = async () => {
    try{await flushAutoSave();return true;}
    catch(error){toast(attendanceErrorText(error),'err',4000);return false;}
  };
  const scheduleAutoSave = type => {
    clearTimeout(autoSaveTimer);
    pendingAutoSave={type,key:draftKey(type)};
    autoSaveTimer=setTimeout(()=>{void flushBeforeSwitch();},350);
  };
  const confirmTable = async (type, result) => {
    if(isMonthlySummary(type)){
      const {start}=attendanceSummaryMonthBounds(summaryMonth);
      let table=monthly.table;
      if(!table){
        const created=await createSlot({date:start,grade,type:'seat',period:'0'});
        table=await api.get('/attendance/'+created.id);
      }
      const header=await api.post('/attendance/'+table.id+'/confirm',{
        expected_updated_at:table.updated_at||'',workspace_result:{key:resultKey(type),...result},
      });
      monthly.table=syncHeader(null,table,header);
      if(String(details.seat?.id)===String(table.id))syncHeader('seat',details.seat,header);
      return;
    }
    const tableType=resultTableType(type);
    const table=details[tableType] || await getTable(tableType,{seedClass:false});
    const body={expected_updated_at:table.updated_at||'',workspace_result:{key:resultKey(type),...result}};
    if(type==='seat'){
      const rows=allTeachers.flatMap(teacher=>{
        const state=deriveTableGridState(teacher,'seat',table.rows||[],{date,period});
        if(!state.leave && !['sit','class','listen','research'].some(key=>state[key]==='y'||state[key]==='n'))return [];
        return [{id:String(teacher.id),class:state.class,listen:state.listen,research:state.research,leave:state.leave,remark:state.remark}];
      });
      body.workspace_snapshot={period,rows};
    }
    syncHeader(tableType,table,await api.post('/attendance/'+table.id+'/confirm',body));
  };
  const generateTable = async type => {
    /* 花名册没有考勤快照可生成：它的「确认生成」＝交回查看态并重拉一次名册，
       把编辑态里已经逐条落库的改动确认收口。 */
    if (type === 'roster') {
      await flushAutoSave();
      editingSheet = '';
      await load();
      toast('花名册已保存 · ' + grade + ' · ' + teachers.length + ' 位教师', 'ok');
      return;
    }
    await flushAutoSave();
    await queueSave(async () => {
      const existing = confirmedResult(type);
      if (existing && !isEditing(type) && !(type==='summary' && summaryDrafts.has(summaryDraftKey()))) return;
      if (type==='leave') await syncGridLeaves(['seat','research']);
      else if (TYPE[type]) await syncGridLeaves([type]);
      const rows = type==='leave' ? leavesForSelection() : type==='summary' ? summaryRows() : worksheetEntries(type,true);
      const grid = type==='summary' || type==='leave' ? undefined : sheetExportGrid(type,rows);
      await confirmTable(type,{rows,grid});
    });
    if(type==='summary')summaryDrafts.delete(summaryDraftKey());
    if(type==='leave')leaveOnlyDate=date;
    editingSheet='';
    paint();
    toast(SHEET_LABELS[type]+'已确认生成 · '+grade+' · '+(isMonthlySummary(type)?summaryMonth:date),'ok',4000);
  };
  /* 学科清单独立存储（prefs.subjectLists[年级]），再并上名册里实际用到的学科：
     刚新增、还没挂老师的学科也要能在筛选和登记表单里选到。 */
  const subjectList = () => [...new Set((Array.isArray(prefs.subjectLists?.[grade]) ? prefs.subjectLists[grade] : [])
    .map(item => String(item || '').trim()).filter(Boolean))];
  const teacherSubjects = () => [...new Set([...subjectList(),...orgSubjects,
    ...[...teachers, ...(tab === 'leave' ? leaveRecords : [])].map(item => String(item.subject || '').trim())].filter(Boolean))].sort();
  const subjectFilterHtml = () => {
    const scope = (tab==='roster' ? rosterScope() : teachers).filter(t=>!department || deptOf(t)===department);
    const counts = new Map();
    for(const t of scope){const name=t.subject || '未填学科';counts.set(name,(counts.get(name)||0)+1);}
    const subjects=[...new Set([...counts.keys(),...teacherSubjects(),subject].filter(Boolean))].sort();
    const countLabel=count=>tab==='roster'||count===undefined?'':'（'+count+'）';
    return '<label>学科 <select id="aprd-subject"><option value="">全部学科'+countLabel(scope.length)+'</option>'
      +subjects.map(item=>'<option value="'+esc(item)+'" '+(subject===item?'selected':'')+'>'+esc(item)+countLabel(counts.get(item))+'</option>').join('')
      +'</select></label>';
  };
  const openCreateDialog = trigger => {
    const kinds = [['department','🏢','部门'],['grade','🎓','年级'],['teacher','👤','教师'],['subject','📚','科目']];
    const dialog = document.createElement('dialog');
    dialog.className='aprd-create-dialog';
    dialog.setAttribute('aria-labelledby','aprd-create-title');
    dialog.innerHTML='<header><h3 id="aprd-create-title">新增</h3><button type="button" data-create-close aria-label="关闭">×</button></header>'
      +'<div class="aprd-create-types" role="group" aria-label="新增类型">'+kinds.map(([key,emoji,label])=>
        '<button type="button" data-create-type="'+key+'" aria-pressed="false"><span aria-hidden="true">'+emoji+'</span>'+label+'</button>').join('')+'</div>'
      +'<form><div class="aprd-create-fields"></div><p class="aprd-create-error" role="alert" hidden></p>'
      +'<footer><button type="button" data-create-close>取消</button><button type="submit" class="primary">保存</button></footer></form>';
    const form=dialog.querySelector('form'), fields=dialog.querySelector('.aprd-create-fields');
    const error=dialog.querySelector('.aprd-create-error'), submit=form.querySelector('[type="submit"]');
    const buttons=[...dialog.querySelectorAll('[data-create-type]')];
    const drafts=new Map();
    const options=(values,selected='')=>values.map(([value,label])=>'<option value="'+esc(value)+'"'+(String(value)===selected?' selected':'')+'>'+esc(label)+'</option>').join('');
    const datalist=(id,values)=>'<datalist id="'+id+'">'+options(values.map(value=>[value,value]))+'</datalist>';
    const textField=(label,name,placeholder,extra='')=>'<label>'+label+'<input name="'+name+'" placeholder="'+placeholder+'" autocomplete="off" '+extra+'></label>';
    const noteField='<label class="aprd-create-wide">备注<input name="remark" maxlength="200" placeholder="备注信息"></label>';
    const preferredDepartment=orgDepartments.find(item=>item.name===department || (!department&&item.grades?.some(entry=>entry.name===grade)));
    const defaultDept=preferredDepartment?.name || department || orgDepartments[0]?.name || '高中部';
    const deptNames=[...new Set([...orgDepartments.map(item=>item.name),...rosterTeachers.map(deptOf),defaultDept])];
    let kind='',saving=false;
    const describeFields = type => {
      if(type==='department')return textField('部门名称','name','如：高中部','required maxlength="20"')
        +'<label>排序<input type="number" name="sort" step="1" placeholder="数字越小越靠前"></label>'+noteField;
      if(type==='grade')return '<label>所属部门<select name="departmentId" required><option value="">请选择部门</option>'
        +options(orgDepartments.map(item=>[item.id,item.name]),String(preferredDepartment?.id??orgDepartments[0]?.id??''))+'</select></label>'
        +textField('年级名称','name','如：高一年级','required maxlength="12"');
      if(type==='subject')return '<div class="aprd-create-wide">'+textField('科目名称','name','如：语文','required maxlength="12"')+'</div>';
      return textField('归属部门','department','选择或输入部门','list="aprd-create-departments" value="'+esc(defaultDept)+'"')
        +textField('归属年级','grade','选择或输入年级','list="aprd-create-grades" required maxlength="12" value="'+esc(grade)+'"')
        +textField('姓名','name','输入教师姓名','required maxlength="20"')
        +textField('学科','subject','选择或输入学科','list="aprd-create-subjects" required')
        +'<label>在职状态<select name="status"><option value="">默认在职（已有教师保留状态）</option><option>在职</option><option>休假</option><option>离职</option><option>停用</option></select></label>'
        +'<label>入职时间<input type="date" name="hireDate" value="'+DEFAULT_HIRE_DATE+'"></label>'
        +textField('手机号','phone','输入手机号','maxlength="20"')
        +noteField+datalist('aprd-create-departments',deptNames)+datalist('aprd-create-grades',grades)
        +datalist('aprd-create-subjects',[...new Set([...teacherSubjects(),...ROSTER_SUBJECTS])]);
    };
    const selectKind = next => {
      if(saving||next===kind)return;
      if(kind)drafts.set(kind,new FormData(form));
      kind=next;
      fields.innerHTML=describeFields(kind);
      for(const [name,value] of drafts.get(kind)||[])form.elements.namedItem(name).value=value;
      for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.createType===kind));
      error.hidden=true;
    };
    for(const button of buttons)button.onclick=()=>selectKind(button.dataset.createType);
    for(const button of dialog.querySelectorAll('[data-create-close]'))button.onclick=()=>{if(!saving)dialog.close();};
    dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
    dialog.addEventListener('close',()=>{dialog.remove();if(trigger.isConnected)trigger.focus();},{once:true});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(saving||busy||generating)return;
      const values=Object.fromEntries([...new FormData(form)].map(([key,value])=>[key,String(value).trim()]));
      if(!values.name){error.textContent='请输入名称';error.hidden=false;return;}
      saving=true;submit.disabled=true;error.hidden=true;
      try{
        let savedName=values.name;
        if(kind==='department')await api.post('/departments',{name:values.name,sort:values.sort===''?0:Number(values.sort),remark:values.remark});
        else if(kind==='grade')await api.post('/departments/'+encodeURIComponent(values.departmentId)+'/grades',{name:values.name});
        else if(kind==='subject'){
          savedName=normalizeSubject(values.name);
          if(!savedName)throw new Error('请输入有效的科目名称');
          await api.post('/org/subjects',{name:savedName});
        }else savedName=await saveTeacherFromDialog(values);
        dialog.close();
        toast('已保存「'+savedName+'」','ok');
        await reloadRoster();
        if(kind==='teacher')flashRosterRow(savedName);
        root.querySelector('[data-add]')?.focus();
      }catch(ex){
        error.textContent=ex.message||'保存失败';error.hidden=false;
      }finally{saving=false;submit.disabled=false;}
    };
    selectKind(tab==='roster'?'teacher':'department');
    document.body.append(dialog);
    dialog.showModal();
    (buttons.find(b=>b.dataset.createType===(tab==='roster'?'teacher':'department'))||buttons[0]).focus();
  };
  const saveTeacherFromDialog = async values => {
    const {grade:targetGrade,department:teacherDepartment,remark,status,hireDate,phone}=values;
    const name=normalizeTeacherName(values.name), subject=normalizeSubject(values.subject);
    if(!name||!targetGrade||!subject)throw new Error('请填写有效的姓名、归属年级和学科');
    const active=status!=='离职' && status!=='停用';
    const namesakes=rosterTeachers.filter(t=>t.grade===targetGrade && normalizeTeacherName(t.name)===name);
    const existing=namesakes.find(t=>normalizeSubject(t.subject)===subject) || (namesakes.length===1 ? namesakes[0] : null);
    if(namesakes.length>1&&!existing)throw new Error('有多位同名教师，请在花名册中编辑指定教师');
    let id=existing?.id;
    if(existing){
      await api.patch('/teachers/'+id,{subject,...(status?{active}:{})});
    }else{
      if(!grades.includes(targetGrade))await api.post('/grades',{name:targetGrade});
      const result=await api.post('/teachers',{grade:targetGrade,name,subject});
      id=result.ids?.[0];
      if(id==null)throw new Error('教师已提交，请刷新名册后核对');
      if(!active)await api.patch('/teachers/'+id,{active:false});
    }
    await setTeacherMeta({id},{...(teacherDepartment?{department:teacherDepartment}:{}),
      ...(hireDate?{hireDate}:{}),...(phone?{phone}:{}),
      ...(remark?{remark}:{}),...(status?{employmentStatus:status==='休假'||status==='离职'?status:''}:{})});
    grade=targetGrade;
    editConfirmedSheet();
    return name;
  };
  const saveDraftButton = (type,label) => '<button '+(details[type]?'':'disabled')+' data-save-'+type+'>'+(details[type]?label:'生成后可保存修改')+'</button>';
  const rosterKey = (row) => String(row.name || '').trim().replace(/\s+/g,'').toLowerCase() + '\u0000' + String(row.subject || '').trim().replace(/\s+/g,'').toLowerCase();
  const downloadRosterTemplate = () => {
    const grid=[['教师花名册导入模板'],['序号','归属部门','归属年级','姓名','学科'],['1','高中部',grade,'','']];
    saveBlob(makeXlsx({title:'花名册导入模板',grid}),'教师花名册导入模板.xlsx');
  };
  /* 水印：斜向平铺的浅色文字，压在最上层但不遮挡内容（透明度很低）。
     只有导出时打开了「带水印」才会画。 */
  const paintWatermark = (ctx, width, height, text) => {
    const label = String(text || '').trim();
    if (!label) return;
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = '#172744';
    ctx.font = 'bold 20px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-Math.PI / 9);
    const step = Math.max(200, label.length * 22 + 90);
    const halfW = Math.max(width, height), halfH = halfW;
    for (let y = -halfH; y <= halfH; y += 116) {
      for (let x = -halfW; x <= halfW; x += step) ctx.fillText(label, x, y);
    }
    ctx.restore();
  };
  /* 把导出网格切成图片：三级标题居中（表名 / 日期节次时段 / 人数统计），
     底部左侧写条数和页码、右下角写导出时间（用户 11-15 要求）。
     常规年级（120 行以内）就是一张图，只有超大名单才分页。 */
  const buildPngPages = (grid, fileBase, rowCount, watermark = '', exportTime = '') => {
    const {headings, headers, rows: bodyRows} = splitAttendanceExportGrid(grid);
    const title=String(headings[0]||fileBase),subtitle=String(headings[1]||''),stats=String(headings[2]||'');
    const widths=headers.map((header,index)=>{
      const max=bodyRows.reduce((length,row)=>Math.max(length,String(row[index]??'').length),String(header).length);
      return Math.max(96,Math.min(280,76+max*15));
    });
    const totalWidth=widths.reduce((sum,value)=>sum+value,0);
    const headingBlocks=[];
    if(title)headingBlocks.push({text:title,font:'bold 24px "Microsoft YaHei",sans-serif',color:'#10203a',gap:28});
    if(subtitle)headingBlocks.push({text:subtitle,font:'600 14px "Microsoft YaHei",sans-serif',color:'#16263c',gap:26});
    if(stats)headingBlocks.push({text:stats,font:'12.5px "Microsoft YaHei",sans-serif',color:'#2b3b53',gap:26});
    /* 抬头区高度按实际标题行数算：标题 46 起步，行距 28/26/26，底部留 6 */
    const rowH=48,titleH=headingBlocks.length?46+headingBlocks.reduce((sum,block)=>sum+block.gap,0)+6:26,footH=44,rowsPerPage=60;
    /* 表格字体：楷体 18 号（用户 11-19 要求），行高同步放大保证不挤压 */
    const tableFont='18px KaiTi,"KaiTi_GB2312","楷体",serif';
    const pages=[];
    for(const page of paginateExportGrid(grid, rowsPerPage)){
      const slice=page.rows, pageCount=page.pageCount, pageIndex=page.index;
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      /* 以 2 倍像素渲染：导出图放大查看时文字仍清晰（用户 11-19 反馈放大后模糊） */
      const pixelScale=2;
      const W=Math.max(totalWidth,520);
      const H=titleH+(slice.length+1)*rowH+footH;
      canvas.width=Math.round(W*pixelScale);
      canvas.height=Math.round(H*pixelScale);
      ctx.scale(pixelScale,pixelScale);
      ctx.fillStyle='#fff';ctx.fillRect(0,0,W,H);
      ctx.textAlign='center';
      let lineY=46;
      headingBlocks.forEach(block=>{
        ctx.fillStyle=block.color;ctx.font=block.font;
        ctx.fillText(block.text,W/2,lineY);
        lineY+=block.gap;
      });
      if(headingBlocks.length){
        ctx.strokeStyle='#dfe7f2';ctx.lineWidth=1;
        ctx.beginPath();ctx.moveTo(0,titleH-1.5);ctx.lineTo(W,titleH-1.5);ctx.stroke();
      }
      ctx.textAlign='left';
      let y=titleH,x=0;
      headers.forEach((label,index)=>{
        ctx.fillStyle='#eef3fa';ctx.fillRect(x,y,widths[index],rowH);
        ctx.strokeStyle='#b7c6db';ctx.lineWidth=1.4;
        ctx.strokeRect(x+0.7,y+0.7,widths[index]-1.4,rowH-1.4);
        ctx.fillStyle='#000';ctx.font='bold '+tableFont;
        ctx.textAlign='center';
        ctx.fillText(String(label),x+widths[index]/2,y+31);x+=widths[index];
      });
      slice.forEach((row,rowIndex)=>{
        y+=rowH;x=0;
        row.forEach((value,index)=>{
          ctx.fillStyle=rowIndex%2?'#f9fbfe':'#fff';ctx.fillRect(x,y,widths[index],rowH);
          ctx.strokeStyle='#cbd7e7';ctx.lineWidth=1.2;
          ctx.strokeRect(x+0.6,y+0.6,widths[index]-1.2,rowH-1.2);
          ctx.fillStyle='#000';ctx.font=tableFont;
          ctx.textAlign='center';
          ctx.fillText(String(value??'').slice(0,32),x+widths[index]/2,y+31);x+=widths[index];
        });
      });
      ctx.strokeStyle='#9fb1ca';ctx.lineWidth=2;
      ctx.strokeRect(1,titleH+1,Math.min(totalWidth,W)-2,(slice.length+1)*rowH-2);
      ctx.fillStyle='#8290a5';ctx.font='11px "Microsoft YaHei",sans-serif';ctx.textAlign='left';
      ctx.fillText((pageCount>1?'第 '+(pageIndex+1)+' / '+pageCount+' 页 · ':'')+'共 '+rowCount+' 条',20,H-16);
      if(exportTime){
        ctx.textAlign='right';
        ctx.fillText('导出时间：'+exportTime,W-20,H-16);
      }
      paintWatermark(ctx,W,H,watermark);
      pages.push(canvas.toDataURL('image/png'));
    }
    return pages;
  };
  const openPngPreview = (pages, fileBase, rowCount, stats = '', exportTime = '') => {
    const dialog=document.createElement('div');
    dialog.className='attendance-prd aprd-dialog aprd-png-dialog';
    const chips=[
      '<span class="aprd-chip"><b>'+rowCount+'</b> 条记录</span>',
      stats?'<span class="aprd-chip">'+esc(stats)+'</span>':'',
      exportTime?'<span class="aprd-chip muted">导出时间 '+esc(exportTime)+'</span>':'',
      pages.length>1?'<span class="aprd-chip">共 '+pages.length+' 张图片</span>':'',
    ].filter(Boolean).join('');
    dialog.innerHTML='<section class="aprd-png-preview">'
      +'<header><div class="aprd-png-head"><span class="aprd-png-badge">PNG</span>'
      +'<div><h3>导出预览</h3><p>'+esc(fileBase)+'</p></div></div>'
      +'<button type="button" data-png-close aria-label="关闭">×</button></header>'
      +'<div class="aprd-png-meta">'+chips
      +'<span class="aprd-png-hint">滑动查看，确认无误后保存图片</span>'
      +'<div class="aprd-png-zoom"><button type="button" data-png-zoom="-1" aria-label="缩小">−</button>'
      +'<span data-png-zoom-label>适应宽度</span>'
      +'<button type="button" data-png-zoom="1" aria-label="放大">＋</button></div></div>'
      +'<div class="aprd-png-scroll">'+pages.map((src,index)=>'<figure><img src="'+src+'" alt="第 '+(index+1)+' 页" draggable="false">'+(pages.length>1?'<figcaption>第 '+(index+1)+' / '+pages.length+' 页</figcaption>':'')+'</figure>').join('')+'</div>'
      +'<footer><button type="button" data-png-close>关闭</button>'
      +'<button type="button" class="primary" data-png-download>'+(pages.length>1?'下载全部图片（'+pages.length+' 张）':'保存图片')+'</button></footer></section>';
    document.body.append(dialog);
    const close=()=>{dialog.remove();document.removeEventListener('keydown',onKey);};
    const onKey=event=>{if(event.key==='Escape')close();};
    document.addEventListener('keydown',onKey);
    /* 放大后要能逐格核对数据：缩放只作用于图片本身，
       容器负责横向/纵向滚动，按住图片可直接拖动平移，便于查看某一行的具体状态。 */
    const scroll=dialog.querySelector('.aprd-png-scroll');
    const zoomLabel=dialog.querySelector('[data-png-zoom-label]');
    const zoomOutButton=dialog.querySelector('[data-png-zoom="-1"]');
    const zoomInButton=dialog.querySelector('[data-png-zoom="1"]');
    const zoomSteps=[1,1.5,2,2.5,3];
    let zoom=1;
    const syncZoom=()=>{
      scroll.style.setProperty('--png-zoom',String(zoom));
      zoomLabel.textContent=zoom===1?'适应宽度':Math.round(zoom*100)+'%';
      zoomOutButton.disabled=zoom===1;
      zoomInButton.disabled=zoom===zoomSteps[zoomSteps.length-1];
      scroll.classList.toggle('is-zoomed',zoom>1);
    };
    const stepZoom=direction=>{
      const index=zoomSteps.indexOf(zoom);
      zoom=zoomSteps[Math.max(0,Math.min(zoomSteps.length-1,index+direction))];
      syncZoom();
    };
    zoomOutButton.addEventListener('click',()=>stepZoom(-1));
    zoomInButton.addEventListener('click',()=>stepZoom(1));
    syncZoom();
    let panning=null;
    scroll.addEventListener('pointerdown',event=>{
      if(zoom===1||event.button!==0)return;
      panning={x:event.clientX,y:event.clientY,left:scroll.scrollLeft,top:scroll.scrollTop};
      scroll.classList.add('is-panning');
      scroll.setPointerCapture(event.pointerId);
    });
    scroll.addEventListener('pointermove',event=>{
      if(!panning)return;
      scroll.scrollLeft=panning.left-(event.clientX-panning.x);
      scroll.scrollTop=panning.top-(event.clientY-panning.y);
    });
    const endPan=()=>{panning=null;scroll.classList.remove('is-panning');};
    scroll.addEventListener('pointerup',endPan);
    scroll.addEventListener('pointercancel',endPan);
    dialog.querySelectorAll('[data-png-close]').forEach(button=>button.addEventListener('click',close));
    dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
    dialog.querySelector('[data-png-download]').addEventListener('click',async()=>{
      const button=dialog.querySelector('[data-png-download]');
      button.disabled=true;
      try{
        for(let index=0;index<pages.length;index+=1){
          const blob=await (await fetch(pages[index])).blob();
          saveBlob(blob,fileBase+(pages.length>1?'（第'+(index+1)+'页）':'')+'.png');
          if(index<pages.length-1)await new Promise(resolve=>setTimeout(resolve,400));
        }
        toast(pages.length>1?'已导出 '+pages.length+' 张图片':'图片已保存','ok');
      }catch(error){toast(error.message||'图片下载失败','err');}
      finally{button.disabled=false;}
    });
  };
  const sheetExportGrid = (type, entries) => buildAttendanceExportGrid({
    type, grade: type==='roster' && allGrades ? '' : grade, date, period: type==='summary' ? 0 : period,
    teachers: type==='roster' ? rosterScope().filter(t=>!department||deptOf(t)===department) : teachers,
    seatRows: getDraftRows('seat'),
    classRows: getDraftRows('class'),
    researchRows: getDraftRows('research'),
    leaveRecords: type==='leave' ? entries : activeLeavesFor(leaveRecords,date,grade),
    teacherMeta: prefs.teacherMeta || {},
    resolvePeriodRange,
    includeUnlisted: true,
    worksheetEntries: type==='class'||type==='research' ? entries : null,
    summaryRows: type==='summary' ? entries : null,
    summaryMonth: isMonthlySummary(type) ? summaryMonth : '',
  });
  const exportRoster = (format, {grid,fileBase,watermark}) => {
    const {headings, headers, rows} = splitAttendanceExportGrid(grid);
    const rowCount = rows.length;
    if(!rowCount){toast('当前表格没有符合条件的记录','warn');return;}
    /* 导出时间放右下角（用户 11-15 要求）：
       Excel/CSV 追加一行写在最右列，PNG 画在图片右下角，PDF 放在表格末尾右对齐。 */
    const now=new Date(),pad=value=>String(value).padStart(2,'0');
    const exportTime=now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())
      +' '+pad(now.getHours())+':'+pad(now.getMinutes())+':'+pad(now.getSeconds());
    const timeText='导出时间：'+exportTime;
    const withFooter=()=>{
      const footer=Array.from({length:Math.max(1,headers.length)},()=>'');
      footer[footer.length-1]=timeText;
      return [...grid,footer];
    };
    if(format==='xlsx'){
      /* center:true —— 导出表格全部居中、抬头跨列合并（用户 11-24 需求）：
         PNG/PDF 早就居中了，Excel 之前一直左对齐，三套导出观感不一致。 */
      saveBlob(makeXlsx({title:fileBase,grid:withFooter(),center:true}),fileBase+'.xlsx');
      toast('已导出 '+fileBase+'.xlsx','ok');
    }else if(format==='csv'){
      const csv='\uFEFF'+withFooter().map(row=>row.map(value=>'"'+String(value??'').replace(/"/g,'""')+'"').join(',')).join('\r\n');
      saveBlob(new Blob([csv],{type:'text/csv;charset=utf-8'}),fileBase+'.csv');
      toast('已导出 '+fileBase+'.csv','ok');
    }else if(format==='pdf'){
      const win=window.open('','_blank');
      if(!win){toast('浏览器拦截了打印窗口，请允许本站弹出窗口后重试','warn');return;}
      const headingHtml='<h1>'+esc(headings[0]||fileBase)+'</h1>'
        +(headings[1]?'<p class="aprd-print-sub">'+esc(headings[1])+'</p>':'')
        +(headings[2]?'<p class="aprd-print-stats">'+esc(headings[2])+'</p>':'');
      const body=rows.map(row=>'<tr>'+row.map(cell=>'<td>'+esc(cell)+'</td>').join('')+'</tr>').join('');
      const watermarkHtml=watermark?'<div class="aprd-print-watermark">'+esc(watermark)+'</div>':'';
      win.document.write('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>'+esc(fileBase)+'</title><style>'
        +'body{font-family:"Microsoft YaHei",Arial,sans-serif;padding:26px 28px;color:#1d2939}'
        +'h1{font-size:22px;text-align:center;margin:0 0 10px;letter-spacing:.5px;color:#10203a}'
        +'h1::after{content:"";display:block;width:116px;height:2.5px;background:#2a6bf2;margin:9px auto 0}'
        +'.aprd-print-sub{color:#1f3550;font-size:13.5px;font-weight:600;text-align:center;margin:0 0 6px}'
        +'.aprd-print-stats{color:#40536e;font-size:12.5px;text-align:center;margin:0 0 14px;padding-top:2px;border-top:0}'
        +'table{width:100%;border-collapse:collapse;font-size:12px;border:2px solid #9fb1ca}'
        +'th,td{border:1px solid #b7c6db;padding:7px 8px;text-align:center}'
        +'th{background:#f2f4f7;color:#344054;border-color:#a9bad2}'
        +'.aprd-print-foot{margin-top:14px;text-align:right;color:#667085;font-size:11.5px}'
        +'.aprd-print-watermark{position:fixed;inset:0;display:grid;place-items:center;font-size:64px;font-weight:800;color:rgba(23,39,68,.09);transform:rotate(-24deg);pointer-events:none;white-space:nowrap;z-index:99}'
        +'@media print{body{padding:0}}</style>'+watermarkHtml
        +headingHtml+'<table><thead><tr>'+headers.map(cell=>'<th>'+esc(cell)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>'
        +'<div class="aprd-print-foot">'+esc(timeText)+'</div>'
        +'<script>window.addEventListener("load",()=>window.print())</script></html>');
      win.document.close();
      toast('已打开打印预览，可在弹窗里另存为 PDF','ok');
    }else if(format==='png'){
      /* 默认一个年级就是一张图（120 行以内不分页），先给可滚动的预览，
         确认后再下载，内容和页面表格逐格一致。 */
      const pages=buildPngPages(grid, fileBase, rowCount, watermark, exportTime);
      toast('图片已生成'+(pages.length>1?'，共 '+pages.length+' 张':''),'ok');
      openPngPreview(pages, fileBase, rowCount, headings[2]||'', exportTime);
    }
  };
  const openRosterImport = () => {
    const deptList=[...new Set([...orgDepartments.map(item=>item.name),...rosterTeachers.map(deptOf),...Object.values(prefs.departments||{}).flat(),'高中部'].filter(Boolean))];
    const gradeList=[...new Set([...grades,grade].filter(Boolean))];
    const subjectList=[...new Set([...teacherSubjects(),...ROSTER_SUBJECTS].filter(Boolean))];
    if(!gradeList.length){toast('请先新建或选择归属年级','warn');return;}
    let importDept=department||deptList[0]||'高中部';
    let importGrade=grade||gradeList[0]||'';
    let importSubject=subject||'';
    const optHtml=(list,selected)=>list.map(item=>'<option value="'+escAttr(item)+'"'+(item===selected?' selected':'')+'>'+esc(item)+'</option>').join('');
    const dialog=document.createElement('div');dialog.className='attendance-prd aprd-dialog aprd-roster-dialog';
    dialog.innerHTML='<section class="aprd-roster-import aprd-import-v2">'
      +'<header class="aprd-imp-head"><div><h3>导入教师名单</h3>'
      +'<p>先选择归属部门、归属年级和学科，识别预览确认后才写入花名册，原有考勤记录不会被覆盖</p></div>'
      +'<div class="aprd-imp-head-actions"><button type="button" class="aprd-imp-tpl" data-import-template>↓ 下载 Excel 模板</button>'
      +'<button type="button" data-import-export>导出报表</button>'
      +'<button type="button" class="aprd-imp-x" data-import-close aria-label="关闭">×</button></div></header>'
      +'<div class="aprd-imp-target"><span class="aprd-imp-target-lbl">导入目标</span>'
      +'<label>归属部门 <select id="aprd-import-dept">'+optHtml(deptList,importDept)+'</select></label>'
      +'<label>归属年级 <select id="aprd-import-grade">'+optHtml(gradeList,importGrade)+'</select></label>'
      +'<label>学科 <select id="aprd-import-subject"><option value="">按文件识别</option>'+optHtml(subjectList,importSubject)+'</select></label>'
      +'<span class="aprd-imp-target-hint">文件未标明时默认套用所选目标，预览表可逐行改</span></div>'
      +'<div class="aprd-import-body">'
      +'<ol class="aprd-import-steps"><li class="on"><i>1</i><span>选择或粘贴名单</span></li><li class="aprd-step-line" aria-hidden="true"></li><li><i>2</i><span>核对预览</span></li><li class="aprd-step-line" aria-hidden="true"></li><li><i>3</i><span>确认导入</span></li></ol>'
      +'<div class="aprd-imp-seg" role="tablist">'
      +'<button type="button" data-import-mode="upload" class="on">📁 上传文件</button>'
      +'<button type="button" data-import-mode="paste">📋 粘贴表格</button></div>'
      +'<section class="aprd-upload-zone aprd-imp-drop" data-import-pane="upload">'
      +'<input id="aprd-import-file" type="file" accept=".xlsx,.xls,.xlsm,.csv,.tsv,.txt,.pdf,.png,.jpg,.jpeg,.webp">'
      +'<span class="aprd-upload-icon">↑</span>'
      +'<p class="aprd-upload-title">将名单文件拖到这里，或点击选择文件</p>'
      +'<small class="aprd-upload-note">自动识别姓名、学科、归属部门等列，识别结果支持逐行核对与修改</small>'
      +'<button type="button" class="primary" data-import-browse>选择文件</button>'
      +'<div class="aprd-imp-fmts"><span>XLSX / XLS</span><span>CSV / TSV</span><span>PDF</span><span>JPG / PNG / WebP</span></div>'
      +'</section>'
      +'<section class="aprd-imp-paste-pane" data-import-pane="paste" hidden>'
      +'<label class="aprd-visually-hidden" for="aprd-import-text">粘贴 Excel 表格内容</label>'
      +'<textarea id="aprd-import-text" rows="4" placeholder="从 Excel 或 WPS 复制姓名、学科、归属部门等列，直接粘贴到这里…"></textarea>'
      +'<div class="aprd-imp-paste-foot"><span>支持从 Excel / WPS 直接复制多行，自动识别列顺序</span>'
      +'<button type="button" class="primary" data-import-paste>解析粘贴内容</button></div>'
      +'</section>'
      +'<div class="aprd-import-status" id="aprd-import-status" role="status">上传文件或粘贴表格后，这里会展示可逐行修改的核对预览；只有点击右下角「确认导入」才会写入花名册。</div>'
      +'<div class="aprd-import-warnings" id="aprd-import-warnings" hidden></div>'
      +'<div class="aprd-import-preview" id="aprd-import-preview" hidden>'
      +'<div class="aprd-import-preview-head"><div class="aprd-imp-prev-left"><b>核对预览</b><div class="aprd-import-summary" id="aprd-import-summary"></div></div>'
      +'<button type="button" class="aprd-imp-clear" data-import-clear>清空重选</button></div>'
      +'<div class="aprd-import-table-wrap"><table><thead><tr><th>序号</th><th>姓名</th><th>学科</th><th>归属部门</th><th>归属年级</th><th>处理方式</th></tr></thead><tbody id="aprd-import-rows"></tbody></table></div>'
      +'</div></div>'
      +'<footer><span class="aprd-import-foot-note">导入后可在花名册中继续维护入职时间、手机号与备注</span>'
      +'<div class="aprd-import-foot-actions"><button type="button" data-import-close>取消</button><button type="button" class="primary" data-import-confirm disabled>确认导入</button></div></footer>'
      +'</section>';
    document.body.append(dialog);
    let importRows=[];
    const $=(selector)=>dialog.querySelector(selector);
    const close=()=>{dialog.remove();document.removeEventListener('keydown',onDialogKeydown);};
    const onDialogKeydown=(event)=>{if(event.key==='Escape')close();};
    document.addEventListener('keydown',onDialogKeydown);
    dialog.addEventListener('click',(event)=>{if(event.target===dialog)close();});
    dialog.querySelectorAll('[data-import-close]').forEach(button=>button.onclick=close);
    dialog.querySelector('[data-import-export]').onclick=()=>{close();root.querySelector('[data-roster-export-toggle]')?.click();};
    $('[data-import-template]').onclick=downloadRosterTemplate;
    const updateStatus=(message)=>{$('#aprd-import-status').textContent=message;};
    const setMode=(mode)=>{
      dialog.querySelectorAll('[data-import-mode]').forEach(btn=>btn.classList.toggle('on',btn.dataset.importMode===mode));
      dialog.querySelectorAll('[data-import-pane]').forEach(pane=>{pane.hidden=pane.dataset.importPane!==mode;});
    };
    dialog.querySelectorAll('[data-import-mode]').forEach(btn=>btn.onclick=()=>setMode(btn.dataset.importMode));
    const refreshDuplicates=()=>{
      const seen=new Set();
      importRows=importRows.map((row)=>{
        const key=rosterKey(row);
        const inFile=!!key&&seen.has(key);
        if(key)seen.add(key);
        const existing=allTeachers.find(t=>!t.deleted_at&&rosterKey(t)===key);
        let duplicateKind=inFile?'file':existing?'existing':'';
        let action=row.action||(key?'add':'skip');
        if(inFile)action='skip';
        else if(existing){if(action==='add')action='skip';}
        else if(!key)action='skip';
        else if(action!=='skip')action='add';
        return {...row,duplicateKind,duplicateId:existing?.id||null,action};
      });
    };
    const renderPreview=()=>{
      refreshDuplicates();
      const preview=$('#aprd-import-preview');
      const hasRows=importRows.length>0;
      preview.hidden=!hasRows;
      $('#aprd-import-status').hidden=hasRows;
      const steps=dialog.querySelectorAll('.aprd-import-steps li:not(.aprd-step-line)');
      if(steps[0])steps[0].classList.toggle('done',hasRows);
      if(steps[1])steps[1].classList.toggle('on',hasRows);
      if(!hasRows){
        $('[data-import-confirm]').disabled=true;
        $('[data-import-confirm]').textContent='确认导入';
        $('#aprd-import-warnings').hidden=true;
        return;
      }
      const completeRow=row=>String(row.name||'').trim()&&String(row.subject||'').trim();
      const incomplete=importRows.filter(row=>!completeRow(row)).length;
      const additions=importRows.filter(row=>row.action==='add'&&completeRow(row)).length;
      const updates=importRows.filter(row=>row.action==='update'&&completeRow(row)).length;
      const skipped=importRows.filter(row=>row.action==='skip').length;
      const validTotal=additions+updates;
      $('#aprd-import-summary').innerHTML='<span class="aprd-chip total">共识别 <b>'+importRows.length+'</b> 条</span>'
        +'<span class="aprd-chip add">新增 <b>'+additions+'</b></span>'
        +'<span class="aprd-chip update">更新 <b>'+updates+'</b></span>'
        +'<span class="aprd-chip skip">跳过 <b>'+skipped+'</b></span>'
        +(incomplete?'<span class="aprd-chip warn">'+incomplete+' 条待补全</span>':'');
      $('#aprd-import-warnings').hidden=!importWarnings.length;
      $('#aprd-import-warnings').textContent=importWarnings.join('；');
      $('#aprd-import-rows').innerHTML=importRows.map((row,index)=>{
        const status=row.duplicateKind==='file'?'文件内重复':row.duplicateKind==='existing'?'名册已存在':(!row.name||!row.subject?'信息不完整':'可导入');
        const options=row.duplicateKind==='file'?'<option value="skip" selected>跳过重复行</option>':row.duplicateKind==='existing'?'<option value="skip" '+(row.action==='skip'?'selected':'')+'>跳过已存在</option><option value="update" '+(row.action==='update'?'selected':'')+'>更新已有人员</option>':'<option value="add" '+(row.action==='add'?'selected':'')+'>新增人员</option><option value="skip" '+(row.action==='skip'?'selected':'')+'>跳过此行</option>';
        const rowGrade=row.grade||importGrade;
        const rowGrades=[...new Set([...gradeList,rowGrade].filter(Boolean))];
        return '<tr><td>'+esc(row.serial||index+1)+'</td>'
          +'<td><input data-import-field="name" data-index="'+index+'" value="'+escAttr(row.name||'')+'" aria-label="姓名"></td>'
          +'<td><input data-import-field="subject" data-index="'+index+'" value="'+escAttr(row.subject||'')+'" aria-label="学科"></td>'
          +'<td><input data-import-field="department" data-index="'+index+'" value="'+escAttr(row.department||importDept)+'" aria-label="归属部门" placeholder="高中部"></td>'
          +'<td><select data-import-field="grade" data-index="'+index+'" aria-label="归属年级">'+optHtml(rowGrades,rowGrade)+'</select></td>'
          +'<td><div class="aprd-imp-act-cell"><select data-import-action="'+index+'">'+options+'</select><small class="aprd-import-row-status">'+status+'</small></div></td></tr>';
      }).join('');
      $('[data-import-confirm]').disabled=!validTotal;
      $('[data-import-confirm]').textContent=validTotal?'确认导入（'+validTotal+' 人）':'确认导入';
    };
    let importWarnings=[];
    const acceptParsed=(result)=>{
      importRows=(result.rows||[]).map((row,index)=>{
        const resolvedSubject=String(row.subject||'').trim()||importSubject;
        const resolvedDept=String(row.department||'').trim()||importDept;
        const resolvedGrade=String(row.grade||'').trim()||importGrade;
        return {...row,serial:row.serial||index+1,subject:resolvedSubject,department:resolvedDept,grade:resolvedGrade,action:row.name&&resolvedSubject?'add':'skip'};
      });
      importWarnings=[...(result.warnings||[])];
      if(result.grade&&result.grade!==importGrade)importWarnings.unshift('文件标题识别到'+result.grade+'，当前导入目标为'+importGrade+'；可在上方切换目标年级或在预览表逐行调整。');
      renderPreview();
    };
    $('#aprd-import-dept').onchange=e=>{
      importDept=e.target.value;
      if(importRows.length){importRows.forEach(r=>{r.department=importDept;});renderPreview();}
    };
    $('#aprd-import-grade').onchange=e=>{
      importGrade=e.target.value;
      if(importRows.length){importRows.forEach(r=>{r.grade=importGrade;});renderPreview();}
    };
    $('#aprd-import-subject').onchange=e=>{
      importSubject=e.target.value;
      if(importRows.length&&importSubject){importRows.forEach(r=>{r.subject=importSubject;});renderPreview();}
    };
    $('[data-import-clear]').onclick=()=>{
      importRows=[];importWarnings=[];
      updateStatus('上传文件或粘贴表格后，这里会展示可逐行修改的核对预览；只有点击右下角「确认导入」才会写入花名册。');
      renderPreview();
    };
    const parseFile=async(file)=>{
      if(!file)return;
      $('#aprd-import-status').hidden=false;
      updateStatus('正在解析 '+file.name+'…');
      $('[data-import-confirm]').disabled=true;
      try{
        const result=await parseRosterFile(file,importGrade,updateStatus);
        acceptParsed(result);
        const recognizedCount=Number.isFinite(Number(result.recognizedCount))?Number(result.recognizedCount):result.rows.length;
        const expectedCount=Number(result.expectedCount)||result.rows.length;
        updateStatus(recognizedCount<expectedCount
          ? '识别完成：有效识别 '+recognizedCount+' / '+expectedCount+' 条，缺失项已保留，请逐项补全或跳过。'
          : '识别完成：'+recognizedCount+' 条，请逐项核对后确认导入。');
      }catch(error){$('#aprd-import-status').hidden=false;updateStatus(error.message||'文件解析失败');toast(error.message||'文件解析失败','err');}
    };
    const fileInput=$('#aprd-import-file');
    const dropZone=$('.aprd-upload-zone');
    $('[data-import-browse]').addEventListener('click',(event)=>{event.preventDefault();fileInput.click();});
    dropZone.addEventListener('click',(event)=>{if(!event.target.closest('[data-import-browse]'))fileInput.click();});
    dropZone.addEventListener('dragover',(event)=>{event.preventDefault();dropZone.classList.add('is-drag');});
    dropZone.addEventListener('dragleave',()=>dropZone.classList.remove('is-drag'));
    dropZone.addEventListener('drop',(event)=>{event.preventDefault();dropZone.classList.remove('is-drag');const file=event.dataTransfer?.files?.[0];if(file)parseFile(file);});
    fileInput.onchange=()=>{const file=fileInput.files?.[0];fileInput.value='';if(file)parseFile(file);};
    $('[data-import-paste]').onclick=async()=>{
      const text=$('#aprd-import-text').value.trim();
      if(!text){toast('请先粘贴 Excel 表格内容','warn');return;}
      $('#aprd-import-status').hidden=false;
      updateStatus('正在解析粘贴的表格…');
      try{acceptParsed(await parseRosterText(text,importGrade));updateStatus('解析完成，请检查预览后确认导入。');}
      catch(error){$('#aprd-import-status').hidden=false;updateStatus(error.message||'粘贴内容解析失败');toast(error.message||'解析失败','err');}
    };
    $('#aprd-import-rows').addEventListener('input',(event)=>{
      const input=event.target.closest('[data-import-field]');
      if(!input)return;
      const index=Number(input.dataset.index),field=input.dataset.importField;
      if(importRows[index])importRows[index][field]=input.value;
    });
    $('#aprd-import-rows').addEventListener('change',(event)=>{
      const action=event.target.closest('[data-import-action]');
      if(action){const row=importRows[Number(action.dataset.importAction)];if(row)row.action=action.value;renderPreview();return;}
      const field=event.target.closest('[data-import-field]');
      if(field){
        const index=Number(field.dataset.index);
        if(importRows[index])importRows[index][field.dataset.importField]=field.value;
        if(['name','subject'].includes(field.dataset.importField))renderPreview();
      }
    });
    $('[data-import-confirm]').onclick=async()=>{
      refreshDuplicates();
      const selected=importRows.filter(row=>row.action!=='skip');
      const invalid=selected.filter(row=>!String(row.name||'').trim()||!String(row.subject||'').trim());
      if(invalid.length){toast('请先补全 '+invalid.length+' 条记录的姓名和学科，或将其设为跳过','warn');return;}
      const additions=selected.filter(row=>row.action==='add');
      const updates=selected.filter(row=>row.action==='update'&&row.duplicateId);
      try{
        $('[data-import-confirm]').disabled=true;
        $('#aprd-import-status').hidden=false;
        updateStatus('正在写入教师名单…');
        const steps=dialog.querySelectorAll('.aprd-import-steps li:not(.aprd-step-line)');
        if(steps[2])steps[2].classList.add('on');
        const teacherMeta={...(prefs.teacherMeta||{})};
        if(additions.length){
          const byGrade=new Map();
          for(const row of additions){
            const g=String(row.grade||importGrade||grade).trim();
            if(!byGrade.has(g))byGrade.set(g,[]);
            byGrade.get(g).push(row);
          }
          for(const [g,group] of byGrade){
            if(!grades.includes(g))await api.post('/grades',{name:g});
            const result=await api.post('/teachers',{grade:g,items:group.map(row=>({name:row.name,subject:row.subject}))});
            const addedIds=Array.isArray(result?.ids)?result.ids:[];
            group.forEach((row,index)=>{
              const id=addedIds[index];
              const dept=String(row.department||importDept||'').trim();
              if(id&&dept)teacherMeta[String(id)]={...(teacherMeta[String(id)]||{}),department:dept};
            });
          }
        }
        for(const row of updates){
          const g=String(row.grade||importGrade||grade).trim();
          await api.patch('/teachers/'+row.duplicateId,{name:row.name,subject:row.subject,grade:g,active:1});
          const dept=String(row.department||importDept||'').trim();
          if(dept)teacherMeta[String(row.duplicateId)]={...(teacherMeta[String(row.duplicateId)]||{}),department:dept};
        }
        if(JSON.stringify(teacherMeta)!==JSON.stringify(prefs.teacherMeta||{}))await savePrefs({teacherMeta});
        if(additions.length || updates.length)editConfirmedSheet();
        if(importGrade && importGrade!==grade)grade=importGrade;
        close();
        await load();
        toast('导入完成：新增 '+additions.length+' 人，更新 '+updates.length+' 人，跳过 '+(importRows.length-additions.length-updates.length)+' 人','ok',3600);
      }catch(error){
        $('[data-import-confirm]').disabled=false;
        updateStatus(error.message||'导入失败，请检查名单后重试');
        toast(error.message||'导入失败','err');
      }
    };
  };

  const openEditor = (title, fields, initial, onSave, setupForm) => {
    const dialog = document.createElement('div'); dialog.className='aprd-dialog';
    dialog.innerHTML = '<form class="aprd-editor"><h3>'+esc(title)+'</h3>'+
      fields.map(f=>{
        const value=initial[f.key]??'';
        const required=f.required?' required':'';
        const input=f.type==='select'?'<select name="'+escAttr(f.key)+'"'+required+'>'+f.options.map(o=>'<option '+(String(value)===String(o.value)?'selected':'')+' value="'+escAttr(o.value)+'">'+esc(o.label)+'</option>').join('')+'</select>'
          :f.type==='textarea'?'<textarea name="'+escAttr(f.key)+'">'+esc(value)+'</textarea>'
          /* combo：输入框 + datalist 候选。既能下拉选已有值，也能手动输入新值（用户 11-25 要求）。 */
          :f.type==='combo'?'<input name="'+escAttr(f.key)+'" type="text" list="'+escAttr(f.key)+'-list" value="'+escAttr(value)+'"'+required+' autocomplete="off">'
            +'<datalist id="'+escAttr(f.key)+'-list">'+(f.options||[]).map(o=>'<option value="'+escAttr(o.value??o)+'">'+esc(o.label??'')+'</option>').join('')+'</datalist>'
          :'<input name="'+escAttr(f.key)+'" type="'+(f.type||'text')+'" value="'+escAttr(value)+'"'+required+(f.readOnly?' readonly':'')+(f.min!==undefined?' min="'+f.min+'"':'')+(f.step?' step="'+f.step+'"':'')+'>';
        return '<label>'+esc(f.label)+input+'</label>';
      }).join('')+
      '<div class="aprd-foot"><button type="button" data-cancel>取消</button><button class="primary" type="submit">保存</button></div></form>';
    (root.querySelector('.attendance-prd') || root).append(dialog); const form=dialog.querySelector('form');
    classPicker(form.elements.namedItem('class_name'), { courses: timetableCourses, qualified: true });
    setupForm?.(form);
    const cancel=dialog.querySelector('[data-cancel]');
    const submit=form.querySelector('[type="submit"]');
    cancel.onclick=()=>dialog.remove();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      const data=Object.fromEntries(new FormData(form));
      submit.disabled=cancel.disabled=true;
      try{await onSave(data);dialog.remove();}
      catch(error){toast(error.message||'保存失败','err');}
      finally{submit.disabled=cancel.disabled=false;}
    };
  };
  const editLeaveRecord = (record = null, defaultTeacher = null, { fixedTeacher = false } = {}) => {
    const recordName=record?.name||record?.teacher||'';
    const unitOf=record?.duration_unit==='month'?'month':record?.duration_unit==='hour'?'hour':'day';
    const startDate = record?.start_date || date;
    const endDate = record?.end_date || startDate;
    const [startTime,endTime] = resolvePeriodRange(period);
    const dayParts = leaveDayParts().slice(0, 2);
    const legacyPart = record?.duration_unit === 'morning' ? '上午' : record?.duration_unit === 'afternoon' ? '下午' : '';
    const recordPart = leaveDayPartLabel(record?.day_part || legacyPart);
    const dayPart = startDate===endDate && dayParts.some(part=>part.label===recordPart) ? recordPart : '';
    // 旧记录的小时/月数没有起止钟点，保留原值供编辑；旧的全天档位不能覆盖实际日期跨度。
    const legacyManual = record?.duration_manual == null
      && (unitOf!=='day' || (!recordPart && !dayPart));
    const storedAmount = unitOf==='hour' ? record?.hours : unitOf==='month' ? record?.months : record?.days;
    const amount = record && (record.duration_manual || legacyManual) ? (storedAmount || record.duration || '') : '';
    openEditor(record?'修改请假记录':'登记请假',[
      /* 教师直接手输：全校名单太长，下拉翻半天反而慢 */
      {key:'teacher',label:'教师姓名',type:'text',required:true,readOnly:fixedTeacher},
      {key:'type',label:'类型',type:'select',required:!record,options:[
        {value:'',label:record?'取消请假':'请选择请假类型'},...LEAVE_TYPES.map(x=>({value:x,label:x})),
      ]},
      {key:'start_date',label:'开始日期',type:'date'},
      {key:'end_date',label:'结束日期',type:'date'},
      // 日期、钟点和时段用于自动计算，手填时长只覆盖计算结果。
      {key:'duration_unit',label:'时长单位',type:'select',options:[
        {value:'hour',label:'小时'},
        {value:'day',label:'天'},
        {value:'month',label:'月'},
      ]},
      {key:'start_time',label:'开始时间',type:'time'},
      {key:'end_time',label:'结束时间',type:'time'},
      {key:'day_part',label:'当天时段',type:'select',options:[
        {value:'',label:'全天'},...dayParts.map(part=>({value:part.label,label:part.label+'（0.5天）'})),
      ]},
      {key:'days',label:'请假时长（选填，留空自动计算）',type:'number',min:'0.01',step:'any'},
      {key:'remark',label:'备注',type:'textarea'},
    ],{
      teacher:recordName||defaultTeacher?.name||'',
      type:record?.type||'',start_date:startDate,end_date:endDate,
      start_time:record?.start_time||startTime,end_time:record?.end_time||endTime,
      days:amount,duration_unit:unitOf,day_part:dayPart,remark:record?.remark||'',
    },async data=>{
      const teacherName=String((fixedTeacher?defaultTeacher?.name:data.teacher)||'').trim();
      if(data.type && !teacherName)throw new Error('请填写教师姓名');
      if(!record && !data.type)throw new Error('请选择请假类型');
      const who=fixedTeacher ? defaultTeacher : teachers.find(x=>x.name===teacherName);
      const duration = data.type ? calculateLeaveDuration(data) : null;
      await setGridLeaveMark(record,data.type||'');
      await queueSave(async()=>{
        const next=record ? leaveRecords.filter(x=>String(x.id)!==String(record.id)) : leaveRecords.slice();
        if(data.type){
          next.push({
            ...(record||{}),id:record?.id||Date.now(),grade:record?.grade||who?.grade||grade,
            name:teacherName,
            subject:(teacherName===recordName ? record?.subject : '')||who?.subject||record?.subject||'',
            type:data.type,start_date:data.start_date,end_date:data.end_date,
            start_time:data.duration_unit==='hour'?data.start_time||'':'',
            end_time:data.duration_unit==='hour'?data.end_time||'':'',
            ...duration,day_part:duration.day_part||'',months:duration.months||0,
            duration_manual:!!String(data.days??'').trim(),status:record?.status||'已批',remark:data.remark||'',
          });
        }
        await savePrefs({leaves:next});
        leaveRecords=next;
      });
      editConfirmedSheet();
      await load();
    }, form=>{
      const {duration_unit:unit,start_date:start,end_date:end,start_time:from,end_time:to,day_part:part,days:manual}=form.elements;
      let inheritedAmount=manual.value!=='';
      const preview=document.createElement('output');
      preview.setAttribute('aria-live','polite');
      manual.after(preview);
      const toggleField=(field,visible)=>{
        field.disabled=!visible;
        field.closest('label').style.display=visible?'':'none';
      };
      const updatePreview=()=>{
        toggleField(from,unit.value==='hour');
        toggleField(to,unit.value==='hour');
        toggleField(part,unit.value==='day'&&!!start.value&&start.value===end.value);
        try{
          const inputs=Object.fromEntries(new FormData(form));
          const automatic=calculateLeaveDuration({...inputs,days:''});
          preview.textContent='自动计算：'+formatLeaveDuration(automatic)+(unit.value==='month'?'（按日历月计算）':'');
        }catch(error){preview.textContent=error.message;}
      };
      unit.addEventListener('change',()=>{
        manual.value='';inheritedAmount=false;updatePreview();
      });
      [start,end,from,to,part].forEach(field=>field.addEventListener('input',()=>{
        if(inheritedAmount){manual.value='';inheritedAmount=false;}
        updatePreview();
      }));
      manual.addEventListener('input',()=>{inheritedAmount=false;});
      updatePreview();
    });
  };
  const handleClassStatus = async teacher => {
    const table=await getTable('class');
    const records=(table.rows||[]).filter(row=>{
      const data=rowData(row), record=data.__classRecord||{};
      return !data.__deleted && row.teacher===teacher.name && Number(record.period??period)===Number(period);
    });
    const current=deriveRosterState(teacher,{seatRows:details.seat?.rows||[],classRows:table.rows||[],researchRows:details.research?.rows||[],leaveRecords,date,period}).class;
    const existing=records.find(row=>String(rowData(row).__classRecord?.class_name||'').trim())||records[0];
    const existingData=existing?{...rowData(existing).__classRecord}:{};
    const hasClassName=!!String(existingData.class_name||'').trim();
    if(records.length&&hasClassName&&(current==='y'||current==='n')){
      const next=nextTriState(current);
      records.forEach(row=>{
        const data={...rowData(row)},record={...data.__classRecord,status:next};
        row.data={...data,__classRecord:record};
      });
      await saveRows('class',table,table.rows||[]);
      await load();
      return;
    }
    openEditor('登记上课情况',[
      {key:'class_name',label:'班级',required:true},
      {key:'period',label:'节次',type:'select',options:DEFAULT_PERIODS.map(p=>({value:p.no,label:p.label}))},
      {key:'status',label:'上课状态',type:'select',options:[{value:'u',label:'未登记'},{value:'y',label:'已上课'},{value:'n',label:'未上课'}]},
      {key:'listeners',label:'听课教师'},
      {key:'remark',label:'备注',type:'textarea'},
    ],{
      class_name:existingData.class_name||'',period:String(existingData.period??period),
      status:existingData.status==='n'?'n':'y',
      listeners:Array.isArray(existingData.listeners)?existingData.listeners.join('、'):'',
      remark:existingData.remark||'',
    },async data=>{
      let row=existing;
      if(!row){
        row=(table.rows||[]).find(item=>item.teacher===teacher.name&&!rowData(item).__classRecord&&!rowData(item).__deleted);
        if(!row){row={teacher:teacher.name,subject:teacher.subject||'',data:{}};table.rows.push(row);}
      }
      const record={
        ...existingData,class_name:String(data.class_name||'').trim(),period:Number(data.period??period),
        status:data.status||'u',
        listeners:String(data.listeners||'').split(/[、,，]/).map(x=>x.trim()).filter(Boolean),
        remark:data.remark||'',
      };
      row.data={...rowData(row),__classRecord:record};
      await saveRows('class',table,table.rows||[]);
      await load();
    });
  };
  const handleResearchStatus = async teacher => {
    const table=await getTable('research');
    const subjectName=String(teacher.subject||'').trim();
    const members=teachers.filter(item=>String(item.subject||'').trim()===subjectName).map(item=>item.name);
    const existing=(table.rows||[]).find(row=>{
      const data=rowData(row),record=data.__research||{};
      return !data.__deleted && !!data.__research
        && String(record.subject||row.subject||'').trim()===subjectName
        && matchesAttendancePeriod(record.period_time,period);
    });
    const updateAttendance=async(row,record,formData=null)=>{
      const attendees=new Set(Array.isArray(record.attendees)?record.attendees:[]);
      attendees.add(teacher.name);
      const present=members.filter(name=>attendees.has(name));
      const nextRecord={
        ...record,...(formData||{}),subject:subjectName,expected:members.length,
        attendees:present,absent:members.filter(name=>!present.includes(name)),
        status:present.length?'已登记':'待登记',
      };
      row.data={...rowData(row),__research:nextRecord};
      await saveRows('research',table,table.rows||[]);
      await load();
    };
    if(existing){
      const record={...rowData(existing).__research};
      if(!String(record.period_time||'').trim()||!String(record.host||'').trim()){
        openEditor('完善教研登记',[
          {key:'period_time',label:'节次/时间',required:true},
          {key:'location',label:'地点'},
          {key:'host',label:'主持人',required:true},
        ],{period_time:record.period_time||(period===0?'全天':'第'+period+'节'),location:record.location||'',host:record.host||teacher.name},
        async data=>updateAttendance(existing,record,data));
        return;
      }
      const attendees=new Set(Array.isArray(record.attendees)?record.attendees:[]);
      if(attendees.has(teacher.name))attendees.delete(teacher.name);else attendees.add(teacher.name);
      const present=members.filter(name=>attendees.has(name));
      existing.data={...rowData(existing),__research:{
        ...record,subject:subjectName,expected:members.length,attendees:present,
        absent:members.filter(name=>!present.includes(name)),status:present.length?'已登记':'待登记',
      }};
      await saveRows('research',table,table.rows||[]);
      await load();
      return;
    }
    openEditor('登记教研签到',[
      {key:'period_time',label:'节次/时间',required:true},
      {key:'location',label:'地点'},
      {key:'host',label:'主持人',required:true},
    ],{period_time:(period===0?'全天':'第'+period+'节'),location:'',host:teacher.name},async data=>{
      const attendees=[teacher.name];
      table.rows.push({
        teacher:subjectName||teacher.name,subject:subjectName,
        data:{__research:{
          ...data,subject:subjectName,expected:members.length,attendees,
          absent:members.filter(name=>!attendees.includes(name)),status:'已登记',
        }},
      });
      await saveRows('research',table,table.rows);
      await load();
    });
  };
  const toggle = async (teacher,key) => {
    const t=await getTable('seat');
    let row=t.rows.find(r=>r.teacher===teacher.name);
    if(!row){row={teacher:teacher.name,subject:teacher.subject||'',data:{}};t.rows.push(row);}
    const d={...rowData(row)}, periods={...(d.__periods||{})}, cur={...(periods[String(period)]||{})};
    if(key==='listen'){
      cur.listen_class=cur.listen_class?'':'未指定班级';
    } else cur[key]=nextTriState(cur[key]||'u');
    periods[String(period)]=cur; d.__periods=periods; row.data=d;
    await persistAndReload('seat',t.rows);
  };
  const exportFormats = [
    ['xlsx','Excel 表格','立即导出 Excel'], ['png','PNG 图片','预览并导出 PNG'],
    ['pdf','PDF 文档','打印 / 导出 PDF'], ['csv','CSV 文件','立即导出 CSV'],
  ];
  const exportDefaults = () => ({
    type:tab, grade:tab==='roster' && allGrades ? '' : grade, department, subject, search,
    range:viewPeriod, date, month:summaryMonth, year:viewYear, period, format:'xlsx',
  });
  const exportDates = (selection) => {
    if(selection.range==='day')return [selection.date,selection.date];
    const prefix=selection.range==='month' ? selection.month : selection.year;
    if(selection.range==='year')return [prefix+'-01-01',prefix+'-12-31'];
    const [year,month]=prefix.split('-').map(Number);
    const last=new Date(Date.UTC(year,month,0)).getUTCDate();
    return [prefix+'-01',prefix+'-'+last];
  };
  const exportNames = (selection) => {
    const label=TABS.find(([type])=>type===selection.type)[1];
    const title=(selection.grade||'全部年级')+label;
    const scope=[selection.department,selection.subject].filter(Boolean).join('-');
    const time = selection.type==='roster' ? '' : ({
      day:selection.date+'-'+(selection.type==='summary'?'日汇总':selection.period?'第'+selection.period+'节':'全天'),
      month:selection.month+'-月累计', year:selection.year+'年-年累计',
    })[selection.range];
    return {title,fileBase:[title,scope,time].filter(Boolean).join('-').replace(/[<>:"/\\|?*]/g,'-')};
  };
  const exportMenuHtml = () => '<button type="button" class="aprd-op aprd-export-toggle aprd-always-on" data-roster-export-toggle>↓ 导出</button>';
  const matchesExportPerson = (person, selection) =>
    (!selection.department || deptOf(person)===selection.department)
    && (!selection.subject || (person.subject||'未填学科')===selection.subject)
    && (!selection.search || [person.name,person.subject,deptOf(person)].join(' ').toLowerCase().includes(selection.search.trim().toLowerCase()));
  const exportQuery = (session, selectedGrade, selection) => {
    const params=selection.range==='day' ? {sheet_date:selection.date}
      : {month:selection.month,include_rows:'1'};
    const key=JSON.stringify([selectedGrade,params]);
    if(!session.cache.has(key)){
      const request=api.get('/attendance',{grade:selectedGrade,...params});
      session.cache.set(key,request);
      request.catch(()=>session.cache.delete(key));
    }
    return session.cache.get(key);
  };
  const getExportDay = async (session, selectedGrade, selection) => {
    if(selectedGrade===grade && selection.date===date)return details;
    const key=JSON.stringify(['detail',selectedGrade,selection.date]);
    if(!session.cache.has(key)){
      const request=(async()=>{
        const head=await exportQuery(session,selectedGrade,selection);
        const entries=await Promise.all(Object.keys(TYPE).map(async type=>{
          const table=keeperForDailySlot(head,selection.date,selectedGrade,type);
          return [type,table ? await api.get('/attendance/'+encodeURIComponent(table.id)) : null];
        }));
        return Object.fromEntries(entries);
      })();
      session.cache.set(key,request);
      request.catch(()=>session.cache.delete(key));
    }
    return session.cache.get(key);
  };
  const mergeExportMonths = (chunks) => {
    const merged = new Map();
    for(const rows of chunks)for(const row of rows){
      const key = row.teacherId == null ? 'name:'+String(row.name||'').trim()+'|'+String(row.subject||'').trim() : 'id:'+row.teacherId;
      const totals=merged.get(key)||{...row,seatPresent:0,classes:0,listens:0,research:0,leaveDays:0,leaveHours:0};
      for(const field of ['seatPresent','classes','listens','research','leaveDays','leaveHours'])totals[field]+=Number(row[field])||0;
      merged.set(key,totals);
    }
    return [...merged.values()].map((row,index)=>({...row,serial:index+1}));
  };
  const buildExportSelection = async (session, selection) => {
    const {type,range}=selection;
    const {title,fileBase}=exportNames(selection);
    const people=rosterTeachers.filter(person=>(!selection.grade||(person.grade&&sameGrade(person.grade,selection.grade)))&&matchesExportPerson(person,selection));
    const watermark=session.watermarkOn ? session.watermarkText.trim()||title : '';
    if(type==='roster'){
      const rows=people.map((person,index)=>[index+1,deptOf(person),person.grade,person.name,person.subject||'',
        prefs.teacherMeta?.[String(person.id)]?.employmentStatus||(isOnDuty(person)?'在职':'停用'),hireDateOf(person),phoneOf(person),noteOf(person)]);
      return {fileBase,watermark,grid:[[title],['共 '+rows.length+' 人'],['序号','归属部门','归属年级','姓名','学科','在职状态','入职时间','手机号','备注'],...rows]};
    }
    const [start,end]=exportDates(selection);
    const selectedPeriod=type==='summary'||range!=='day' ? 0 : selection.period;
    const selectedGrades=selection.grade?[selection.grade]:grades;
    const parts=[];
    const gradeOfLeave=(record)=>{
      if(record.grade)return record.grade;
      const candidates=rosterTeachers.filter(person=>person.name===(record.name||record.teacher) && (!record.subject||person.subject===record.subject));
      return new Set(candidates.map(person=>person.grade)).size===1 ? candidates[0]?.grade : '';
    };
    const scopedLeaves=leaveRecords.filter(record=>{
      if(record.status==='已撤销')return false;
      if(selectedPeriod && record.source==='grid' && Number(record.source_period) && Number(record.source_period)!==selectedPeriod)return false;
      const recordGrade=gradeOfLeave(record);
      if(selection.grade && (!recordGrade || !sameGrade(recordGrade,selection.grade)))return false;
      const matching=rosterTeachers.filter(person=>person.name===(record.name||record.teacher)
        && (!recordGrade||sameGrade(person.grade,recordGrade)) && (!record.subject||person.subject===record.subject));
      return matching.length ? matching.some(person=>people.includes(person))
        : matchesExportPerson({...record,name:record.name||record.teacher},selection);
    }).map(record=>{
      const recordGrade=gradeOfLeave(record);
      return {...record,grade:recordGrade ? grades.find(item=>sameGrade(item,recordGrade))||recordGrade : ''};
    });
    const periodRange=(selectedGrade,selectedDate)=>number=>resolvePeriodRange(number,selectedGrade,selectedDate);
    if(type==='leave'){
      const grid=buildAttendanceExportGrid({type,grade:selection.grade,date:start,endDate:end,period:selectedPeriod,
        teachers:people,teacherMeta:prefs.teacherMeta,leaveRecords:scopedLeaves,resolvePeriodRange:periodRange(selection.grade,start)});
      if(range!=='day')grid[1]=[start+' 至 '+end];
      grid[2]=['请假 '+splitAttendanceExportGrid(grid).rows.length+' 条'];
      return {fileBase,watermark,grid};
    }
    for(const selectedGrade of selectedGrades){
      const list=people.filter(person=>person.grade&&sameGrade(person.grade,selectedGrade)&&Number(person.active??1)===1);
      const gradeLeaves=scopedLeaves.filter(record=>record.grade&&sameGrade(record.grade,selectedGrade));
      const options={grade:selectedGrade,date:start,period:selectedPeriod,teachers:list,leaveRecords:gradeLeaves,
        teacherMeta:prefs.teacherMeta,resolvePeriodRange:periodRange(selectedGrade,start)};
      if(range!=='day'){
        const months=range==='month'?[selection.month] : Array.from({length:12},(_,index)=>selection.year+'-'+String(index+1).padStart(2,'0'));
        const chunks=[];
        for(let index=0;index<months.length;index+=3){
          chunks.push(...await Promise.all(months.slice(index,index+3).map(async month=>{
            const tables=await exportQuery(session,selectedGrade,{range:'month',month});
            if(type==='summary' && tab==='summary' && months.length===1 && selectedGrade===grade && month===summaryMonth && isMonthlySummary(tab) && !monthly?.loading && !monthly?.error){
              return summaryRows().filter(row=>list.some(person=>row.teacherId!=null ? String(row.teacherId)===String(person.id)
                : row.name===person.name && (!row.subject||row.subject===person.subject)));
            }
            return summarizeAttendanceMonth({month,grade:selectedGrade,teachers:list,tables,leaveRecords:gradeLeaves});
          })));
        }
        const summary=mergeExportMonths(chunks).filter(RANGE_FILTER[type]||(()=>true));
        const statusFields={seat:SUMMARY_COUNT_FIELDS,class:SUMMARY_COUNT_FIELDS.filter(([key])=>['classes','listens'].includes(key)),research:SUMMARY_COUNT_FIELDS.filter(([key])=>key==='research')};
        if(type==='summary'){
          parts.push(buildAttendanceExportGrid({...options,type,summaryRows:summary}));
        }else{
          const fields=statusFields[type];
          const rows=summary.map((row,index)=>[index+1,deptOf(row),selectedGrade,row.name,row.subject||'',
            ...fields.map(([key])=>row[key]||0),formatLeaveDuration({days:row.leaveDays,hours:row.leaveHours})]);
          parts.push([[title],[start+' 至 '+end],['共 '+rows.length+' 人'],
            ['序号','归属部门','归属年级','姓名','学科',...fields.map(([,label])=>label),'请假时长'],...rows]);
        }
        continue;
      }
      const data=await getExportDay(session,selectedGrade,selection);
      const current=selectedGrade===grade && start===date && (type==='summary'||selectedPeriod===period) && viewPeriod==='day';
      const stored=objectValue(data[TYPE[type]||'seat']?.meta).workspace_results?.[type==='summary'?'summary':type+':'+selectedPeriod];
      const result=current?(isEditing(type)?null:confirmedResult(type)):stored;
      const matchEntry=({teacher})=>list.some(person=>teacher?.id!=null ? String(person.id)===String(teacher.id)
        : person.name===teacher?.name && person.subject===teacher?.subject);
      const dayRows={seatRows:current?getDraftRows('seat'):data.seat?.rows||[],
        classRows:current?getDraftRows('class'):data.class?.rows||[],
        researchRows:current?getDraftRows('research'):data.research?.rows||[]};
      if(type==='class'||type==='research'){
        options.worksheetEntries=Array.isArray(result?.rows)?result.rows.filter(matchEntry)
          : current ? worksheetEntries(type,isEditing(type)).filter(matchEntry)
          : list.map(teacher=>({teacher,state:worksheetState(teacher,type,dayRows[type+'Rows'],false,{
              data,date:start,period:selectedPeriod,leaveRecords:gradeLeaves,seatRows:dayRows.seatRows,
            })})).filter(({state})=>includedInWorksheet(state,type));
      }
      if(type==='summary'){
        const source=current?summaryRows():result?.rows;
        if(Array.isArray(source))options.summaryRows=source.filter(row=>list.some(person=>row.teacherId!=null
          ?String(row.teacherId)===String(person.id):row.name===person.name&&(!row.subject||row.subject===person.subject)));
      }
      parts.push(buildAttendanceExportGrid({...options,...dayRows,type}));
    }
    if(parts.length===1 && range==='day')return {fileBase,watermark,grid:parts[0]};
    const sections=parts.map(splitAttendanceExportGrid);
    const headers=sections.find(section=>section.rows.length)?.headers||sections[0]?.headers||['序号','姓名'];
    const rows=sections.flatMap(section=>section.rows.map(row=>headers.map(header=>row[section.headers.indexOf(header)]??'')));
    rows.forEach((row,index)=>{row[0]=index+1;});
    return {fileBase,watermark,grid:[[title],[range==='day'?start:start+' 至 '+end],['共 '+rows.length+' 人'],headers,...rows]};
  };
  const exportDialogHtml = () => {
    if(!exportSession)return '';
    const current=exportSession.selection;
    const names=exportNames(current);
    const option=(value,label,selected)=>'<option value="'+esc(value)+'"'+(String(value)===String(selected)?' selected':'')+'>'+esc(label)+'</option>';
    const select=(name,label,values)=>'<label>'+label+'<select data-export-field="'+name+'">'+values
      .map(([value,text])=>option(value,text,current[name])).join('')+'</select></label>';
    const choices=(values,all)=>[['',all],...[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN')).map(value=>[value,value])];
    return `<dialog class="attendance-prd aprd-export-dialog" aria-labelledby="aprd-export-title">
      <section class="aprd-editor">
        <header><h3 id="aprd-export-title">导出报表</h3><div class="aprd-export-buttons"><button type="button" data-export-import>导入数据</button><button type="button" data-export-close aria-label="关闭">×</button></div></header>
        <div class="aprd-export-controls">
          <div class="aprd-export-caption"><b>选择导出的表</b><span data-export-count role="status"></span></div>
          <div class="aprd-export-buttons">${TABS.map(([type,label])=>`<button type="button" data-export-type="${type}" aria-pressed="${type===current.type}">${label}</button>`).join('')}</div>
          <div class="aprd-export-fields">
            ${select('department','部门',choices([...orgDepartments.map(item=>item.name),...rosterTeachers.map(deptOf),current.department],'全部部门'))}
            ${select('grade','年级',[['','全部年级'],...grades.map(value=>[value,value])])}
            ${select('subject','学科',choices([...orgSubjects,...rosterTeachers.map(teacher=>teacher.subject||'未填学科'),current.subject],'全部学科'))}
            <button type="button" data-export-reset>重置筛选</button>
          </div>
          <div class="aprd-export-fields" data-export-time>
            <div class="aprd-export-buttons">${[['day','按日'],['month','按月'],['year','按年']].map(([range,label])=>`<button type="button" data-export-range="${range}" aria-pressed="${range===current.range}">${label}</button>`).join('')}</div>
            <label data-export-date="day">日期<input type="date" data-export-field="date" value="${esc(current.date)}" required></label>
            <label data-export-date="month">月份<input type="month" data-export-field="month" value="${esc(current.month)}" required></label>
            <label data-export-date="year">年份<input type="number" min="1000" max="9999" step="1" data-export-field="year" value="${esc(current.year)}" required></label>
            <div data-export-period>${select('period','节次',[[0,'全天'],...DEFAULT_PERIODS.map(item=>[item.no,item.label])])}</div>
          </div>
          ${current.search ? `<small data-export-inherited></small>` : ''}
        </div>
        <div class="aprd-export-formats">${exportFormats.map(([format,label])=>`<button type="button" data-export-format="${format}" aria-pressed="${format===current.format}">${label} · .${format}</button>`).join('')}</div>
        <div class="aprd-export-watermark">
          <label><input type="checkbox" id="aprd-export-watermark" ${exportSession.watermarkOn?'checked':''}> 图片和打印带水印</label>
          <input type="text" id="aprd-export-watermark-text" aria-label="水印文案" value="${esc(exportSession.watermarkText)}" placeholder="默认水印：${esc(names.title)}">
        </div>
        <footer class="aprd-foot"><span data-export-file></span><button type="button" data-export-close>取消</button>
          <button type="button" class="primary" data-export-confirm disabled>导出</button></footer>
      </section>
    </dialog>`;
  };
  const wireExportDialog = () => {
    const dialog=root.querySelector('.aprd-export-dialog');
    if(!dialog || !exportSession)return;
    const session=exportSession;
    const select=session.selection;
    const confirm=root.querySelector('[data-export-confirm]');
    const count=root.querySelector('[data-export-count]');
    const file=root.querySelector('[data-export-file]');
    const toggle=root.querySelector('#aprd-export-watermark');
    const watermark=root.querySelector('#aprd-export-watermark-text');
    const close=()=>{
      exportSession=null;
      dialog.close?.();
      paint();
      root.querySelector('[data-roster-export-toggle]')?.focus();
    };
    const refresh=async()=>{
      const revision=++session.revision;
      session.preview=null;
      confirm.disabled=true;
      const names=exportNames(select);
      const periodVisible=select.type!=='roster' && select.type!=='summary' && select.range==='day';
      root.querySelector('[data-export-time]').hidden=select.type==='roster';
      root.querySelector('[data-export-period]').hidden=!periodVisible;
      root.querySelectorAll('[data-export-date]').forEach(item=>{item.hidden=item.dataset.exportDate!==select.range;});
      for(const [key,active] of [['type',select.type],['range',select.range],['format',select.format]]){
        root.querySelectorAll('[data-export-'+key+']').forEach(item=>item.setAttribute('aria-pressed',String(item.getAttribute('data-export-'+key)===active)));
      }
      watermark.disabled=!session.watermarkOn || ['xlsx','csv'].includes(select.format);
      toggle.disabled=['xlsx','csv'].includes(select.format);
      watermark.placeholder='默认水印：'+names.title;
      file.textContent=names.fileBase+'.'+select.format;
      confirm.textContent=exportFormats.find(([format])=>format===select.format)[2];
      const inherited=root.querySelector('[data-export-inherited]');
      if(inherited)inherited.textContent=select.search ? '搜索：'+select.search : '';
      const valid=select.type==='roster' || (select.range==='day' ? /^\d{4}-\d{2}-\d{2}$/.test(select.date)
        : select.range==='month' ? /^\d{4}-(0[1-9]|1[0-2])$/.test(select.month) : /^[1-9]\d{3}$/.test(select.year));
      if(!valid){count.textContent='请填写有效时间';return;}
      count.textContent='正在计算导出范围…';
      try{
        const preview=await buildExportSelection(session,{...select});
        if(exportSession!==session || revision!==session.revision || !dialog.isConnected)return;
        session.preview=preview;
        const length=splitAttendanceExportGrid(preview.grid).rows.length;
        count.textContent='符合条件：'+length+(select.type==='leave'?' 条':' 人');
        confirm.disabled=!length;
      }catch(error){
        if(exportSession===session && revision===session.revision && dialog.isConnected)count.textContent=attendanceErrorText(error);
      }
    };
    for(const key of ['type','range','format']){
      root.querySelectorAll('[data-export-'+key+']').forEach(button=>button.onclick=()=>{
        select[key]=button.getAttribute('data-export-'+key);
        return refresh();
      });
    }
    root.querySelectorAll('[data-export-field]').forEach(field=>field.onchange=()=>{
      const key=field.dataset.exportField;
      select[key]=key==='period'?Number(field.value):field.value;
      return refresh();
    });
    root.querySelector('[data-export-reset]').onclick=()=>{
      Object.assign(select,{department:'',subject:'',search:'',grade:'',range:'day',date,
        month:date.slice(0,7),year:date.slice(0,4),period:0});
      root.querySelectorAll('[data-export-field]').forEach(field=>{field.value=String(select[field.dataset.exportField]);});
      return refresh();
    };
    toggle.onchange=()=>{session.watermarkOn=toggle.checked;return refresh();};
    watermark.oninput=()=>{session.watermarkText=watermark.value;return refresh();};
    root.querySelectorAll('[data-export-close]').forEach(button=>button.onclick=close);
    root.querySelector('[data-export-import]').onclick=()=>{close();const importer=root.querySelector('[data-roster-import],[data-summary-import]');if(importer)importer.click();else openRosterImport();};
    dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
    dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
    confirm.onclick=()=>{
      if(!session.preview)return;
      watermarkOn=session.watermarkOn; watermarkText=session.watermarkText;
      const data=session.preview;
      const format=select.format;
      close();
      try{exportRoster(format,data);}
      catch(error){toast(error.message||'导出失败','err');}
    };
    dialog.showModal?.();
    return refresh();
  };
  const worksheetState = (teacher,type,rows,useSeatDraft=isEditing(type), context={data:details,date,period,leaveRecords}) => {
    const published=objectValue(context.data.seat?.meta).workspace_confirmed?.[String(context.period)] || [];
    const inherited=useSeatDraft
      ? deriveTableGridState(teacher,'seat',getDraftRows('seat'),context)
      : published.find(row=>row?.id===String(teacher.id)) || {};
    const own=deriveTableGridState(teacher,type,rows,context);
    const mark=rows.find(row=>!rowData(row).__deleted && matchesGridTeacher(row,teacher)
      && rowData(row).__teacherGrid?.[String(context.period)]);
    const overrides=rowData(mark).__teacherGrid?.[String(context.period)]?.workspaceFields || [];
    const status = key => overrides.includes(key) || own[key]==='y' || own[key]==='n'
      ? own[key] : inherited[key] || 'u';
    const listeners=type==='class' ? [...new Set(rows.flatMap(row=>{
      const data=rowData(row),record=data.__classRecord;
      return !data.__deleted && record && Number(record.period??context.period)===context.period && matchesGridTeacher(row,teacher)
        ? record.listeners || [] : [];
    }))] : [];
    return {
      ...own,class:status('class'),listen:status('listen'),research:status('research'),
      remark:overrides.includes('remark') ? own.remark : own.remark || inherited.remark || '',
      leave:own.leave || '',listeners,
    };
  };
  const includedInWorksheet = (state,type) => !state.leave && (type==='class'
    ? state.class==='y' || state.listen==='y' : state.research==='y');
  const updateWorksheet = (teacher,type,key,value) => {
    const rows=getDraftRows(type);
    const prior=rows.find(row=>!rowData(row).__deleted && matchesGridTeacher(row,teacher));
    const mark=rowData(prior).__teacherGrid?.[String(period)];
    const next=updateTeacherGrid(rows,teacher,type,period,key,value,{leaveRecords,date});
    if(type!=='seat'){
      const fields=mark?.workspaceFields || [...(GRID_STATE_COLUMNS[type]||[]),'remark'].filter(field=>
        field==='leave'||field==='remark' ? !!mark?.[field] : mark?.[field]==='y'||mark?.[field]==='n');
      next.workspaceFields=[...new Set([...fields,key])];
    }
    return next;
  };
  /* 请假可能记在坐班表、教研表的下拉里，也可能只在请假总表里。
     挡勾选项要看的是「这一节他请没请假」，不能只看本表那一条记录。 */
  const rowLeaveOf = teacher => String(deriveRosterState(teacher, {
    leaveRecords, date, period,
    seatRows: getDraftRows('seat'), classRows: getDraftRows('class'), researchRows: getDraftRows('research'),
  }).leave || '');
  /* 五列全局互斥（用户 11-23 要求）：本表勾了某一项，其他三项在归属表里一并清掉。
     updateTeacherGrid 的互斥只管单张表，跨表管不着 —— 上课表勾了听课、坐班表还留着教研，
     两张表各说各的，导出和统计也跟着错。清完要落库，并告诉他旧表多了未确认变更。 */
  const clearOtherGridStates = (teacher, currentType, key) => {
    const cleared = [];
    const owners = new Set();
    for (const [otherKey, tableTypes] of Object.entries(GRID_STATE_OWNERS)) {
      if (otherKey === key) continue;
      for (const owner of tableTypes) {
        if (owner === currentType) continue;
        const own = deriveTableGridState(teacher, owner, getDraftRows(owner), { leaveRecords, date, period });
        if (own[otherKey] !== 'y' && own[otherKey] !== 'n') continue;
        updateWorksheet(teacher, owner, otherKey, 'u');
        cleared.push({ type: owner, key: otherKey });
        owners.add(owner);
      }
    }
    return { cleared, owners };
  };
  const saveClearedGridOwners = async owners => {
    try {
      for (const owner of owners) await persistDraft(owner, { reload: false });
    } catch (error) {
      toast('旧状态清理保存失败：' + attendanceErrorText(error), 'err', 5000);
    }
  };
  const applyGridExclusiveStates = async (teacher, currentType, key, value) => {
    if (value !== 'y' && value !== 'n') return;
    const { cleared, owners } = clearOtherGridStates(teacher, currentType, key);
    if (!cleared.length) return;
    await saveClearedGridOwners(owners);
    const names = cleared.map(item => SHEET_LABELS[item.type] + '的' + GRID_STATE_LABELS[item.key]);
    toast(teacher.name + '：已清掉' + names.join('、') + '，本时段只保留' + GRID_STATE_LABELS[key]
      + '（' + [...owners].map(owner => SHEET_LABELS[owner]).join('、') + '有未确认变更，点确认生成后同步）', 'warn', 6000);
  };
  /* 请假和四个勾选项也互斥：选了请假类型，本时段勾过的一律清掉，
     不然请假记录还在、勾也留着，导出会把两样都算上。
     updateTeacherGrid 在 key 属于状态列时会把其余状态列一起清空，写 'class' 就是整行清勾。 */
  const clearGridStatesForLeave = async (teacher, currentType) => {
    const owners = new Set(GRID_STATE_PRIORITY.flatMap(key => GRID_STATE_OWNERS[key]));
    const dirty = new Set();
    for (const owner of owners) {
      const own = deriveTableGridState(teacher, owner, getDraftRows(owner), { leaveRecords, date, period });
      if (!GRID_STATE_PRIORITY.some(key => own[key] === 'y' || own[key] === 'n')) continue;
      updateWorksheet(teacher, owner, 'class', 'u');
      /* 只落真正改过的表：getDraftRows('seat') 会给缺的人补空行，
         没改也去 persistDraft 就等于凭空往坐班表塞空记录。 */
      if (owner !== currentType) dirty.add(owner);
    }
    if (dirty.size) await saveClearedGridOwners(dirty);
    return dirty;
  };
  const worksheetEntries = (type, useSeatDraft=false, showAll=false) => {
    const draftRows = getDraftRows(type);
    const context = {leaveRecords,date,period};
    return teachers.flatMap(teacher => {
      if(type!=='seat'){
        const state = worksheetState(teacher,type,draftRows,useSeatDraft);
        return showAll || includedInWorksheet(state,type) ? [{teacher,state}] : [];
      }
      const merged = deriveRosterState(teacher,{...context,seatRows:draftRows,
        classRows:details.class?.rows||[],researchRows:details.research?.rows||[]});
      const own = deriveTableGridState(teacher,type,draftRows,context);
      const hasRecord = draftRows.some(row => !rowData(row).__deleted &&
        matchesGridTeacher(row,teacher) && rowData(row).__teacherGrid?.[String(period)]);
      const state = hasRecord ? {...merged,...own,leave:merged.leave||own.leave||''} : merged;
      return [{teacher,state,department:deptOf(teacher),remark:state.remark||noteOf(teacher)}];
    });
  };
  const matchesSheetFilter = row => {
    const teacher = row.id == null || row.start_date
      ? rosterTeachers.find(t=>t.name===row.name && (!row.subject||t.subject===row.subject) && (!row.grade||t.grade===row.grade))
      : null;
    const dept = teacher ? deptOf(teacher) : deptOf(row);
    return (!department || dept===department)
      && (!search || [row.name,row.subject,dept].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
      && (!subject || (row.subject||'未填学科')===subject);
  };
  const voiceButtonHtml = locked => '<button type="button" class="aprd-voice" data-workspace-voice'
    +(locked?' disabled':'')+'>'+icon('speak',15)+'语音速记</button>';
  /* 「新增」按页签各点各的：坐班/上课/教研登记一条本表记录，请假开请假表单，汇总表手工补一行。
     花名册不在这张表里——它的新增表单常驻在名单上方，工具栏不再放按钮（用户 11-26）。 */
  const ADD_ACTIONS = {
    roster:['data-add','新增教师'],seat:['data-add-record','新增坐班'],class:['data-add-record','新增上课'],
    research:['data-add-record','新增教研'],leave:['data-add-leave','新增请假'],summary:['data-add-summary','新增统计'],
  };
  /* 坐班/上课/教研的新增不再被「已确认」锁住（编辑按钮已去掉，用户 11-25）：
     点新增本身就进入编辑态（openAddRecord 里会设置）。请假/汇总保留原有节奏。 */
  const addButtonLocked = type => (type==='leave'||type==='summary') && (!!confirmedResult(type) && !isEditing(type));
  const addButtonHtml = (type,locked) => {
    if(type==='roster')return '<button type="button" class="aprd-op" data-roster-edit-toggle>'+(rosterEditing?'✓ 完成编辑':'✎ 编辑花名册')+'</button>'
      +'<button type="button" class="primary aprd-add-btn" data-add'+(!rosterEditing||locked?' disabled':'')
      +'>＋ 添加教师</button>';
    const [action,label]=ADD_ACTIONS[type]||['data-add-record','新增'];
    if(isTopEditTab(type)){
      const open=isTopEditOpen(type);
      return '<button type="button" class="aprd-op '+(open?'on':'')+'" data-'+type+'-edit-toggle'+(locked?' disabled':'')+'>'+(open?'编辑中':'编辑')+'</button>'
        +(open ? '<button type="button" class="aprd-op primary" data-'+type+'-confirm>确定</button><button type="button" class="aprd-op" data-'+type+'-cancel>取消（重置）</button><button type="button" class="primary aprd-add-btn" '+action+(locked?' disabled':'')+'>＋ '+esc(label)+'</button>' : '');
    }
    return '<button type="button" class="primary aprd-add-btn" '+action+(locked||addButtonLocked(type)?' disabled':'')+'>＋ '+esc(label)+'</button>';
  };
  const generateButtonHtml = locked => '<button type="button" class="primary" data-generate'
    +(locked||generating?' disabled':'')+'>'+(tab==='roster'?'✓ 确定':'确认生成')+'</button>';
  const editButtonHtml = () => '';
  const sheetStatusHtml = (type,locked,statusNote) => {
    /* 加载中的月度快照也要禁写，但它不是「只读累计」，状态别说成回看。 */
    if(locked)return '<span class="aprd-filter-count" role="status">'+esc(statusNote||rangeLabel()+'累计 · 只读回看')+'</span>';
    const confirmed=confirmedResult(type), editing=isEditing(type);
    const draft=type==='summary' && summaryDrafts.has(summaryDraftKey());
    const status=editing?'编辑中 · 修改后点确认生成':draft||!confirmed?'待确认':'';
    return status?'<span class="aprd-filter-count" role="status">'+status+'</span>':'';
  };
  const countOf = value => String(Number(value) || 0);
  const toolbarMainHtml = (type, extra = '', locked = false, statusNote = '') =>
    editButtonHtml(type,locked)+sheetStatusHtml(type,locked,statusNote)+extra;
  /* 草稿与已确认快照逐行比对，只在「编辑中」算差异：
     未确认变更 = 这次编辑里改了但还没重新确认生成的行数。 */
  const gridStateValue = value => value === 'y' || value === true ? 'y' : value === 'n' ? 'n' : 'u';
  const sheetRowKey = row => String(row?.teacher?.id ?? row?.id ?? row?.teacher?.name ?? row?.teacher ?? row?.name ?? '');
  const sheetRowSignature = (row, type) => {
    const state = row?.state || row || {};
    return (GRID_STATE_COLUMNS[type] || []).filter(key => key !== 'leave')
      .map(key => key + ':' + gridStateValue(state[key])).join('|')
      + '|leave:' + (state.leave || '') + '|remark:' + String(state.remark || '');
  };
  const sheetDirtyKeys = type => {
    const confirmed = TYPE[type] ? confirmedResult(type) : null;
    if (!confirmed || !Array.isArray(confirmed.rows) || !isEditing(type)) return new Set();
    const previous = new Map(confirmed.rows.map(row => [sheetRowKey(row), sheetRowSignature(row, type)]));
    const dirty = new Set();
    for (const entry of worksheetEntries(type, true, true)) {
      const key = sheetRowKey(entry);
      /* 只对「确认快照里有的行」报差异：万一云端把快照结构改了，宁可少报也不要把整表都标成已修改。 */
      if (previous.has(key) && previous.get(key) !== sheetRowSignature(entry, type)) dirty.add(key);
    }
    return dirty;
  };
  /* 用户 2026-11-27：三张表上方那条「当前批次 某天 第几节」整条去掉。
     它只是把顶部筛选区已有的日期 / 年级 / 节次 / 时段复述一遍，没有独立信息；
     真正有用的只剩「有 N 条未确认变更」的定位入口，那一个单独留着，
     而且只在真的改了还没重新确认生成时出现，平时整条不存在。 */
  const batchBarHtml = (type) => {
    const dirtyCount = sheetDirtyKeys(type).size;
    if (!dirtyCount) return '';
    return '<div class="aprd-batch aprd-batch-bare"><div class="aprd-batch-side">'
      + '<button type="button" class="aprd-dirty-badge" data-scroll-dirty>有 ' + dirtyCount + ' 条未确认变更</button>'
      + '</div></div>';
  };
  /* 批量导入/批量导出挂在卡片右上角的页签行上，可导出条数只有各张表自己算得出来，
     所以由各页签的 builder 往 tabCorner 交一份，renderPage 拼页签行时取用。 */
  let tabCorner = '';
  let topToolbar = '';
  let topMeta = '';
  const tabCornerHtml = (importAction, count) => (importAction
    ? '<button type="button" class="aprd-op aprd-always-on" '+importAction+'>↑ 导入</button>' : '') + exportMenuHtml(count);
  const rosterHtml = (type = 'roster') => {
    const result = isEditing(type) ? null : confirmedResult(type);
    /* 「编辑」按钮去掉后（用户 11-25），坐班/上课/教研不再分查看态和编辑态：
       已确认的表展示确认快照，一旦点写任何格子就自动切回编辑中的草稿。 */
    const editable = type !== 'roster' && (!isTopEditTab(type) || isTopEditOpen(type));
    const hideActionsCol = isTopEditTab(type) && !isTopEditOpen(type);
    const isWorksheet=type==='seat'||type==='class'||type==='research';
    const dirtyKeys = sheetDirtyKeys(type);
    const entries = type==='roster' ? visibleRoster().map(teacher=>({teacher}))
      /* 上课表/教研表的名单和坐班表一样全：没登记的人就是几格空白，
         不能因为「这条表还没记录」把整张表收成空（用户 11-22 要求三张表一模一样）。
         只改这份显示名单，确认生成与导出仍走 worksheetEntries 的已登记口径。 */
      : (result?.rows ?? worksheetEntries(type,isEditing(type),true)).filter(({teacher})=>matchesSheetFilter(teacher));
    const listedTeachers=entries.map(({teacher})=>teacher);
    const activeStateKeys = type === 'roster' ? [] : SHEET_STATE_COLUMNS;
    const nativeKeys = GRID_STATE_COLUMNS[type] || SHEET_STATE_COLUMNS;
    /* 只读列的取值：上课表/教研表里不属于本表的格子，回显当天坐班总表的状态，
       这样四张表同一行看到的是同一份数据，也不会多出第二条写入路径。 */
    const seatStates = type === 'class' || type === 'research'
      ? new Map(worksheetEntries('seat', isEditing('seat'), true).map(({ teacher, state }) => [String(teacher.id), state]))
      : null;
    const viewStateOf = (teacher, state) => {
      /* 五列全局互斥（用户 11-23 要求）：一行只留一个状态。
         坐班表自己就是总表，按 上课 > 坐班 > 听课 > 教研 裁决即可。 */
      if (!seatStates) return resolveSingleGridState(state, GRID_STATE_PRIORITY);
      const merged = { ...(seatStates.get(String(teacher.id)) || {}), listeners: state.listeners };
      /* 本表自己的列（连同记 y/n 的 *Status 变体）一律用本表数据：
         坐班表刚勾、还没确认生成时，子表这一格不能先显示成已登记。 */
      for (const key of nativeKeys) {
        merged[key] = state[key];
        if (key === 'listen' || key === 'research') merged[key + 'Status'] = state[key + 'Status'];
      }
      /* 子表里本表勾的排前面，坐班总表回显的排后面：
         上课表刚勾了听课、坐班表还留着教研时，这一行显示的是他手上这次勾选。 */
      return resolveSingleGridState(merged, [
        ...GRID_STATE_PRIORITY.filter(key => nativeKeys.includes(key)),
        ...GRID_STATE_PRIORITY.filter(key => !nativeKeys.includes(key)),
      ]);
    };
    const editableKey = key => editable && nativeKeys.includes(key);
    /* 花名册只维护教师名单：考勤状态不展示，但保留一列可直接填写的备注（用户 11-15 要求）。
       三张考勤表在「请假」后面多一列「请假时间」（用户 11-24 要求）。 */
    const stateHeaders = activeStateKeys.flatMap(key => key === 'leave'
      ? [GRID_STATE_LABELS[key], '请假时间'] : [GRID_STATE_LABELS[key]]);
    /* 花名册比四张考勤表多一列「在职状态」（用户 11-26 要求）：花名册管的是人，
       在职/停用是人事属性，不属于当天考勤，所以只放这一张表、不进考勤格子。
       用户 12-01 要求：花名册默认只读查看，点击「编辑花名册」才开放修改、添加与删除。 */
    const canWrite = type === 'roster' ? rosterEditing : editable;
    const columns = type === 'roster'
      ? (canWrite ? ['序号','归属部门','归属年级','姓名','学科','在职状态','入职时间','手机号','备注','操作'] : ['序号','归属部门','归属年级','姓名','学科','在职状态','入职时间','手机号','备注'])
      /* 用户 12-02：坐班/教研只读时整列「操作」收起，点「编辑」后才出现行内编辑/删除。 */
      : ['序号','归属部门','归属年级','姓名','学科',...stateHeaders,'备注',...(hideActionsCol?[]:['操作'])];
    const actionsOf = teacher => isWorksheet
      ? '<div class="aprd-actions"><button type="button" class="aprd-op" data-edit-work-record="'+esc(teacher.id)+'">编辑</button>'
        +'<button type="button" class="aprd-op danger" data-delete-work-record="'+esc(teacher.id)+'">删除</button></div>'
      : '<div class="aprd-actions"><button type="button" class="aprd-op" data-edit="'+esc(teacher.id)+'"'+(canWrite?'':' disabled')+'>编辑</button>'
      +'<button type="button" class="aprd-op danger" data-disable="'+esc(teacher.id)+'"'+(canWrite?'':' disabled')+'>删除</button></div>';
    const rows = entries.map(({teacher,state,department,remark:savedRemark},index) => {
      if (type === 'roster') {
        const onDuty = isOnDuty(teacher);
        const storedStatus=prefs.teacherMeta?.[String(teacher.id)]?.employmentStatus;
        const status=onDuty ? (storedStatus==='休假'?'休假':'在职') : (storedStatus==='离职'?'离职':'停用');
        const statusCell = canWrite
          ? '<button type="button" class="aprd-duty '+(onDuty?'on':'off')+'" data-toggle-duty="'+esc(teacher.id)+'"'
            +' data-employment="'+status+'" title="'+(onDuty?'点击改为停用':'点击改为在职')+'" aria-label="'+escAttr(teacher.name+' 在职状态：'+status)+'">'
            +status+'</button>'
          : '<span class="aprd-duty '+(onDuty?'on':'off')+' is-readonly" data-employment="'+status+'">'+status+'</span>';
        return '<tr'+(onDuty?'':' class="aprd-row-off"')+'><td class="aprd-serial">'+(index+1)+'</td><td>'+esc(deptOf(teacher))+'</td><td>'+esc(teacher.grade||grade)+'</td>'
          +'<td class="aprd-name">'+esc(teacher.name)+'</td><td>'+esc(teacher.subject||'')+'</td>'
          +'<td>'+statusCell+'</td>'
          +'<td>'+(canWrite
            ?'<input type="date" class="aprd-note-input aprd-hire-input" data-roster-hire-date="'+esc(teacher.id)+'" value="'+escAttr(hireDateOf(teacher))+'" aria-label="'+escAttr(teacher.name+' 入职时间')+'">'
            :'<span class="aprd-remark">'+esc(formatHireDate(hireDateOf(teacher))||'—')+'</span>')+'</td>'
          +'<td>'+(canWrite
            ?'<input type="tel" class="aprd-note-input aprd-phone-input" data-roster-phone="'+esc(teacher.id)+'" value="'+escAttr(phoneOf(teacher))+'" placeholder="输入手机号" maxlength="20" aria-label="'+escAttr(teacher.name+' 手机号')+'">'
            :'<span class="aprd-remark">'+esc(phoneOf(teacher)||'—')+'</span>')+'</td>'
          +'<td>'+(canWrite
            ?'<input type="text" class="aprd-note-input" data-roster-note="'+esc(teacher.id)+'" value="'+escAttr(noteOf(teacher))+'" placeholder="点击输入备注" aria-label="'+escAttr(teacher.name+' 备注')+'">'
            :'<span class="aprd-remark">'+esc(noteOf(teacher)||'—')+'</span>')+'</td>'
          +(canWrite?'<td>'+actionsOf(teacher)+'</td>':'')+'</tr>';
      }
      /* 请假优先级最高：已请假的人其他四类格子显示为未登记，与导出和 KPI 口径一致，
         避免出现「上课✓ + 请假 事假」这种自相矛盾的行。 */
      const view = viewStateOf(teacher, state);
      const shown = view.leave
        ? {...view, class:'u', sit:'u', listen:'u', research:'u', listenStatus:'u', researchStatus:'u'}
        : view;
      /* 状态格做成下拉样式（设计稿）：点一下按 空→√→×→空 循环。
         用户 12-01 要求：未登记格子不再显示「空白」二字，留空即可；功能不变。 */
      const mark = (key,value) => {
        value = value === 'y' || value === 'n' ? value : 'u';
        const label = value === 'y' ? '√' : value === 'n' ? '×' : '';
        const stateText = value === 'y' ? '正常' : value === 'n' ? '异常' : '未登记';
        const aria = 'aria-label="'+esc(teacher.name+' '+({class:'上课',sit:'坐班',listen:'听课',research:'教研'}[key])+'：'+stateText)+'"';
        /* 点格子接着「屏幕上这一格」往下循环，不能按合并前的原始值走：
           五列互斥后别的状态已经被压成空白，按原始值点会变成点一下就出 ×。 */
        const shownAttr = ' data-grid-value="'+value+'"';
        if (!editableKey(key)) return '<span class="aprd-mark '+value+(value==='u'?' ap-placeholder':'')+'" '+aria+'>'+(value==='u'?'—':label)+'</span>';
        return '<button type="button" class="aprd-select '+value+'" data-grid-person="'+esc(teacher.id)+'" data-grid-key="'+key+'"'+shownAttr+' '+aria
          +'><span>'+label+'</span><i class="aprd-caret"></i></button>';
      };
      const listen = shown.listenStatus || (shown.listen === true ? 'y' : shown.listen);
      const research = shown.researchStatus || (shown.research === true ? 'y' : shown.research);
      const leave = editableKey('leave') ? '<span class="aprd-leave-wrap'+(view.leave?' on':'')+'"><select class="aprd-leave-select '+(view.leave?'on':'')+'" data-grid-person="'+esc(teacher.id)+'" data-grid-key="leave" aria-label="'+esc(teacher.name+' 请假')+'">'
        +['',...new Set([...LEAVE_TYPES,view.leave].filter(Boolean))].map(value=>'<option value="'+esc(value)+'" '+(view.leave===value?'selected':'')+'>'+esc(value||'')+'</option>').join('')+'</select><i class="aprd-caret" aria-hidden="true"></i></span>'
        : (view.leave?'<span class="aprd-mark leave">'+esc(view.leave)+'</span>':'<span class="aprd-mark ap-placeholder">—</span>');
      /* 请假时间（用户 11-24）：小时 / 天（上午·下午·全天）/ 月，数字 + 单位两个控件。
         值按「本格子填过的 → 当天请假记录 → 默认全天」取，没登记请假的人这一格只显示「—」。 */
      const leaveTimeCell = (() => {
        const current = normalizeLeaveTime(state.leave_time)
          || leaveTimeFromRecord(leaveRecordOf(teacher))
          || { unit:'day', amount:1, part:'full' };
        /* 用户 12-03：坐班表、上课表、教研表进入编辑模式后，请假时间列直接开放可编辑（不必先选请假类型）。 */
        if (!editableKey('leave')) {
          const text = view.leave ? formatLeaveTime(current) : '';
          return text
            ? '<span class="aprd-mark leave">'+esc(text)+'</span>'
            : '<span class="aprd-mark ap-placeholder">—</span>';
        }
        const byDay = current.unit === 'day';
        return '<span class="aprd-lt">'
          +'<input class="aprd-lt-num" type="number" min="0.5" step="0.5" inputmode="decimal" data-leave-amount="'+esc(teacher.id)+'"'
          +' value="'+escAttr(byDay?'':current.amount)+'"'+(byDay?' hidden':'')+' aria-label="'+escAttr(teacher.name+' 请假时长')+'">'
          +'<select class="aprd-lt-unit" data-leave-unit="'+esc(teacher.id)+'" aria-label="'+escAttr(teacher.name+' 请假时长单位')+'">'
          +LEAVE_TIME_UNITS.map(unit=>'<option value="'+escAttr(unit.value)+'"'+(current.unit===unit.value?' selected':'')+'>'+esc(unit.label)+'</option>').join('')
          +'</select>'
          +'<select class="aprd-lt-part" data-leave-part="'+esc(teacher.id)+'" aria-label="'+escAttr(teacher.name+' 请假时段')+'"'+(byDay?'':' hidden')+'>'
          +LEAVE_TIME_PARTS.map(part=>'<option value="'+escAttr(part.value)+'"'+(current.part===part.value?' selected':'')+'>'+esc(part.label)+'</option>').join('')
          +'</select></span>';
      })();
      /* 备注列直接用行内输入框，默认空白，点进去就能写（用户 11-15 要求）。 */
      const remark = editable
        ? '<input type="text" class="aprd-note-input" data-grid-person="'+esc(teacher.id)+'" data-grid-key="remark" value="'+escAttr(state.remark||'')+'" placeholder="备注" aria-label="'+escAttr(teacher.name+' 备注')+'">'
        : '<span class="aprd-remark">'+esc(savedRemark||state.remark||'—')+'</span>';
      const stateCells = activeStateKeys.map(key => {
        if (key === 'leave') return '<td>'+leave+'</td><td class="aprd-lt-cell">'+leaveTimeCell+'</td>';
        if (key === 'listen') return '<td>'+mark('listen',listen)
          +(type==='class' && shown.listeners?.length ? ' '+esc(shown.listeners.join('、')) : '')+'</td>';
        if (key === 'research') return '<td>'+mark('research',research)+'</td>';
        return '<td>'+mark(key,shown[key])+'</td>';
      }).join('');
      return '<tr><td class="aprd-serial">'+(index+1)+'</td><td>'+esc(department||deptOf(teacher))+'</td><td>'+esc(teacher.grade||grade)+'</td>'
        +'<td class="aprd-name">'+esc(teacher.name)+(dirtyKeys.has(sheetRowKey({teacher}))?'<span class="aprd-dirty">已修改</span>':'')+'</td><td>'+esc(teacher.subject||'')+'</td>'
        +stateCells+'<td>'+remark+'</td>'
        +(hideActionsCol?'':'<td>'+actionsOf(teacher)+'</td>')+'</tr>';
    }).join('');
    const tools = toolbarMainHtml(type);
    /* 导入与导出常亮显示（用户 12-03）：随时可导出给领导或导入数据。 */
    tabCorner = tabCornerHtml('data-roster-import', listedTeachers.length);
    const currentStates = entries.map(({teacher,state})=>viewStateOf(teacher,state));
    /* 设计稿的统计条：数字在上、文字在下，整条一个圆角边框，格子之间用竖线分隔。
       列统一之后统计条也跟着统一：四张表都数同一组状态，只是各自数的是本表列出来的人。 */
    const kpiOf = {
      sit:['正在坐班',state=>state.sit==='y'],
      class:['正在上课',state=>state.class==='y'],
      listen:['听课教师',state=>state.listen===true || state.listen==='y'],
      research:['教研教师',state=>state.research===true || state.research==='y'],
      leave:['请假教师',state=>!!state.leave],
    };
    const summaryItems = [
      ['当前筛选教师',listedTeachers.length],
      ...(activeStateKeys||[]).map(key=>{
        const [label,match]=kpiOf[key];
        return [label,currentStates.filter(match).length];
      }),
    ];
    /* 花名册也要统计条（用户 11-22 要求）：人数跟着当前筛选走，
       学科和部门数的是筛完之后真实出现的去重值（只算在职的人）；
       「已停用」早先是整份名单的口径，v433 起停用的人也列在表里了，
       所以改成本次筛选内被停用的人数，和「在册教师」加起来正好是表里的行数。 */
    const dutyTeachers = listedTeachers.filter(isOnDuty);
    const rosterItems = [
      ['在册教师', dutyTeachers.length],
      ['学科', new Set(dutyTeachers.map(t => String(t.subject || '').trim()).filter(Boolean)).size],
      ['归属部门', new Set(dutyTeachers.map(teacher => deptOf(teacher))).size],
      ['已停用', listedTeachers.length - dutyTeachers.length],
    ];
    const summaryStrip = '<div class="aprd-kpis aprd-grid-summary'+(type==='roster'?' aprd-roster-summary':'')+'">'
      +(type === 'roster' ? rosterItems : summaryItems).map(([label,value])=>
        '<div class="aprd-kpi'+(label==='请假教师'?' leave':'')+'"><b>'+value+'</b><span>'+label+'</span></div>').join('')+'</div>';
    topMeta = (type==='roster'?'':esc(date)+' · ')+esc(subject||'全部学科')+' · '+listedTeachers.length+' 位教师';
    return summaryStrip
      +'<div class="aprd-table-wrap"><table><thead><tr>'+columns.map(column=>'<th>'+column+'</th>').join('')
      +'</tr></thead><tbody>'+(rows||'<tr><td colspan="'+columns.length+'" class="aprd-empty">当前筛选下暂无在岗教师</td></tr>')+'</tbody></table></div>';
  };
  const leaveHtml = () => {
    const leaveEditable = isTopEditOpen('leave');
    const result = leaveOnlyDate && !isEditing('leave') ? confirmedResult('leave') : null;
    const scope = leaveOnlyDate ? (result?.rows ?? leavesForSelection(leaveOnlyDate)) : leaveRecords;
    const matchedTeachers = teachers.filter(matchesSheetFilter);
    const teacherOf = record => {
      const name = String(record.name || record.teacher || '').trim();
      const recordGrade = record.grade || (leaveOnlyDate ? grade : '');
      const matches = rosterTeachers.filter(teacher => String(teacher.name || '').trim()===name
        && (!record.subject || teacher.subject===record.subject)
        && (!recordGrade || teacher.grade===recordGrade));
      return matches.length===1 ? matches[0] : null;
    };
    const shown = scope.map(record=>({record,teacher:teacherOf(record)}))
      .filter(({record,teacher})=>matchesSheetFilter(teacher || record));
    const withLeave = new Set(shown.map(({teacher})=>teacher));
    const entries = [...shown, ...matchedTeachers.filter(teacher=>!withLeave.has(teacher))
      .map(teacher=>({teacher,record:null}))];
    const records = shown.map(({record})=>record);
    const dayChip = '<span class="aprd-filter-count">'+(leaveOnlyDate ? esc(leaveOnlyDate)+' · ' : '全部日期 · ')
      +matchedTeachers.length+' 位教师 · '+records.length+' 条请假'
      +(leaveOnlyDate ? ' <button type="button" class="aprd-op" data-leave-show-all>查看全部</button>' : '')+'</span>';
    const rows = entries.map(({record,teacher},index)=>{
      const name = record?.name || record?.teacher || teacher?.name || '';
      const department = teacher ? deptOf(teacher) : record?.department || '高中部';
      return '<tr><td class="aprd-serial">'+(index+1)+'</td><td>'+esc(department)+'</td><td>'+esc(teacher?.grade||record?.grade||grade)+'</td>'
        +'<td>'+esc(name)+'</td><td>'+esc(record?.subject||teacher?.subject||'')+'</td>'
        +'<td>'+esc(record ? record.type || '未填写' : '未登记')+'</td>'
        +'<td>'+esc(record?.start_date||'—')+'</td><td>'+esc(record?.end_date||'—')+'</td>'
        +'<td>'+esc(record ? formatLeaveDuration(record) : '—')+'</td>'
        +'<td>'+(record && leaveEditable && !result
          ? '<input type="text" class="aprd-note-input" data-leave-note="'+esc(record.id)+'" value="'+escAttr(record.remark||'')+'" aria-label="'+escAttr(name+' 备注')+'">'
          : '<span class="aprd-remark">'+esc(record?.remark||'—')+'</span>')+'</td>'
        +(leaveEditable ? '<td>'+(record
          ? '<button data-edit-leave="'+esc(record.id)+'">编辑</button> <button data-delete-leave="'+esc(record.id)+'">删除</button>'
          : '<button type="button" class="aprd-op" data-register-leave="'+escAttr(teacher.id)
            +'" aria-label="'+escAttr(name+' 登记请假')+'">登记请假</button>')+'</td>' : '')+'</tr>';
    }).join('');
    const emptyMessage = '当前筛选下暂无教师或请假记录';
    tabCorner = tabCornerHtml('', matchedTeachers.length);
    const leaveColumns = ['序号',...ATTENDANCE_COLUMNS.leave];
    /* 请假表也要统计条（用户 11-22 要求）：条数按当前筛选的请假记录数，
       时长把天数和小时各自累加，和汇总表、导出的「请假时长」同一口径。 */
    const leaveTypeCount = name => records.filter(x => String(x.type || '').trim() === name).length;
    const leaveKpis = [
      ['请假教师', new Set(shown.map(({teacher,record})=>teacher
        || JSON.stringify([record.grade || grade,record.name || record.teacher,record.subject]))).size],
      ['请假条数', records.length],
      ['病假', leaveTypeCount('病假')],
      ['事假', leaveTypeCount('事假')],
      ['累计时长', formatLeaveDuration({
        days: records.reduce((sum, x) => sum + (Number(x.days) || 0), 0),
        hours: records.reduce((sum, x) => sum + (Number(x.hours) || 0), 0),
      })],
    ];
    topMeta = dayChip;
    return '<div class="aprd-kpis aprd-grid-summary">'+leaveKpis.map(([label,value])=>'<div class="aprd-kpi"><b>'+esc(value)+'</b><span>'+label+'</span></div>').join('')+'</div>'
      +'<div class="aprd-table-wrap"><table><thead><tr>'+leaveColumns.map(c=>'<th>'+c+'</th>').join('')+(leaveEditable?'<th>操作</th>':'')+'</tr></thead><tbody>'+(rows||'<tr><td class="aprd-empty" colspan="'+(leaveColumns.length+(leaveEditable?1:0))+'">'+emptyMessage+'</td></tr>')+'</tbody></table></div>';
  };
  const calculateSummaryRows = () => calculateDailySummary({teachers,seatRows:details.seat?.rows||[],classRows:details.class?.rows||[],
      researchRows:details.research?.rows||[],leaveRecords:activeLeavesFor(leaveRecords,date,grade),date}).rows;
  const summaryBaseRows = () => isMonthlySummary('summary') ? monthly?.rows || [] : calculateSummaryRows();
  const summaryRows = () => summaryDrafts.get(summaryDraftKey()) ?? confirmedResult('summary')?.rows ?? summaryBaseRows();
  const summaryDuration = row => formatLeaveDuration({days:row.leaveDays,hours:row.leaveHours});
  const summaryHtml = () => {
    const byMonth=isMonthlySummary('summary');
    if(byMonth && (monthly?.key!==monthKey() || monthly.loading || monthly.error)){
      const message=monthly?.key===monthKey() ? monthly.error : '';
      /* 用户 12-02：汇总表的工具栏也归上方操作卡片，面板里只留空态/统计与表格。 */
      topToolbar = '<div class="aprd-toolbar"><div class="aprd-toolbar-main">'
        +toolbarMainHtml('summary','',true,summaryMonth+' 月度快照 · 正在加载')+'</div></div>';
      return '<div class="aprd-empty" role="status">'+(message?esc(message)+' <button type="button" class="aprd-op" data-summary-retry>重新加载</button>':'正在加载月汇总…')+'</div>';
    }
    const summaryEditable = isTopEditOpen('summary');
    const showActions = summaryEditable;
    const visible=summaryRows().map((row,index)=>({row,index})).filter(({row})=>matchesSheetFilter(row));
    const s=attendanceSummaryTotals(visible.map(({row})=>row));
    const kpis=[['应到教师',s.expectedTeachers+'人'],['坐班次数',s.seatPresent],['上课次数',s.classes],['听课人次',s.listens],['请假人数',s.leavePeople+'人']];
    /* 汇总表补部门/年级：新行带 teacherId，历史确认结果里的行只有姓名，所以 id 优先、姓名兜底。 */
    const rowTeacher = r => teachers.find(t=>String(t.id)===String(r.teacherId))
      || teachers.find(t=>String(t.name||'').trim()===String(r.name||'').trim());
    const rows=visible.map(({row:r,index})=>{const t=rowTeacher(r);
      return '<tr><td class="aprd-serial">'+r.serial+'</td><td>'+esc(t?deptOf(t):r.department||'高中部')+'</td><td>'+esc(t?.grade||r.grade||grade)+'</td>'
      +'<td>'+esc(r.name)+'</td><td>'+esc(r.subject)+'</td>'
      +SUMMARY_COUNT_FIELDS.map(([key])=>'<td>'+esc(r[key])+'</td>').join('')
      +'<td>'+esc(summaryDuration(r))+'</td>'
      +(showActions?'<td><button type="button" class="aprd-op" data-summary-edit-row="'+index+'">编辑</button></td>':'')+'</tr>';
    }).join('');
    const range = byMonth ? attendanceSummaryMonthBounds(summaryMonth) : null;
    tabCorner = tabCornerHtml('data-summary-import', summaryRows().length);
    topMeta = (range?range.start+' 至 '+range.end:date)+' · '+visible.length+' 位教师';
    return '<div class="aprd-kpis">'+kpis.map(([label,value])=>'<div class="aprd-kpi"><span>'+label+'</span><b>'+value+'</b></div>').join('')+'</div>'
      +'<div class="aprd-table-wrap"><table><thead><tr>'+ATTENDANCE_COLUMNS.summary.map(c=>'<th>'+c+'</th>').join('')
      +(showActions?'<th>操作</th>':'')+'</tr></thead><tbody>'+(rows||'<tr><td class="aprd-empty" colspan="'+(ATTENDANCE_COLUMNS.summary.length+Number(showActions))+'">暂无统计记录</td></tr>')+'</tbody></table></div>';
  };
  const openSummaryImport = () => {
    const scope=summaryDraftKey();
    const dialog=document.createElement('div');
    dialog.className='aprd-dialog';
    dialog.innerHTML='<form class="aprd-editor"><h3>批量导入汇总表</h3>'
      +'<p>可编辑本表导出的 Excel 或 CSV 后导入，按姓名和学科匹配教师。</p>'
      +'<label>选择文件<input name="file" type="file" accept=".xlsx,.csv,.tsv" required></label>'
      +'<div class="aprd-foot"><button type="button" data-cancel>取消</button><button type="submit" class="primary">导入</button></div></form>';
    (root.querySelector('.attendance-prd')||root).append(dialog);
    const form=dialog.querySelector('form');
    const cancel=form.querySelector('[data-cancel]');
    const submit=form.querySelector('[type="submit"]');
    cancel.onclick=()=>dialog.remove();
    form.onsubmit=async event=>{
      event.preventDefault();
      const file=form.elements.namedItem('file').files[0];
      if(!file)return;
      submit.disabled=true;
      try{
        const sheets=/\.xlsx$/i.test(file.name) ? (await readXlsx(file)).sheets : [{rows:readDelimited(await file.text())}];
        const sheet=sheets.find(({rows})=>rows.some(line=>line.some(cell=>String(cell).trim()==='姓名')));
        if (scope!==summaryDraftKey() || !dialog.isConnected) return;
        const imported=importAttendanceSummary(sheet?.rows||[],summaryRows());
        summaryDrafts.set(scope,imported.rows);
        editingSheet=editKey('summary');
        dialog.remove();
        paint();
        toast('已导入 '+imported.count+' 条统计记录，请核对后确认生成','ok');
      }catch(error){toast(error.message||'导入失败','err');}
      finally{submit.disabled=false;}
    };
  };
  /* 「新增」按页签各点各的：坐班/上课/教研 = 手动录入一条本表记录（用户 11-25 要求：
     不再从花名册下拉选，教师姓名/科目全部手输；登记的是临时人员，只落本节课，不进花名册），
     登记即进入编辑态，改完还是要点「确认生成」才落到已确认结果。 */
  const openAddRecord = () => {
    const type = tab;
    const key = type === 'seat' ? 'sit' : type === 'class' ? 'class' : 'research';
    const subjectOptions = [...new Set([...teacherSubjects(), ...ROSTER_SUBJECTS])].map(value => ({ value }));
    openEditor(ADD_ACTIONS[type][1] + ' · ' + grade, [
      { key: 'name', label: '教师姓名', required: true },
      { key: 'subject', label: '科目', type: 'combo', options: subjectOptions },
      { key: 'remark', label: '备注' },
    ], { name: '', subject: '', remark: '' }, async data => {
      const name = String(data.name || '').trim();
      if (!name) throw new Error('要填写教师姓名');
      const subject = String(data.subject || '').trim();
      /* 临时教师不进花名册：id 留空，行按「姓名+科目」匹配，只写本节课的工作表行 */
      const teacher = { id: null, name, subject };
      const leaveText = rowLeaveOf(teacher);
      if (leaveText) throw new Error(name + ' 本时段已请假（' + leaveText + '），请先在请假表取消请假');
      const remark = String(data.remark || '').trim();
      editingSheet = editKey(type);
      updateWorksheet(teacher, type, key, 'y');
      if (remark) updateWorksheet(teacher, type, 'remark', remark);
      scheduleAutoSave(type);
      await applyGridExclusiveStates(teacher, type, key, 'y');
      paint();
      toast('已登记 ' + name + (subject ? '（' + subject + '）' : '') + ' 的' + ADD_ACTIONS[type][1] + '（不入花名册），确认后才会生成', 'ok');
    });
  };
  const openAddSummary = () => {
    const scope = summaryDraftKey();
    openEditor('新增汇总统计 · ' + grade, [
      { key: 'teacher', label: '教师', type: 'select', required: true,
        options: teachers.map(item => ({ value: String(item.id), label: item.name + '（' + (item.subject || '未填学科') + '）' })) },
      ...SUMMARY_COUNT_FIELDS.map(([key, label]) => ({ key, label, type: 'number', min: 0, step: 1 })),
      { key: 'leaveDuration', label: '请假时长', placeholder: '0.5天 / 2小时' },
    ], { teacher: String(teachers[0]?.id || ''), seatPresent: 0, classes: 0, listens: 0, research: 0, leaveDuration: '' }, async data => {
      const teacher = teachers.find(item => String(item.id) === String(data.teacher));
      if (!teacher) throw new Error('要选一位教师');
      const base = { serial: 0, teacherId: teacher.id, name: teacher.name, subject: teacher.subject || '',
        grade: teacher.grade || grade, department: deptOf(teacher),
        seatPresent: 0, classes: 0, listens: 0, research: 0, leaveDays: 0, leaveHours: 0 };
      const row = updateAttendanceSummaryRow(base, {
        ...Object.fromEntries(SUMMARY_COUNT_FIELDS.map(([key]) => [key, String(data[key] ?? 0)])),
        leaveDuration: String(data.leaveDuration || '').trim() || '0小时',
      });
      const rows = (summaryDrafts.get(scope) ?? summaryRows()).slice();
      summaryDrafts.set(scope, [...rows.filter(item => String(item.name || '').trim() !== String(row.name).trim()), row]
        .map((item, index) => ({ ...item, serial: index + 1 })));
      editingSheet = editKey('summary');
      paint();
      toast('已补一行统计，确认后才会生成', 'ok');
    });
  };
  /* 切页签/切查看周期后该走哪条加载路径：日视图的格子来自当天主表，
     切回按日得整页重载；月/年是累计视图，只要重取对应区间。 */
  const refreshView = async () => {
    if (viewPeriod==='day') await load();
    else if (isRangeView(tab)) await loadRange();
    else if (isMonthlySummary(tab)) await loadMonth();
    else paint();
  };
  /* 月 / 年查看：每人一行累计、只读。
     按年 = 把当年 12 个月各跑一遍月汇总再按人合并，和汇总表的月汇总共用
     summarizeAttendanceMonth，避免出现两套口径。 */
  const rangeKey = () => grade+'|'+viewPeriod+'|'+(viewPeriod==='year' ? viewYear : summaryMonth);
  const rangeMonths = () => viewPeriod==='year'
    ? Array.from({length:12},(_,index)=>viewYear+'-'+String(index+1).padStart(2,'0'))
    : [summaryMonth];
  const rangeLabel = () => viewPeriod==='year' ? viewYear+' 年全年' : summaryMonth+' 整月';
  const loadRange = async () => {
    const state = { key:rangeKey(), loading:true, error:'', rows:[] };
    rangeState = state;
    paint();
    const selectedGrade = grade, roster = teachers, leaves = leaveRecords;
    try {
      const chunks = await Promise.all(rangeMonths().map(month =>
        api.get('/attendance', { grade:selectedGrade, month, include_rows:'1' })));
      if (rangeState !== state || grade !== selectedGrade) return;
      state.rows=mergeExportMonths(rangeMonths().map((month,index)=>
        summarizeAttendanceMonth({month,grade:selectedGrade,teachers:roster,tables:chunks[index],leaveRecords:leaves})));
    } catch (error) {
      if (rangeState === state) state.error = attendanceErrorText(error);
    } finally {
      if (rangeState === state) { state.loading = false; paint(); }
    }
  };
  /* 上课表和教研表只列有对应累计记录的人。 */
  const RANGE_FILTER = {
    roster:()=>true, seat:()=>true, summary:()=>true,
    class:row=>row.classes>0||row.listens>0,
    research:row=>row.research>0,
  };
  const rangeHtml = type => {
    const state = rangeState && rangeState.key===rangeKey() ? rangeState : null;
    const toolbar = '<div class="aprd-toolbar"><div class="aprd-toolbar-main">'+toolbarMainHtml(type,'',true)
      +'<span class="aprd-filter-count">按'+(viewPeriod==='year'?'年':'月')+'查看：'+esc(rangeLabel())+'</span></div></div>';
    /* 汇总表的按年累计也把工具栏放到上方操作卡片；其他表沿用原布局。 */
    let toolbarHtml = toolbar;
    if(type==='summary'){topToolbar=toolbar; toolbarHtml='';}
    if (!state || state.loading) return toolbarHtml+'<div class="aprd-empty" role="status">正在按'+(viewPeriod==='year'?'年':'月')+'汇总…</div>';
    if (state.error) return toolbarHtml+'<div class="aprd-empty" role="status">'+esc(state.error)
      +' <button type="button" class="aprd-op" data-range-retry>重新加载</button></div>';
    const teacherByName = new Map(teachers.map(item=>[String(item.name||'').trim(),item]));
    const visible = state.rows.filter(RANGE_FILTER[type]||(()=>true)).filter(matchesSheetFilter);
    const rows = visible.map((row,index)=>{
      const teacher = teacherByName.get(String(row.name||'').trim());
      return '<tr><td class="aprd-serial">'+(index+1)+'</td>'
        +'<td>'+esc(teacher?deptOf(teacher):row.department||'高中部')+'</td>'
        +'<td>'+esc(teacher?.grade||row.grade||grade)+'</td>'
        +'<td class="aprd-name">'+esc(row.name)+'</td><td>'+esc(row.subject||'')+'</td>'
        +'<td>'+countOf(row.seatPresent)+'</td><td>'+countOf(row.classes)+'</td>'
        +'<td>'+countOf(row.listens)+'</td><td>'+countOf(row.research)+'</td>'
        +'<td><span class="aprd-remark">—</span></td>'
        +'<td>'+esc(formatLeaveDuration({days:row.leaveDays,hours:row.leaveHours}))+'</td>'
        +'<td><span class="aprd-remark">—</span></td>'
        +'<td><div class="aprd-actions"><button type="button" class="aprd-op" disabled>编辑</button></div></td></tr>';
    }).join('');
    const totals = visible.reduce((sum,row)=>({
      seatPresent:sum.seatPresent+Number(row.seatPresent||0),classes:sum.classes+Number(row.classes||0),
      listens:sum.listens+Number(row.listens||0),research:sum.research+Number(row.research||0),
    }),{seatPresent:0,classes:0,listens:0,research:0});
    const kpis = [['累计教师',visible.length+'人'],['坐班次数',totals.seatPresent],['上课次数',totals.classes],
      ['听课人次',totals.listens],['教研次数',totals.research]];
    tabCorner = tabCornerHtml('', visible.length);
    return toolbarHtml+'<div class="aprd-kpis aprd-grid-summary">'+kpis.map(([label,value])=>
      '<div class="aprd-kpi"><b>'+value+'</b><span>'+label+'</span></div>').join('')+'</div>'
      +'<div class="aprd-table-wrap"><table><thead><tr>'+ATTENDANCE_COLUMNS.seat.map(column=>'<th>'+column+'</th>').join('')
      +'</tr></thead><tbody>'+(rows||'<tr><td colspan="'+ATTENDANCE_COLUMNS.seat.length+'" class="aprd-empty">'
      +'当前筛选下'+esc(rangeLabel())+'没有累计记录</td></tr>')+'</tbody></table></div>';
  };
  /* 月/年回看时屏幕上是一张累计表，「当前批次 某天 第几节」和按日的批量导入/导出
     都跟它对不上（导的是当天那份），所以这里换成累计区间，并把那两个入口收掉。 */
  const rangeBatchHtml = () => {
    const months = rangeMonths();
    return '<div class="aprd-batch"><div class="aprd-batch-main"><span class="aprd-batch-label">累计区间</span>'
      + '<b>' + esc(rangeLabel()) + '</b><span>' + esc(grade) + '</span>'
      + '<span class="aprd-batch-period">' + esc(months[0] + ' 至 ' + months[months.length - 1]) + '</span></div>'
      + '<div class="aprd-batch-side"><span class="aprd-batch-note">按'
      + (viewPeriod === 'year' ? '年' : '月') + '累计，只读回看；逐格登记与批量导入请切回「按日」</span></div></div>';
  };
  const renderPage = () => {
    const rangeView = isRangeView(tab);
    const batch = rangeView ? rangeBatchHtml() : (TYPE[tab] ? batchBarHtml(tab) : '');
    const periodItems = DEFAULT_PERIODS;
    /* 月汇总还在加载时 builder 会提前返回，不会交右上角的操作，所以每次重新渲染先清空。 */
    tabCorner = '';
    topToolbar = '';
    topMeta = '';
    const content = isRangeView(tab) ? rangeHtml(tab)
      : ['roster','seat','class','research'].includes(tab)?rosterHtml(tab):tab==='leave'?leaveHtml():summaryHtml();
    const periodRange = resolvePeriodRange(period);
    const byMonth = viewPeriod==='month', byYear = viewPeriod==='year';
    const isRoster=tab==='roster';
    const canSeeAllGrades=isRoster&&viewPeriod==='day';
    const locked=rangeView || (isMonthlySummary(tab) && (monthly?.key!==monthKey() || monthly.loading || monthly.error));
    const title=TABS.find(([id])=>id===tab)[1];
    const departments=[...new Set([...orgDepartments.map(item=>item.name),...rosterTeachers.map(deptOf),...Object.values(prefs.departments||{}).flat()].filter(Boolean))];
    const options=(values,selected)=>values.map(([value,label])=>'<option value="'+esc(value)+'"'
      +(value===selected?' selected':'')+'>'+esc(label)+'</option>').join('');
    /* 用户 12-03：花名册/坐班/上课/教研/请假/汇总六张表统一采用新操作卡片：
       1. 默认只读查看，点「编辑」才解锁新增/语音/确认生成/表格修改；
       2. 「导入」「导出」常亮显示；3. 去掉「表的类型」；4. 「按日/按月/按年」放在表格右上角。 */
    const isTabEditing = isRoster ? rosterEditing : isTopEditOpen(tab);
    const canWrite = isTabEditing && !locked && (isRoster || !!grade);
    const [addAction, addLabel] = ADD_ACTIONS[tab] || ['data-add-record','新增'];
    const modeBadge = rangeView
      ? '<span class="aprd-mode-badge is-range">📊 累计只读</span>'
      : isTabEditing
        ? '<span class="aprd-mode-badge is-edit">✎ 编辑中</span>'
        : '<span class="aprd-mode-badge">🔒 只读查看</span>';
    const mainEditBtns = isRoster
      ? '<button type="button" class="primary aprd-edit-main" data-roster-edit-toggle>'+(rosterEditing?'✓ 完成编辑':'✎ 编辑')+'</button>'
      : isTabEditing
        ? '<button type="button" class="aprd-op" data-'+tab+'-cancel>取消</button><button type="button" class="primary aprd-edit-main" data-'+tab+'-confirm>✓ 完成编辑</button>'
        : '<button type="button" class="primary aprd-edit-main" data-'+tab+'-edit-toggle'+(locked?' disabled':'')+'>✎ 编辑</button>';
    const isSummary = tab==='summary';
    const hasPanelPeriodPicker = ['seat','research','leave','summary'].includes(tab);
    const viewPeriodLabel = byMonth?'月份':byYear?'年份':'日期';
    const viewPeriodValue = byMonth?summaryMonth:byYear?viewYear:date;
    const viewPeriodType = byMonth?'month':byYear?'number':'date';
    const periodFieldHtml = '<label>'+viewPeriodLabel+' <input type="'+viewPeriodType
      +'" id="'+viewPeriodFieldIds[viewPeriod]+'" value="'+viewPeriodValue+'"'
      +(byYear?' min="2000" max="2199" step="1"':'')+'></label>';
    const lessonRangeHtml = byMonth||byYear ? '' : '<label>节次 <select id="aprd-period"><option value="0" '+(period===0?'selected':'')+'>全天</option>'+periodItems.map(p=>'<option value="'+p.no+'" '+(p.no===period?'selected':'')+'>'+esc(p.label)+'</option>').join('')+'</select></label>'
      +'<label>时段 <span class="aprd-time-range">'
      +'<input class="aprd-hhmm" type="text" id="aprd-start" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="08:00" title="24 小时制，如 08:00" value="'+periodRange[0]+'">'
      +'<span class="aprd-time-sep">—</span>'
      +'<input class="aprd-hhmm" type="text" id="aprd-end" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="18:35" title="24 小时制，如 18:35" value="'+periodRange[1]+'">'
      +'</span></label>';
    const timeRowInner = isRoster || isSummary ? '' : (hasPanelPeriodPicker ? '' : periodFieldHtml) + lessonRangeHtml;
    const timeRowHtml = timeRowInner ? '<div class="aprd-time-row">'+timeRowInner+'</div>' : '';
    const workHint = canWrite
      ? '<span class="aprd-work-hint is-edit">编辑模式已开启，完成后可点击「完成编辑」'+(isRoster?'':'或「确认生成」')+'</span>'
      : rangeView
        ? '<span class="aprd-work-hint">按'+(viewPeriod==='year'?'年':'月')+'为累计只读回看，切回「按日」并点击「编辑」可登记</span>'
        : '<span class="aprd-work-hint">当前为只读模式，点击右上角「编辑」后可'+(isRoster?'添加、修改或删除教师':'登记、修改与确认生成')+'</span>';
    const periodLabel = period === 0 ? '全天' : (periodItems.find(p=>p.no===period)?.label || ('第'+period+'节'));
    const panelTitle = isRoster ? '教师花名册明细'
      : byMonth ? (summaryMonth + ' 累计汇总')
      : byYear ? (viewYear + '年 累计汇总')
      : (date + ' ' + periodLabel + '明细');
    const periodSegHtml = isRoster ? '' : '<div class="aprd-period-seg" role="group" aria-label="切换查看周期">'
      +[['day','按日'],['month','按月'],['year','按年']].map(([v,l])=>'<button type="button" data-view-period="'+v
        +'" class="'+(viewPeriod===v?'on':'')+'" aria-pressed="'+(viewPeriod===v)+'">'+l+'</button>').join('')
      +'</div>';
    const summaryPeriodFieldHtml = hasPanelPeriodPicker && byYear
      ? '<label>年份 <select id="'+viewPeriodFieldIds.year+'">'
        +options(Array.from({length:200},(_,index)=>{
          const year=String(2000+index);
          return [year,year];
        }),viewYear)+'</select></label>'
      : periodFieldHtml;
    const panelPeriodHtml = hasPanelPeriodPicker
      ? '<div class="aprd-summary-period">'+periodSegHtml+summaryPeriodFieldHtml+'</div>'
      : periodSegHtml;
    root.innerHTML='<div class="attendance-prd aprd-unified">'
      +'<header class="aprd-head"><div class="aprd-head-title"><h2>'+(isRoster?'教师花名册':'考勤管理')+'</h2><p>'+(isRoster?'默认只读查看，点击「编辑」即可添加、修改或删除教师':'各类考勤表共用一份教师花名册')+'</p></div>'
      +'<span class="aprd-live"><i></i>'+(isTabEditing?'编辑模式':'只读查看')+'</span></header>'
      +'<div class="aprd-body"><section class="aprd-controls" aria-label="考勤操作与范围">'
      +'<div class="aprd-ctrl-head">'
      +'<span class="aprd-ctrl-title">'+title+'</span>'+modeBadge
      +(isRoster||rangeView?'':sheetStatusHtml(tab,locked))
      +(topMeta?'<span class="aprd-ctrl-meta">'+topMeta+'</span>':'')
      +'<div class="aprd-top-actions">'+(tabCorner&&!rangeView?tabCorner:exportMenuHtml())+mainEditBtns+'</div></div>'
      +'<div class="aprd-ctrl-filters">'
      +'<div class="aprd-filter-row">'
      +'<form class="aprd-search-form" id="aprd-search-form"><span class="aprd-search-box">'
      +'<svg class="aprd-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'
      +'<input type="search" id="aprd-search" aria-label="搜索姓名、学科或部门" placeholder="搜索姓名 / 学科 / 部门" value="'+esc(search)+'">'
      +'</span></form>'
      +'<label>部门 <select id="aprd-department">'+options([['','全部部门'],...departments.map(d=>[d,d])],department)+'</select></label>'
      +'<label>年级 <select id="aprd-grade">'+options([...(canSeeAllGrades?[['','全部年级']]:[]),...grades.map(g=>[g,g])],canSeeAllGrades&&allGrades?'':grade)+'</select></label>'
      +subjectFilterHtml()
      +'<button type="button" class="aprd-reset-link" data-reset-filters>↺ 重置筛选</button>'
      +'</div>'+timeRowHtml+'</div>'
      +'<div class="aprd-ctrl-work'+(canWrite?' is-editing':' is-readonly')+'">'
      +'<div class="aprd-work-left">'
      +'<button type="button" class="aprd-op aprd-add-btn" '+addAction+(!canWrite?' disabled':'')+'>＋ '+esc(addLabel)+'</button>'
      +(isRoster?'':voiceButtonHtml(!canWrite||!grade))
      +(tab==='summary'?'<button type="button" class="aprd-op" data-summary-recalculate'+(!canWrite?' disabled':'')+'>按考勤重新统计</button>':'')
      +workHint+'</div>'
      +(isRoster?'':'<div class="aprd-work-right">'+generateButtonHtml(!canWrite||!grade)+'</div>')
      +'</div></section>'
      +'<section class="aprd-panel'+(isRoster?' aprd-roster-panel':' aprd-top-edit-panel')+(isTabEditing?' is-editing':' is-readonly')+'" aria-labelledby="aprd-table-title">'
      +'<div class="aprd-panel-head"><h3 id="aprd-table-title">'+esc(panelTitle)+'</h3>'+panelPeriodHtml+'</div>'
      +'<nav class="aprd-tabs aprd-tabs-hidden" hidden aria-hidden="true">'+TABS.map(([id,label])=>'<button data-tab="'+id+'" class="'+(tab===id?'on':'')+'">'+label+'</button>').join('')+'</nav>'
      +batch+content+'</section>'
      +'<footer class="aprd-maintenance"><a href="#/attendance/organization">基础库</a></footer></div></div>'+exportDialogHtml();
    root.querySelector('[data-scroll-dirty]')?.addEventListener('click',()=>{
      const row=root.querySelector('.aprd-dirty')?.closest('tr');
      if(!row)return;
      row.scrollIntoView({behavior:'smooth',block:'center'});
      row.classList.add('aprd-row-flash');
      setTimeout(()=>row.classList.remove('aprd-row-flash'),1400);
    });
    const switchTable = async target => {
      if(busy || generating || target===tab || !await flushBeforeSwitch())return;
      if(topEditTab && target!==topEditTab){topEditTab='';seatEditSnapshot=null;}
      tab=target;
      if(viewPeriod==='day')paint();
      else await refreshView();
    };
    root.querySelectorAll('[data-tab]').forEach(button=>button.onclick=()=>switchTable(button.dataset.tab));
    const tableTypeSelect=root.querySelector('#aprd-table-type');
    if(tableTypeSelect)tableTypeSelect.onchange=async e=>{
      const target=e.target.value;
      e.target.value=tab;
      await switchTable(target);
    };
    const departmentSelect=root.querySelector('#aprd-department');
    if(departmentSelect)departmentSelect.onchange=e=>{department=e.target.value;subject='';paint();};
    const gradeSelect=root.querySelector('#aprd-grade');
    if(gradeSelect)gradeSelect.onchange=async e=>{
      const target=e.target.value;
      e.target.value=canSeeAllGrades&&allGrades?'':grade;
      if(busy||generating||!await flushBeforeSwitch())return;
      allGrades=!target;subject='';leaveOnlyDate=date;
      if(target&&target!==grade){grade=target;await load();}
      else paint();
    };
    const resetFiltersBtn=root.querySelector('[data-reset-filters]');
    if(resetFiltersBtn)resetFiltersBtn.onclick=async()=>{
      if(busy||generating||!await flushBeforeSwitch())return;
      const today=TODAY();
      delete periodTimeEdits[[date,currentScheduleType(),grade,period].join('|')];
      search='';subject='';viewPeriod='day';period=0;summaryMonth=today.slice(0,7);viewYear=today.slice(0,4);leaveOnlyDate=today;
      if(date!==today){date=today;await load();}
      else paint();
    };
    root.querySelector('[data-roster-edit-toggle]')?.addEventListener('click',()=>{
      rosterEditing=!rosterEditing;
      paint();
      toast(rosterEditing?'已进入编辑模式，可添加、修改或删除教师':'已退出编辑模式，恢复只读查看','ok');
    });
    if(isTopEditTab(tab)){
      const tabName=TABS.find(([id])=>id===tab)?.[1]||'';
      root.querySelector('[data-'+tab+'-edit-toggle]')?.addEventListener('click',async()=>{
        if(generating || isRangeView(tab))return;
        if(!isTopEditOpen(tab)){
          if(TYPE[tab])seatEditSnapshot=JSON.parse(JSON.stringify(getDraftRows(tab)));
          if((tab==='leave'||tab==='summary') && confirmedResult(tab))editingSheet=editKey(tab);
          topEditTab=tab;
          paint();
          toast('已进入'+tabName+'编辑模式','ok');
        }
      });
      root.querySelector('[data-'+tab+'-confirm]')?.addEventListener('click',async()=>{
        if(generating||!isTopEditOpen(tab))return;
        if(!await flushBeforeSwitch())return;
        seatEditSnapshot=null;topEditTab='';paint();toast(tabName+'修改已确认','ok');
      });
      root.querySelector('[data-'+tab+'-cancel]')?.addEventListener('click',async()=>{
        if(generating||!isTopEditOpen(tab))return;
        clearTimeout(autoSaveTimer);pendingAutoSave=null;
        seatEditSnapshot=null;topEditTab='';
        await load();
        toast('已取消'+tabName+'修改','ok');
      });
    }
    root.querySelector('[data-leave-show-all]')?.addEventListener('click',()=>{leaveOnlyDate='';paint();});
    const dateInput=root.querySelector('#aprd-date');
    if(dateInput)dateInput.onchange=async e=>{
      if(busy||generating||!e.target.value||!await flushBeforeSwitch()){e.target.value=date;return;}
      date=e.target.value;summaryMonth=date.slice(0,7);leaveOnlyDate=date;await load();
    };
    const periodInput=root.querySelector('#aprd-period');
    if(periodInput)periodInput.onchange=async e=>{if(busy||generating||!await flushBeforeSwitch()){e.target.value=String(period);return;}period=Number(e.target.value);paint();};
    const switchViewPeriod = async next => {
      if(busy||generating)return;
      const target=['day','month','year'].includes(next)?next:'day';
      if(target===viewPeriod)return;
      if(target==='day'&&!await flushBeforeSwitch())return;
      viewPeriod=target;
      if(viewPeriod!=='day'){editingSheet='';topEditTab='';seatEditSnapshot=null;}
      await refreshView();
    };
    root.querySelectorAll('[data-view-period]').forEach(btn=>btn.onclick=async()=>{
      if(busy||generating)return;
      const target=btn.dataset.viewPeriod;
      if(target!==viewPeriod)await switchViewPeriod(target);
      if(!['seat','research','leave','summary'].includes(tab) || viewPeriod!==target)return;
      const field=root.querySelector('#'+viewPeriodFieldIds[target]);
      field?.focus();
      try { field?.showPicker?.(); }
      catch { /* The focused field still works if the browser blocks the native picker. */ }
    });
    const viewPeriodInput=root.querySelector('#aprd-view-period');
    if(viewPeriodInput)viewPeriodInput.onchange=async e=>{
      const next=e.target.value;
      e.target.value=viewPeriod;
      await switchViewPeriod(next);
    };
    const viewYearInput=root.querySelector('#aprd-view-year');
    if(viewYearInput)viewYearInput.onchange=async e=>{
      if(busy||generating||!/^[0-9]{4}$/.test(e.target.value)){e.target.value=viewYear;return;}
      viewYear=e.target.value;
      await loadRange();
    };
    const monthInput=root.querySelector('#aprd-summary-month');
    if(monthInput)monthInput.onchange=async e=>{
      if(busy||generating||!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(e.target.value)){e.target.value=summaryMonth;return;}
      summaryMonth=e.target.value;
      await refreshView();
    };
    root.querySelector('[data-summary-retry]')?.addEventListener('click',loadMonth);
    root.querySelector('[data-range-retry]')?.addEventListener('click',loadRange);
    const rememberPeriodTime = () => {
      /* 文本框要认手打的 8:00，也认手机数字键盘打不出冒号的 0800；认不了就退回原值，
         别让半截时间进筛选（用户 11-22 要求时段一律 24 小时）。 */
      const to24 = (raw) => {
        const digits = raw.replace(/\D/g, '');
        const spaced = /[:：]/.test(raw) ? raw
          : digits.length === 3 ? digits[0] + ':' + digits.slice(1)
            : digits.length === 4 ? digits.slice(0, 2) + ':' + digits.slice(2) : raw;
        return cleanPeriodTime(spaced);
      };
      const hhmm = (id, fallback) => {
        const box = root.querySelector(id);
        if (!box) return '';
        const raw = String(box.value || '').trim();
        const value = to24(raw);
        if (value) box.value = value;
        else if (raw) { toast('时段按 24 小时写，例如 08:00', 'warn'); box.value = fallback; }
        return value || fallback;
      };
      const start=hhmm('#aprd-start',periodRange[0]);
      const end=hhmm('#aprd-end',periodRange[1]);
      if(start&&end&&start>=end){toast('结束时间必须晚于开始时间','warn');paint();return;}
      periodTimeEdits[[date,currentScheduleType(),grade,period].join('|')]={start,end};
    };
    root.querySelector('#aprd-start')?.addEventListener('change',rememberPeriodTime);
    root.querySelector('#aprd-end')?.addEventListener('change',rememberPeriodTime);
    const confirmButton=root.querySelector('[data-generate]');
    if(confirmButton)confirmButton.onclick=async()=>{
      if(generating)return;
      const type=tab;
      const label=confirmButton.textContent;
      generating=true;confirmButton.disabled=true;confirmButton.textContent='生成中…';
      try{await generateTable(type);}
      catch(e){toast(attendanceErrorText(e),'err');}
      finally{generating=false;if(confirmButton.isConnected){confirmButton.disabled=false;confirmButton.textContent=label;}}
    };
    root.querySelector('[data-add-record]')?.addEventListener('click',()=>{if(!busy&&!generating)openAddRecord();});
    root.querySelector('[data-add-summary]')?.addEventListener('click',()=>{if(!busy&&!generating)openAddSummary();});
    root.querySelector('[data-summary-import]')?.addEventListener('click',()=>{if(!generating)openSummaryImport();});
    root.querySelector('[data-summary-recalculate]')?.addEventListener('click',async()=>{
      const scope=summaryDraftKey();
      if(generating || !await confirmDialog('按所选'+(isMonthlySummary('summary')?'月份':'日期')+'的考勤重新统计并替换当前汇总草稿？'))return;
      if(tab!=='summary' || scope!==summaryDraftKey())return;
      summaryDrafts.set(scope,summaryBaseRows());
      paint();
    });
    root.querySelectorAll('[data-summary-edit-row]').forEach(button=>button.onclick=()=>{
      if(generating)return;
      const index=Number(button.dataset.summaryEditRow), row=summaryRows()[index], scope=summaryDraftKey();
      const fields=[...SUMMARY_COUNT_FIELDS.map(([key,label])=>({key,label,type:'number',min:0,step:1,required:true})),
        {key:'leaveDuration',label:'请假时长'}];
      openEditor('编辑汇总统计 · '+row.name,fields,{...row,leaveDuration:summaryDuration(row)},async values=>{
        if(scope!==summaryDraftKey() || tab!=='summary')return;
        const rows=summaryRows().slice();
        rows[index]=updateAttendanceSummaryRow(row,values);
        summaryDrafts.set(scope,rows);
        editConfirmedSheet();
        paint();
      });
    });
    const voiceBtn=root.querySelector('[data-workspace-voice]');
    if(voiceBtn)voiceBtn.onclick=()=>{
      if(!grade)return;
      if(tab==='roster' && allGrades && grades.length>1){
        toast('请先选择语音登记所属的年级','warn');
        root.querySelector('#aprd-grade')?.focus();
        return;
      }
      const type=TYPE[tab]?tab:'seat';
      const selectedTab=tab;
      const selectedPeriod=period,selectedDate=date,selectedGrade=grade;
      const cols=[{key:'class',label:'上课',type:'check'},{key:'sit',label:'坐班',type:'check'},{key:'listen',label:'听课',type:'check'},{key:'research',label:'教研',type:'check'}];
      voiceSheet({rows:teachers.map(t=>({teacher:t.name,subject:t.subject})),cols,dayParts:leaveDayParts(),onApply:items=>{
        if(tab!==selectedTab||period!==selectedPeriod||date!==selectedDate||grade!==selectedGrade){toast('日期、年级或节次已切换，请重新语音登记','warn');return;}
        let count=0;
        for(const item of items){
          const matches=teachers.filter(t=>t.name===item.name&&(!item.subject||t.subject===item.subject));
          if(matches.length!==1)continue;
          const teacher=matches[0],key=item.leave?'leave':item.absent?({seat:'sit',class:'class',research:'research'}[type]):item.statusKey;
          if(!['leave','class','sit','listen','research'].includes(key))continue;
          updateTeacherGrid(getDraftRows(type),teacher,type,period,key,item.leave?(item.leaveType||'事假'):item.absent?'n':'y',{leaveRecords,date});count++;
        }
        if(!count){toast('没有可登记的语音记录','warn');return;}
        tab=type;editingSheet=editKey(type);paint();toast('已应用 '+count+' 条语音记录'+(count<items.length?'，未匹配或同名记录请核对':''),'ok',5000);
        scheduleAutoSave(type);
      }});
    };
    const searchInput = root.querySelector('#aprd-search');
    root.querySelector('#aprd-search-form')?.addEventListener('submit',event=>{
      event.preventDefault();
      if(!isComposingSearch){search=searchInput.value;paint();}
    });
    const restoreSearchFocus = target => {
      const position = target.selectionStart ?? target.value.length;
      paint();
      const next = root.querySelector('#aprd-search');
      next?.focus();
      next?.setSelectionRange(position,position);
    };
    searchInput?.addEventListener('compositionstart',()=>{isComposingSearch=true;});
    searchInput?.addEventListener('compositionend',event=>{
      isComposingSearch=false;
      search=event.target.value;
      restoreSearchFocus(event.target);
    });
    searchInput?.addEventListener('input',event=>{
      if(isComposingSearch || event.isComposing) return;
      search=event.target.value;
      restoreSearchFocus(event.target);
    });
    root.querySelector('#aprd-subject')?.addEventListener('change',e=>{subject=e.target.value;paint();});
    root.querySelectorAll('[data-grid-person]').forEach(control => {
      const teacher = teachers.find(item => String(item.id) === control.dataset.gridPerson);
      if (!teacher || !TYPE[tab]) return;
      const key = control.dataset.gridKey;
      const update = value => { beginSheetEdit(tab); updateWorksheet(teacher,tab,key,value); };
      if (['class','sit','listen','research'].includes(key)) control.onclick = async () => {
        if(generating)return;
        const draft=getDraftRows(tab);
        const state = tab==='seat' ? deriveTableGridState(teacher,tab,draft,{leaveRecords,date,period})
          : worksheetState(teacher,tab,draft);
        const value = nextTriState(control.dataset.gridValue || state[key]);
        const leaveText = rowLeaveOf(teacher);
        /* 请假记录跨整天，不能替他悄悄取消：这一节已经请假的人要勾别的状态，
           先让他去请假表把请假改掉，不然勾和请假会同时算进导出。 */
        if (value !== 'u' && leaveText) {
          toast(teacher.name+' 本时段已请假（'+leaveText+'），要改成'+GRID_STATE_LABELS[key]+'请先在请假表取消请假','warn',5000);
          return;
        }
        update(value);
        await applyGridExclusiveStates(teacher, tab, key, value);
        paint(); scheduleAutoSave(tab);
      };
      /* 备注列直接用行内输入框，写完（回车或失焦）即保存到本表的 __teacherGrid。 */
      else if (key === 'remark') control.addEventListener('change', () => {
        if(generating)return;
        update(String(control.value??'').trim()); scheduleAutoSave(tab);
      });
      else if (key === 'leave') control.addEventListener('change', async () => {
        if(generating)return;
        const value=String(control.value??'');
        update(value);
        /* 请假和勾是同一件事的两种说法：登记了请假，这一节就不能再算上课/坐班/听课/教研。 */
        if (value) await clearGridStatesForLeave(teacher, tab);
        scheduleAutoSave(tab);paint();
      });
      else control.addEventListener('change',() => {update(control.value);scheduleAutoSave(tab);});
    });
    /* 请假时间（用户 11-24）：数字 + 单位，单位选「天」时数字换成上午/下午/全天。
       改哪个控件都就地折算成天数存回本格子，确认生成时再落进请假记录。
       三个控件按教师 id 关联，不靠父容器取值 —— 单元格重绘时少一层依赖。 */
    root.querySelectorAll('[data-leave-unit]').forEach(unit => {
      const id = unit.dataset.leaveUnit;
      const num = root.querySelectorAll('[data-leave-amount="'+id+'"]')[0];
      const part = root.querySelectorAll('[data-leave-part="'+id+'"]')[0];
      const teacher = teachers.find(item => String(item.id) === String(id));
      if (!teacher || !num || !part || !TYPE[tab] || generating) return;
      const syncMode = () => {
        const byDay = unit.value === 'day';
        num.hidden = byDay; num.disabled = byDay;
        part.hidden = !byDay; part.disabled = !byDay;
        /* 从「天」切到「小时/月」时数字框是空的（天不填数字），补个 1 上去，
           否则 Number('') 变 0 直接被拦成「要大于 0」，用户还得再点一次。 */
        if (!byDay && !String(num.value ?? '').trim()) num.value = '1';
      };
      const commit = () => {
        const input = unit.value === 'day'
          ? { unit:'day', part:part.value }
          : { unit:unit.value, amount:Number(num.value) };
        const normalized = normalizeLeaveTime(input);
        if (!normalized) {
          toast(unit.value === 'month' ? '请假月数要大于 0' : '请假小时数要大于 0','warn');
          paint();
          return;
        }
        beginSheetEdit(tab);
        updateWorksheet(teacher, tab, 'leave_time', normalized);
        scheduleAutoSave(tab);
        paint();
      };
      unit.addEventListener('change',() => { syncMode(); commit(); });
      num.addEventListener('change', commit);
      part.addEventListener('change', commit);
    });
    root.querySelectorAll('[data-edit-work-record]').forEach(button=>button.onclick=()=>{
      const type=tab, teacher=teachers.find(item=>String(item.id)===button.dataset.editWorkRecord);
      if(!teacher||generating)return;
      const state=worksheetState(teacher,type,getDraftRows(type));
      const keys=['sit','class','listen','research'];
      const options=[{value:'u',label:'未登记'},{value:'y',label:'√'},{value:'n',label:'×'}];
      const fields=keys.map(key=>({key,label:key==='listen'?'听课人':GRID_STATE_LABELS[key],type:'select',options}));
      openEditor('编辑考勤记录 · '+teacher.name,[...fields,{key:'remark',label:'备注'}],state,async data=>{
        const leaveText = rowLeaveOf(teacher);
        /* 只挡「这次把勾改出来」：存量里本来就带着勾、又只想改备注的人，不能不让他保存。 */
        if (leaveText && keys.some(key=>data[key]!==state[key]&&(data[key]==='y'||data[key]==='n'))) {
          throw new Error(teacher.name+' 本时段已请假（'+leaveText+'），请先在请假表取消请假');
        }
        for(const key of [...keys,'remark'])if(data[key]!==state[key])updateWorksheet(teacher,type,key,data[key]);
        await persistDraft(type,{reload:false});
        /* 弹窗里一次能改两列（上课表有上课+听课人），落盘后按本表真实状态
           找出留下来的那一项，再去别的表清掉同一时段的旧勾。 */
        const after = deriveTableGridState(teacher, type, getDraftRows(type), { leaveRecords, date, period });
        const winner = GRID_STATE_PRIORITY.find(key=>after[key]==='y'||after[key]==='n');
        if (winner) await applyGridExclusiveStates(teacher, type, winner, after[winner]);
        editConfirmedSheet();
        paint();
      });
    });
    root.querySelectorAll('[data-delete-work-record]').forEach(button=>button.onclick=async()=>{
      const type=tab, teacher=teachers.find(item=>String(item.id)===button.dataset.deleteWorkRecord);
      if(!teacher||generating)return;
      /* 名单统一后每行都挂着删除按钮：这个人在本表这一节什么都没登记时别写空白行，
         否则点一次「删除」反而凭空多一条草稿记录。 */
      const own=worksheetState(teacher,type,getDraftRows(type));
      if(!(GRID_STATE_COLUMNS[type]||[]).some(key=>key!=='leave'&&own[key]&&own[key]!=='u')){
        toast('这个人在本表还没有登记，不用删','warn');return;
      }
      if(!await confirmDialog('删除这条考勤记录？'))return;
      if(type!==tab)return;
      for(const key of GRID_STATE_COLUMNS[type])if(key!=='leave')updateWorksheet(teacher,type,key,'u');
      editConfirmedSheet();
      scheduleAutoSave(type);paint();
    });
    root.querySelectorAll('[data-person]').forEach(b=>b.onclick=async()=>{
      const teacher=teachers.find(x=>String(x.id)===b.dataset.person);
      if(!teacher)return;
      try{
        if(b.dataset.key==='class')await handleClassStatus(teacher);
        else if(b.dataset.key==='research')await handleResearchStatus(teacher);
        else await toggle(teacher,b.dataset.key==='sit'?'status':'listen');
      }catch(error){toast(error.message||'状态保存失败','err');}
    });
    root.querySelectorAll('[data-leave]').forEach(b=>b.onclick=()=>{
      const teacher=teachers.find(x=>String(x.id)===b.dataset.leave);
      if(!teacher)return;
      const existing=activeLeavesFor(leaveRecords,date,grade).find(x=>String(x.name||x.teacher||'').trim()===teacher.name);
      editLeaveRecord(existing,teacher);
    });
    root.querySelector('[data-add]')?.addEventListener('click',event=>openCreateDialog(event.currentTarget));
    const rosterImportButton=root.querySelector('[data-roster-import]');
    if(rosterImportButton){
      rosterImportButton.type='button';
      rosterImportButton.addEventListener('click',(event)=>{event.preventDefault();openRosterImport();});
    }
    root.querySelector('[data-roster-export-toggle]')?.addEventListener('click',async()=>{
      if(!await flushBeforeSwitch())return;
      exportSession={selection:exportDefaults(),cache:new Map(),watermarkOn,watermarkText,revision:0};
      paint();
    });
    wireExportDialog();
    /* 在整份名单里找人：花名册现在也列停用的人，只在在职名单里找会「点了没反应」。 */
    root.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{
      const t=(tab==='roster'?rosterScope():allTeachers).find(x=>String(x.id)===b.dataset.edit);if(!t)return;
      /* 候选统一用下拉：与新增教师一致，避免浏览器自带候选浮层各弹各的。 */
      const subjectOptions=[...new Set([...teacherSubjects(),String(t.subject||'').trim()].filter(Boolean))];
      const gradeOptions=[...new Set([...grades,String(t.grade||grade).trim()].filter(Boolean))];
      openEditor('编辑教师',[{key:'name',label:'姓名',required:true},{key:'subject',label:'学科',type:'select',required:true,options:subjectOptions.map(value=>({value,label:value}))},{key:'grade',label:'归属年级',type:'select',required:true,options:gradeOptions.map(value=>({value,label:value}))},{key:'department',label:'归属部门'},{key:'duty',label:'在职状态',type:'select',required:true,options:[{value:'1',label:'在职'},{value:'rest',label:'休假'},{value:'left',label:'离职'},{value:'0',label:'停用'}]},{key:'hireDate',label:'入职时间',type:'date'},{key:'phone',label:'手机号'},{key:'remark',label:'备注'}],{name:t.name,subject:t.subject,grade:t.grade||grade,department:deptOf(t),duty:isOnDuty(t)?(prefs.teacherMeta?.[String(t.id)]?.employmentStatus==='休假'?'rest':'1'):(prefs.teacherMeta?.[String(t.id)]?.employmentStatus==='离职'?'left':'0'),hireDate:hireDateOf(t),phone:phoneOf(t),remark:noteOf(t)},async d=>{
        const target=String(d.grade||'').trim();if(!target||target.length>12)throw new Error('归属年级必须为1至12字');
        await api.patch('/teachers/'+t.id,{name:d.name,subject:d.subject,grade:target,active:['1','rest'].includes(String(d.duty))});
        if(!grades.includes(target))await api.post('/grades',{name:target});
        await setTeacherMeta(t,{department:d.department,hireDate:String(d.hireDate||'').trim(),phone:String(d.phone||'').trim(),remark:d.remark,employmentStatus:d.duty==='rest'?'休假':d.duty==='left'?'离职':''});
        grade=target;
        editConfirmedSheet();
        await load();
      });
    });
    /* 在职状态一键切换：花名册里点一下就改，不用先进编辑弹窗。 */
    root.querySelectorAll('[data-toggle-duty]').forEach(b=>b.onclick=async()=>{
      const t=rosterScope().find(x=>String(x.id)===b.dataset.toggleDuty);if(!t)return;
      const next=!isOnDuty(t);
      try{
        await api.patch('/teachers/'+t.id,{active:next});
        if(prefs.teacherMeta?.[String(t.id)]?.employmentStatus)await setTeacherMeta(t,{employmentStatus:''});
        toast(next?'已改为在职':'已改为停用，考勤表不再排这个人','ok');
        editConfirmedSheet();
        await load();
      }catch(error){toast(error.message||'修改失败','err');}
    });
    root.querySelectorAll('[data-disable]').forEach(b=>b.onclick=async()=>{
      if(generating || !await confirmDialog('删除该教师？历史考勤记录将保留，教师可从回收站恢复。'))return;
      try{
        await api.del('/teachers/'+b.dataset.disable);
        editConfirmedSheet();
        await load();
      }catch(error){toast(error.message||'删除失败','err');}
    });
    root.querySelector('[data-add-leave]')?.addEventListener('click',()=>editLeaveRecord(null,teachers[0]));
    root.querySelectorAll('[data-register-leave]').forEach(button=>button.onclick=()=>{
      if(busy||generating||tab!=='leave'||!isTopEditOpen('leave')||isRangeView('leave'))return;
      const teacher=teachers.find(item=>String(item.id)===button.dataset.registerLeave);
      if(teacher)editLeaveRecord(null,teacher,{fixedTeacher:true});
    });
    root.querySelectorAll('[data-delete-leave]').forEach(b=>b.onclick=async()=>{
      if(!await confirmDialog('删除这条请假记录？'))return;
      const record=leaveRecords.find(x=>String(x.id)===b.dataset.deleteLeave);
      try{
        await setGridLeaveMark(record,'');
        leaveRecords=leaveRecords.filter(x=>String(x.id)!==b.dataset.deleteLeave);
        await savePrefs({leaves:leaveRecords});
        editConfirmedSheet();
        await load();
      }catch(error){toast(error.message||'删除失败','err');}
    });
    root.querySelectorAll('[data-edit-leave]').forEach(b=>b.onclick=()=>{
      const record=leaveRecords.find(x=>String(x.id)===b.dataset.editLeave);
      if(record)editLeaveRecord(record);
    });
    /* 备注列行内输入：花名册写教师级备注，请假表写请假记录备注（用户 11-15 要求）。 */
    root.querySelectorAll('[data-roster-hire-date]').forEach(input=>input.addEventListener('change',async()=>{
      const teacher=rosterScope().find(item=>String(item.id)===input.dataset.rosterHireDate);
      if(!teacher)return;
      try{await setTeacherMeta(teacher,{hireDate:String(input.value??'').trim()});}
      catch(error){toast(error.message||'入职时间保存失败','err');}
    }));
    root.querySelectorAll('[data-roster-phone]').forEach(input=>input.addEventListener('change',async()=>{
      const teacher=rosterScope().find(item=>String(item.id)===input.dataset.rosterPhone);
      if(!teacher)return;
      try{await setTeacherMeta(teacher,{phone:String(input.value??'').trim()});}
      catch(error){toast(error.message||'手机号保存失败','err');}
    }));
    root.querySelectorAll('[data-roster-note]').forEach(input=>input.addEventListener('change',async()=>{
      const teacher=rosterScope().find(item=>String(item.id)===input.dataset.rosterNote);
      if(!teacher)return;
      try{await setTeacherMeta(teacher,{remark:String(input.value??'').trim()});}
      catch(error){toast(error.message||'备注保存失败','err');}
    }));
    root.querySelectorAll('[data-leave-note]').forEach(input=>input.addEventListener('change',async()=>{
      const remark=String(input.value??'').trim();
      try{await queueSave(async()=>{
        const next=leaveRecords.map(item=>String(item.id)===input.dataset.leaveNote ? {...item,remark} : item);
        await savePrefs({leaves:next});
        leaveRecords=next;
      });}
      catch(error){toast(error.message||'备注保存失败','err');}
    }));

    root.querySelector('[data-add-class]')?.addEventListener('click',()=>openEditor('新增班级上课记录',[
      {key:'class_name',label:'班级',required:true},
      {key:'teacher',label:'任课教师',type:'select',options:teachers.map(item=>({value:item.name,label:item.name}))},
      {key:'period',label:'节次',type:'select',options:DEFAULT_PERIODS.map(item=>({value:item.no,label:item.label}))},
      {key:'status',label:'上课状态',type:'select',options:[{value:'u',label:'未登记'},{value:'y',label:'已上课'},{value:'n',label:'未上课'}]},
      {key:'listeners',label:'听课教师'},{key:'remark',label:'备注',type:'textarea'},
    ],{period:String(period),status:'u'},async data=>{
      const teacher=teachers.find(item=>item.name===data.teacher);
      if(!teacher)throw new Error('请先选择任课教师');
      getDraftRows('class').push({teacher:teacher.name,subject:teacher.subject||'',__draftNew:true,data:{__classRecord:{
        class_name:String(data.class_name||'').trim(),period:Number(data.period??period),status:data.status||'u',
        listeners:String(data.listeners||'').split(/[、,，]/).map(item=>item.trim()).filter(Boolean),remark:data.remark||'',
      }}});
      paint();
    }));
    root.querySelectorAll('[data-class-index]').forEach(el=>el.addEventListener('change',()=>{
      const row=getDraftRows('class')[Number(el.dataset.classIndex)];
      if(!row)return;
      const data={...rowData(row)},record={...(data.__classRecord||{period:Number(period),status:'u',listeners:[],remark:''})};
      if(el.dataset.k==='listeners')record.listeners=el.value.split(/[、,，]/).map(item=>item.trim()).filter(Boolean);
      else if(el.dataset.k==='period')record.period=Number(el.value);
      else record[el.dataset.k]=el.value;
      row.data={...data,__classRecord:record};
    }));
    root.querySelectorAll('[data-delete-class]').forEach(button=>button.addEventListener('click',()=>{
      const row=getDraftRows('class')[Number(button.dataset.deleteClass)];
      if(!row)return;
      row.data={...rowData(row),__deleted:true};paint();
    }));
    root.querySelector('[data-save-class]')?.addEventListener('click',async()=>{try{await persistDraft('class');toast('上课表修改已保存','ok');}catch(error){toast(attendanceErrorText(error),'err');}});




    root.querySelectorAll('[data-seat]').forEach(el=>el.addEventListener('change',()=>{
      const teacher=teachers.find(item=>String(item.id)===String(el.dataset.seat));
      if(!teacher)return;
      const row=getDraftRows('seat').find(item=>item.teacher===teacher.name);
      if(!row)return;
      const data={...rowData(row)},periods={...(data.__periods||{})},record={...(periods[String(period)]||{})};
      record[el.dataset.k]=el.value;periods[String(period)]=record;row.data={...data,__periods:periods};
    }));
    root.querySelector('[data-save-seat]')?.addEventListener('click',async()=>{try{await persistDraft('seat');toast('坐班表修改已保存','ok');}catch(error){toast(attendanceErrorText(error),'err');}});


    root.querySelector('[data-add-research]')?.addEventListener('click',()=>{
      const subjects=teacherSubjects();
      openEditor('新增教研安排',[
        {key:'subject',label:'学科',type:'select',options:subjects.map(item=>({value:item,label:item}))},
        {key:'period_time',label:'节次/时间',required:true},
        {key:'location',label:'地点'},
        {key:'host',label:'主持人',type:'select',options:teachers.map(item=>({value:item.name,label:item.name}))},
        {key:'remark',label:'备注',type:'textarea'},
      ],{subject:subjects[0]||'',period_time:(period===0?'全天':'第'+period+'节'),location:'',host:teachers[0]?.name||'',remark:''},async data=>{
        const subjectName=String(data.subject||'').trim();
        const members=teachers.filter(item=>String(item.subject||'').trim()===subjectName).map(item=>item.name);
        const draftRows=getDraftRows('research');
        let row=draftRows.find(item=>String(rowData(item).__research?.subject||item.subject||item.teacher||'').trim()===subjectName
          && matchesAttendancePeriod(rowData(item).__research?.period_time,period));
        if(!row){row={teacher:subjectName,subject:subjectName,data:{}};draftRows.push(row);}
        const old=rowData(row).__research||{};
        const picked=await chooseResearchAttendees(members,Array.isArray(old.attendees)?old.attendees:members);
        if(picked===null)return;
        row.data={...rowData(row),__research:{...old,...data,subject:subjectName,expected:members.length,
          attendees:picked,absent:members.filter(name=>!picked.includes(name)),status:picked.length?'已登记':'待登记'}};
        paint();
      });
    });
    root.querySelectorAll('[data-research-toggle]').forEach(button=>button.addEventListener('click',()=>{
      const teacher=teachers.find(item=>String(item.id)===String(button.dataset.researchToggle));
      if(!teacher)return;
      const row=getDraftRows('research').find(item=>String(rowData(item).__research?.subject||item.subject||item.teacher||'').trim()===String(teacher.subject||'').trim()
        && matchesAttendancePeriod(rowData(item).__research?.period_time,period));
      if(!row)return;
      const record={...(rowData(row).__research||{})},members=teachers.filter(item=>String(item.subject||'').trim()===String(teacher.subject||'').trim()).map(item=>item.name);
      const attendees=new Set(Array.isArray(record.attendees)?record.attendees:[]);
      if(attendees.has(teacher.name))attendees.delete(teacher.name);else attendees.add(teacher.name);
      const present=members.filter(name=>attendees.has(name));
      row.data={...rowData(row),__research:{...record,subject:teacher.subject,expected:members.length,attendees:present,
        absent:members.filter(name=>!present.includes(name)),status:present.length?'已登记':'待登记'}};
      paint();
    }));
    root.querySelectorAll('[data-research-edit]').forEach(button=>button.addEventListener('click',()=>{
      const teacher=teachers.find(item=>String(item.id)===String(button.dataset.researchEdit));
      if(!teacher)return;
      const subjectName=String(teacher.subject||'').trim(),members=teachers.filter(item=>String(item.subject||'').trim()===subjectName).map(item=>item.name);
      const row=getDraftRows('research').find(item=>String(rowData(item).__research?.subject||item.subject||item.teacher||'').trim()===subjectName
        && matchesAttendancePeriod(rowData(item).__research?.period_time,period));
      if(!row)return;
      const old={...(rowData(row).__research||{})};
      openEditor('修改教研安排',[
        {key:'period_time',label:'节次/时间',required:true},
        {key:'location',label:'地点'},
        {key:'host',label:'主持人',type:'select',options:teachers.map(item=>({value:item.name,label:item.name}))},
        {key:'remark',label:'备注',type:'textarea'},
      ],{period_time:old.period_time||(period===0?'全天':'第'+period+'节'),location:old.location||'',host:old.host||teacher.name,remark:old.remark||''},async data=>{
        const picked=await chooseResearchAttendees(members,Array.isArray(old.attendees)?old.attendees:[]);
        if(picked===null)return;
        row.data={...rowData(row),__research:{...old,...data,subject:subjectName,expected:members.length,
          attendees:picked,absent:members.filter(name=>!picked.includes(name)),status:picked.length?'已登记':'待登记'}};
        paint();
      });
    }));
    root.querySelector('[data-save-research]')?.addEventListener('click',async()=>{try{await persistDraft('research');toast('教研表修改已保存','ok');}catch(error){toast(attendanceErrorText(error),'err');}});
  };
  /* 勾选/编辑后是整块重绘（root.innerHTML 全换），浏览器会把滚动位置归零：
     勾第 12 行就跳回表格顶部，没法连续登记。这里在重绘前后记住窗口和表格的
     滚动位置再还原，勾在哪里就还停在哪个位置。 */
  const paint = () => {
    const table = root.querySelector('.aprd-table-wrap');
    const tableTop = table ? table.scrollTop : 0;
    let winTop = 0;
    if (typeof window !== 'undefined') winTop = window.scrollY || document.documentElement.scrollTop || 0;
    renderPage();
    const nextTable = root.querySelector('.aprd-table-wrap');
    if (nextTable && tableTop) nextTable.scrollTop = tableTop;
    if (winTop) window.scrollTo(0, winTop);
  };
  await load();
}
