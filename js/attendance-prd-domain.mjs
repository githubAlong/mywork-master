import { keeperForDailySlot } from './attendance-domain.mjs';

export const DEFAULT_PERIODS = [
  { no: 1, label: '第1节', start: '08:00', end: '08:40' },
  { no: 2, label: '第2节', start: '08:50', end: '09:30' },
  { no: 3, label: '第3节', start: '10:00', end: '10:40' },
  { no: 4, label: '第4节', start: '10:50', end: '11:30' },
  { no: 5, label: '第5节', start: '11:40', end: '12:20' },
  { no: 6, label: '第6节', start: '14:10', end: '14:50' },
  { no: 7, label: '第7节', start: '15:20', end: '16:00' },
  { no: 8, label: '第8节', start: '16:15', end: '16:55' },
  { no: 9, label: '第9节', start: '17:05', end: '17:45' },
];

export const LEAVE_TYPES = ['事假', '病假', '婚假', '丧假', '产假', '公假', '调休', '公出'];

/* 2026-11-14：列顺序按用户要求改为 坐班 / 上课 / 听课 / 教研 / 请假。
   2026-11-24：请假后面补「请假时间」（小时/天·上午下午全天/月），三张表口径一致。 */
const TEACHER_COLUMNS = Object.freeze(['序号', '归属部门', '归属年级', '姓名', '学科', '坐班', '上课', '听课', '教研', '请假', '请假时间', '备注', '操作']);
export const ATTENDANCE_COLUMNS = {
  roster: TEACHER_COLUMNS,
  seat: TEACHER_COLUMNS,
  class: TEACHER_COLUMNS,
  research: TEACHER_COLUMNS,
  /* 2026-11-22：请假表与汇总表补上归属部门/归属年级，和花名册四表口径一致。
     summary 同时是导出表头，改这里要一起改 buildAttendanceExportGrid 的 summary 行。 */
  leave: ['归属部门', '归属年级', '姓名', '学科', '类型', '开始', '结束', '请假时长', '备注'],
  summary: ['序号', '归属部门', '归属年级', '姓名', '学科', '坐班', '上课', '听课', '教研', '请假时长'],
};

export function nextTriState(value) {
  return value === 'y' ? 'n' : value === 'n' ? 'u' : 'y';
}

export function leaveCoversDate(leave, date) {
  const start = String(leave?.start_date || leave?.from || '');
  const end = String(leave?.end_date || leave?.to || start);
  return !!start && !!date && start <= date && end >= date;
}

export function activeLeavesFor(leaveRecords, date, grade) {
  return (Array.isArray(leaveRecords) ? leaveRecords : []).filter((item) =>
    (!grade || String(item.grade || '') === String(grade))
    && leaveCoversDate(item, date)
    && item.status !== '已撤销'
  );
}

/* 表内登记的请假按节次独立：只在登记的那一节生效（用户 11-15 反馈：
   第 1 节登记的信息被自动带到了第 8 节，每节课录入的内容应各管各的）。
   请假页手写的整日记录没有 source_period，仍在所有节次生效。 */
function leavesForPeriod(leaveRecords, period) {
  return (Array.isArray(leaveRecords) ? leaveRecords : []).filter((item) =>
    item?.source !== 'grid' || Number(item.source_period ?? 0) === Number(period ?? 0));
}

function rowData(row) {
  return row?.data && typeof row.data === 'object' ? row.data : {};
}

function periodRecord(row, period) {
  const data = rowData(row);
  const periods = data.__periods && typeof data.__periods === 'object' ? data.__periods : {};
  return periods[String(period)] || periods['第' + period + '节'] || {};
}

export function matchesAttendancePeriod(value, period) {
  if (Number(period) === 0) return String(value || '').includes('全天');
  if (String(value || '').includes('全天')) return false;
  const match = String(value || '').match(/(?:第\s*)?(\d+)(?:\s*[-~至]\s*(\d+))?\s*节/);
  if (!match) return true;
  const current = Number(period);
  return current >= Number(match[1]) && current <= Number(match[2] || match[1]);
}

function deriveLegacyRosterState(teacher, {
  seatRows = [],
  classRows = [],
  researchRows = [],
  leaveRecords = [],
  date = '',
  period = 1,
} = {}) {
  const name = String(teacher?.name || '').trim();
  const seatRow = seatRows.find((row) => String(row.teacher || '').trim() === name);
  const selectedSeat = periodRecord(seatRow, period);
  const classRecords = classRows.filter((row) => {
    const data = rowData(row);
    const record = data.__classRecord || {};
    return !data.__deleted
      && String(row.teacher || '').trim() === name
      && Number(record.period ?? period) === Number(period);
  });
  const researchRecords = researchRows.filter((row) => {
    const d = rowData(row).__research || {};
    return Array.isArray(d.attendees)
      && d.attendees.includes(name)
      && matchesAttendancePeriod(d.period_time, period);
  });
  const leaves = activeLeavesFor(leavesForPeriod(leaveRecords, period),date).filter((item) =>
    String(item.name || item.teacher || '').trim() === name && leaveCoversDate(item, date)
  );
  const classStatus = classRecords.some((row) => (rowData(row).__classRecord || {}).status === 'y') ? 'y'
    : classRecords.some((row) => (rowData(row).__classRecord || {}).status === 'n') ? 'n' : 'u';
  const seatStatus = selectedSeat.status === 'y' || selectedSeat.status === 'n' ? selectedSeat.status : 'u';
  const listensFromSeat = !!String(selectedSeat.listen_class || '').trim();
  const listensFromClass = classRows.some((row) => {
    const data = rowData(row);
    const record = data.__classRecord || {};
    return !data.__deleted
      && Number(record.period ?? period) === Number(period)
      && Array.isArray(record.listeners)
      && record.listeners.includes(name);
  });
  return {
    class: classStatus,
    sit: seatStatus,
    listen: listensFromSeat || listensFromClass || !!selectedSeat.listen_class,
    research: researchRecords.length > 0,
    leave: leaves[0]?.type || '',
    leaveRecords: leaves,
    seatRecord: selectedSeat,
  };
}

function calculateLegacyDailySummary({
  teachers = [],
  seatRows = [],
  classRows = [],
  researchRows = [],
  leaveRecords = [],
  date = '',
} = {}) {
  const people = (teachers || []).filter((teacher) => teacher && teacher.active !== false && Number(teacher.active ?? 1) !== 0);
  const activeLeaves = activeLeavesFor(leaveRecords, date);
  const rows = people.map((teacher, index) => {
    const name = String(teacher.name || '').trim();
    const seatRow = seatRows.find((row) => String(row.teacher || '').trim() === name);
    const seatPeriods = Array.from({ length: 9 }, (_, i) => periodRecord(seatRow, i + 1));
    const registeredSeat = seatPeriods.filter((record) => record.status === 'y' || record.status === 'n');
    const seatPresent = registeredSeat.filter((record) => record.status === 'y').length;
    const assignedClasses = classRows.filter((row) => {
      const data = rowData(row);
      return !data.__deleted && String(row.teacher || '').trim() === name;
    });
    const taught = assignedClasses.filter((row) => (rowData(row).__classRecord || {}).status === 'y').length;
    const listenedFromSeat = seatPeriods.filter((record) => !!String(record.listen_class || '').trim()).length;
    const listenedFromClass = classRows.filter((row) => {
      const data = rowData(row);
      return !data.__deleted && Array.isArray(data.__classRecord?.listeners) && data.__classRecord.listeners.includes(name);
    }).length;
    const researchCount = researchRows.filter((row) => {
      const research = rowData(row).__research || {};
      return Array.isArray(research.attendees) && research.attendees.includes(name);
    }).length;
    const leaves = activeLeaves.filter((item) => String(item.name || item.teacher || '').trim() === name);
    const leaveDays = leaves.reduce((sum, item) => sum + (Number(item.days) || 0), 0);
    const hasClassAbsence = assignedClasses.some((row) => (rowData(row).__classRecord || {}).status === 'n');
    const hasSeatAbsence = registeredSeat.some((record) => record.status === 'n');
    const overall = leaves.length ? '请假' : hasClassAbsence ? '空堂待核实'
      : hasSeatAbsence ? '未坐班' : registeredSeat.length ? '正常' : '未登记';
    return {
      serial: index + 1,
      teacherId: teacher.id,
      name,
      subject: teacher.subject || '',
      seatPresent,
      seatExpected: registeredSeat.length,
      classes: taught,
      listens: listenedFromSeat + listenedFromClass,
      research: researchCount ? '已到' : '—',
      leaveDays,
      overall,
      note: teacher.remark || teacher.note || '',
    };
  });
  const seatPresent = rows.reduce((sum, row) => sum + row.seatPresent, 0);
  const seatExpected = rows.reduce((sum, row) => sum + row.seatExpected, 0);
  const classes = rows.reduce((sum, row) => sum + row.classes, 0);
  const listens = rows.reduce((sum, row) => sum + row.listens, 0);
  const leavePeople = new Set(activeLeaves.map((item) => String(item.name || item.teacher || '').trim()).filter(Boolean)).size;
  return {
    expectedTeachers: people.length,
    seatRate: seatExpected ? Math.round((seatPresent / seatExpected) * 100) : 0,
    seatPresent,
    seatExpected,
    classes,
    listens,
    leavePeople,
    rows,
  };
}

const GRID_TYPES = ['seat', 'class', 'research'];
const GRID_KEYS = ['class', 'sit', 'listen', 'research'];
const gridRecord = (row, period) => rowData(row).__teacherGrid?.[String(period)];
export function matchesGridTeacher(row, teacher) {
  const id = rowData(row).__teacherId;
  if (id != null && teacher?.id != null) return String(id) === String(teacher.id);
  return String(row?.teacher || '').trim() === String(teacher?.name || '').trim()
    && String(row?.subject || '').trim() === String(teacher?.subject || '').trim();
}

/** 一行只允许一个状态（用户 11-23 要求）：按 priorityKeys 顺序挑出第一个已登记的，
 * 其余一律清成未登记。单张表内和跨表拼出来的行都走这里，
 * 避免出现「听课√ + 教研√」这种自相矛盾的记录。 */
export function resolveSingleGridState(state = {}, priorityKeys = GRID_KEYS) {
  const marked = key => state[key] === 'y' || state[key] === 'n' || state[key] === true
    || state[key + 'Status'] === 'y' || state[key + 'Status'] === 'n';
  const selected = priorityKeys.find(key => marked(key));
  if (!selected) return state;
  const next = { ...state };
  for (const key of priorityKeys) {
    if (key === selected) continue;
    next[key] = 'u';
    /* Status 变体只在本来就有时才一起清：界面取的是 listenStatus || listen，
       凭空补一个 'u' 会把真正的勾选项盖成空白。 */
    if (next[key + 'Status'] !== undefined) next[key + 'Status'] = 'u';
  }
  return next;
}

export function deriveTableGridState(teacher, type, rows, context = {}) {
  const legacy = deriveLegacyRosterState(teacher, {
    ...context, seatRows: [], classRows: [], researchRows: [],
    [type + 'Rows']: rows.filter(row => !rowData(row).__deleted && (matchesGridTeacher(row, teacher)
      || (type === 'research' && rowData(row).__research
        && String(rowData(row).__research.subject || row.subject || row.teacher || '').trim() === String(teacher.subject || '').trim()))),
  });
  // Class listening records name the listener rather than the class teacher.
  if (type === 'class') legacy.listen = deriveLegacyRosterState(teacher, { ...context, classRows: rows }).listen;
  const matchingRows = rows.filter(item => !rowData(item).__deleted && matchesGridTeacher(item, teacher));
  const period = context.period ?? 1;
  const row = matchingRows.find(item => gridRecord(item, period)) || matchingRows[0];
  const saved = gridRecord(row, period) || {};
  const result = {
    class: legacy.class, sit: legacy.sit, listen: legacy.listen ? 'y' : 'u',
    research: legacy.research ? 'y' : 'u', leave: legacy.leave,
    remark: type === 'seat' ? legacy.seatRecord?.remark || ''
      : rowData(row).__classRecord?.remark || rowData(row).__research?.remark || '',
    ...saved,
  };
  // Historical multi-category entries display one category without rewriting history.
  /* 单张表内也按全局优先级裁决（上课 > 坐班 > 听课 > 教研），
     历史数据里一格同时留了多个状态时，保留的必须是优先级最高的那个。 */
  return resolveSingleGridState(result);
}

export function updateTeacherGrid(rows, teacher, type, period, key, value, context = {}) {
  if (!GRID_TYPES.includes(type) || ![...GRID_KEYS, 'leave', 'leave_time', 'remark'].includes(key)) {
    throw new Error('无效的考勤表或字段');
  }
  let row = rows.find(item => !rowData(item).__deleted && matchesGridTeacher(item, teacher));
  if (!row) {
    row = { teacher: teacher.name, subject: teacher.subject || '', data: {} };
    rows.push(row);
  }
  const record = deriveTableGridState(teacher, type, rows, { ...context, period });
  const next = { ...record, [key]: value };
  if (GRID_KEYS.includes(key)) {
    if (!['u','y','n'].includes(value)) throw new Error('无效的考勤状态');
    for (const other of GRID_KEYS) if (other !== key) next[other] = 'u';
  }
  row.teacher = teacher.name;
  row.subject = teacher.subject || '';
  row.data = {
    ...rowData(row), __teacherId: teacher.id,
    __teacherGrid: { ...(rowData(row).__teacherGrid || {}), [String(period)]: next },
  };
  return next;
}

export function mergeTeacherGridRows(savedRows, draftRows, period) {
  const rows = savedRows.map(row => ({ ...row, data: { ...rowData(row) } }));
  for (const draft of draftRows) {
    const record = gridRecord(draft, period);
    if (!record || rowData(draft).__deleted) continue;
    const teacher = { id: rowData(draft).__teacherId, name: draft.teacher, subject: draft.subject };
    let target = rows.find(row => !rowData(row).__deleted && matchesGridTeacher(row, teacher));
    if (!target) {
      target = { teacher: draft.teacher, subject: draft.subject, data: {} };
      rows.push(target);
    }
    target.teacher = draft.teacher;
    target.subject = draft.subject;
    target.data = {
      ...rowData(target), __teacherId: rowData(draft).__teacherId,
      __teacherGrid: { ...(rowData(target).__teacherGrid || {}), [String(period)]: { ...record } },
    };
  }
  return rows;
}

/* 五种状态互斥（用户 11-12 裁决）：请假 > 上课 > 坐班 > 听课 > 教研。
   坐班表和上课表是两张独立的表，同一个人很容易两边都有记录，合并显示
   时必须只留一个状态，否则会出现「上课✓ 坐班✓」两个勾同时亮。 */
const STATE_PRIORITY = ['leave', 'class', 'sit', 'listen', 'research'];
function exclusiveRosterState(state) {
  const statusOf = key => {
    if (key === 'listen' || key === 'research') {
      const explicit = key === 'listen' ? state.listenStatus : state.researchStatus;
      if (explicit === 'y' || explicit === 'n' || explicit === 'u') return explicit;
      const value = key === 'listen' ? state.listen : state.research;
      return value === true || value === 'y' ? 'y' : value === 'n' ? 'n' : 'u';
    }
    return state[key] === 'y' || state[key] === 'n' ? state[key] : 'u';
  };
  const next = {
    ...state,
    listenStatus: statusOf('listen'),
    researchStatus: statusOf('research'),
  };
  /* raw 保留互斥前的原始状态：显示只留一个，但「坐班次数/上课次数」这类
     次数统计必须两边都算，否则同一个人既上课又坐班会少算一次。 */
  next.raw = {
    class: statusOf('class'), sit: statusOf('sit'),
    listenStatus: statusOf('listen'), researchStatus: statusOf('research'),
  };
  next.listen = next.listenStatus === 'y';
  next.research = next.researchStatus === 'y';
  const winner = STATE_PRIORITY.find(key => key === 'leave' ? !!state.leave : statusOf(key) === 'y');
  if (!winner) return next;
  if (winner !== 'class') next.class = 'u';
  if (winner !== 'sit') next.sit = 'u';
  if (winner !== 'listen') { next.listen = false; next.listenStatus = 'u'; }
  if (winner !== 'research') { next.research = false; next.researchStatus = 'u'; }
  return next;
}

export function deriveRosterState(teacher, context = {}) {
  const legacy = deriveLegacyRosterState(teacher, context);
  const period = context.period ?? 1;
  const hasGrid = GRID_TYPES.some(type => (context[type + 'Rows'] || []).some(row =>
    !rowData(row).__deleted && matchesGridTeacher(row, teacher) && gridRecord(row, period)));
  if (!hasGrid) return exclusiveRosterState(legacy);
  const states = GRID_TYPES.map(type => deriveTableGridState(teacher, type, context[type + 'Rows'] || [], context));
  const aggregate = key => states.some(state => state[key] === 'y') ? 'y'
    : states.some(state => state[key] === 'n') ? 'n' : 'u';
  return exclusiveRosterState({
    ...legacy, class: aggregate('class'), sit: aggregate('sit'),
    listen: aggregate('listen') === 'y', research: aggregate('research') === 'y',
    listenStatus: aggregate('listen'), researchStatus: aggregate('research'),
    leave: states.find(state => state.leave)?.leave || legacy.leave,
  });
}

export function calculateDailySummary(context = {}) {
  const summary = calculateLegacyDailySummary(context);
  const people = (context.teachers || []).filter(teacher => teacher && Number(teacher.active ?? 1) !== 0);
  const leavePeople = new Set(activeLeavesFor(context.leaveRecords, context.date)
    .map(row => String(row.name || row.teacher || '').trim()).filter(Boolean));
  people.forEach((teacher, index) => {
    const periods = new Set();
    for (const type of GRID_TYPES) for (const row of context[type + 'Rows'] || []) {
      if (rowData(row).__deleted || !matchesGridTeacher(row, teacher)) continue;
      for (const value of Object.keys(rowData(row).__teacherGrid || {})) periods.add(Number(value));
    }
    const output = summary.rows[index];
    output.leaveHours = activeLeavesFor(context.leaveRecords, context.date).filter(item => String(item.name || item.teacher || '').trim() === teacher.name).reduce((sum,item)=>sum+(Number(item.hours)||0),0);
    if (!periods.size) {
      output.research = (context.researchRows || []).filter(row => !rowData(row).__deleted && rowData(row).__research?.attendees?.includes(teacher.name)).length;
      output.overall = output.overall !== '未登记' || output.classes || output.listens || output.research ? '已登记' : '未登记';
      return;
    }
    const states = [...periods].map(period => ({ period, state: deriveRosterState(teacher, { ...context, period }) }));
    const rawOf = item => item.state.raw || {
      class: item.state.class, sit: item.state.sit,
      listenStatus: item.state.listenStatus || (item.state.listen ? 'y' : 'u'),
      researchStatus: item.state.researchStatus || (item.state.research ? 'y' : 'u'),
    };
    const seats = [0,1,2,3,4,5,6,7,8,9].map(period => deriveRosterState(teacher, { ...context, period }))
      .map(state => (state.raw?.sit) || state.sit);
    output.seatPresent = seats.filter(value => value === 'y').length;
    output.seatExpected = seats.filter(value => value === 'y' || value === 'n').length;
    // Retain legacy records outside the edited periods, including multiple classes.
    const classes = (context.classRows || []).filter(row => !rowData(row).__deleted
      && matchesGridTeacher(row, teacher) && rowData(row).__classRecord?.status === 'y'
      && !periods.has(Number(rowData(row).__classRecord.period ?? 1))).length;
    output.classes = classes + states.filter(item => rawOf(item).class === 'y').length;
    const seatListens = (context.seatRows || []).filter(row => matchesGridTeacher(row, teacher))
      .flatMap(row => Object.entries(rowData(row).__periods || {}))
      .filter(([period, record]) => !periods.has(Number(period)) && !!record.listen_class).length;
    const classListens = (context.classRows || []).filter(row => !rowData(row).__deleted
      && !periods.has(Number(rowData(row).__classRecord?.period ?? 1))
      && rowData(row).__classRecord?.listeners?.includes(teacher.name)).length;
    output.listens = seatListens + classListens + states.filter(item => rawOf(item).listenStatus === 'y').length;
    const explicitResearch = [...periods].filter(period => GRID_TYPES.some(type => (context[type+'Rows']||[]).some(row => !rowData(row).__deleted && matchesGridTeacher(row,teacher) && gridRecord(row,period)?.research==='y')));
    const researchOverrides = [...periods].filter(period => (context.researchRows||[]).some(row => !rowData(row).__deleted && matchesGridTeacher(row,teacher) && gridRecord(row,period)));
    const legacyResearch = (context.researchRows || []).filter(row => !rowData(row).__deleted && rowData(row).__research?.attendees?.includes(teacher.name)
      && ![...new Set([...researchOverrides,...explicitResearch])].some(period => matchesAttendancePeriod(rowData(row).__research.period_time, period))).length;
    output.research = legacyResearch + explicitResearch.length;
    const onLeave = states.some(item => item.state.leave) || output.leaveDays > 0;
    if (onLeave) leavePeople.add(teacher.name);
    const registered = states.some(({state})=>{
      const raw = rawOf({state});
      return raw.class !== 'u' || raw.sit !== 'u' || raw.listenStatus === 'y' || raw.listenStatus === 'n'
        || raw.researchStatus === 'y' || raw.researchStatus === 'n';
    });
    const legacyAbsent = (context.seatRows||[]).some(row=>matchesGridTeacher(row,teacher) && Object.entries(rowData(row).__periods||{}).some(([p,value])=>!periods.has(Number(p)) && value.status==='n'))
      || (context.classRows||[]).some(row=>matchesGridTeacher(row,teacher) && !rowData(row).__deleted && rowData(row).__classRecord?.status==='n' && !periods.has(Number(rowData(row).__classRecord.period??1)));
    output.overall = onLeave || registered || legacyAbsent || output.classes || output.seatPresent || output.listens || output.research ? '已登记' : '未登记';
  });
  summary.seatPresent = summary.rows.reduce((sum, row) => sum + row.seatPresent, 0);
  summary.seatExpected = summary.rows.reduce((sum, row) => sum + row.seatExpected, 0);
  summary.seatRate = summary.seatExpected ? Math.round(summary.seatPresent / summary.seatExpected * 100) : 0;
  summary.classes = summary.rows.reduce((sum, row) => sum + row.classes, 0);
  summary.listens = summary.rows.reduce((sum, row) => sum + row.listens, 0);
  summary.leavePeople = leavePeople.size;
  return summary;
}

/* 用户 11-22 要求：时段一律按 24 小时制显示，不再说「上午/下午」。
   半天从作息表里最大的那段空当切开（午休），空当之前是前半段、之后是后半段，
   钟点取真实节次，不是拍脑袋写的 12:00。节次不足两段时返回空，交给调用方兜底。 */
export function leaveDayParts(periods = DEFAULT_PERIODS) {
  const clock = value => String(value).trim().padStart(5, '0');
  const toMinutes = value => { const [h, m] = clock(value).split(':').map(Number); return h * 60 + m; };
  const list = (Array.isArray(periods) ? periods : [])
    .filter(item => /^\d{1,2}:\d{2}$/.test(String(item?.start)) && /^\d{1,2}:\d{2}$/.test(String(item?.end)));
  if (list.length < 2) return [];
  let cut = 1, gap = -1;
  for (let i = 1; i < list.length; i += 1) {
    const size = toMinutes(list[i].start) - toMinutes(list[i - 1].end);
    if (size > gap) { gap = size; cut = i; }
  }
  const first = { start: clock(list[0].start), end: clock(list[cut - 1].end) };
  const last = { start: clock(list[cut].start), end: clock(list[list.length - 1].end) };
  return [
    { label: first.start + '-' + first.end, days: 0.5, ...first },
    { label: last.start + '-' + last.end, days: 0.5, ...last },
    { label: first.start + '-' + last.end, days: 1, start: first.start, end: last.end },
  ];
}

/* 库里还存着「上午/下午/1天」的历史记录，展示和编辑时统一换成作息表钟点段。 */
const LEGACY_DAY_PARTS = { 上午: 0, 下午: 1, 整天: 2, '1天': 2 };
export const LEAVE_DAY_PART_PATTERN = /^\d{2}:\d{2}-\d{2}:\d{2}$/;
export function leaveDayPartLabel(value, periods = DEFAULT_PERIODS) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const legacy = LEGACY_DAY_PARTS[text];
  if (legacy === undefined) return text;
  return leaveDayParts(periods)[legacy]?.label || text;
}

export function parseLeaveDuration(amount, unit='day') {
  if (!['day','hour','month','morning','afternoon'].includes(unit)) throw new Error('请选择请假时长单位');
  if (unit === 'morning' || unit === 'afternoon') return {duration:0.5,duration_unit:unit,days:0.5,hours:0};
  const text = String(amount).trim();
  /* 按天请假只给作息表的三段钟点（前半段 / 后半段 / 全天），0.5 天与 1 天的折算规则不变 */
  if (unit === 'day' && (text in LEGACY_DAY_PARTS || LEAVE_DAY_PART_PATTERN.test(text))) {
    const label = leaveDayPartLabel(text) || text;
    const hit = leaveDayParts().find(item => item.label === label);
    const span = LEAVE_DAY_PART_PATTERN.test(label)
      ? (() => { const [from, to] = [label.slice(0, 5), label.slice(6, 11)];
        const mins = (Number(to.slice(0, 2)) * 60 + Number(to.slice(3, 5))) - (Number(from.slice(0, 2)) * 60 + Number(from.slice(3, 5)));
        return mins >= 8 * 60 ? 1 : 0.5; })()
      : 0.5;
    const days = hit ? hit.days : (text === '整天' || text === '1天' ? 1 : span);
    return {duration:days,duration_unit:'day',days,hours:0,day_part:label};
  }
  const value=Number(amount);
  if (String(amount).trim()==='' || !Number.isFinite(value) || value<=0) throw new Error('请假时长必须大于0，不能为负数');
  if(unit==='day' && !Number.isInteger(value*2)) throw new Error('按天请假以0.5天为单位');
  /* 月单位按 30 天折算进汇总，展示仍用「x个月」 */
  if(unit==='month') return {duration:value,duration_unit:'month',days:value*30,hours:0,months:value};
  return {duration:value,duration_unit:unit,days:unit==='day'?value:0,hours:unit==='hour'?value:0};
}
function calendarMonthAmount(start, endExclusive) {
  const first = new Date(start);
  const last = new Date(endExclusive);
  const anniversary = offset => {
    const monthEnd = new Date(start);
    monthEnd.setUTCMonth(first.getUTCMonth() + offset + 1, 0);
    monthEnd.setUTCDate(Math.min(first.getUTCDate(), monthEnd.getUTCDate()));
    return monthEnd.getTime();
  };
  let months = (last.getUTCFullYear() - first.getUTCFullYear()) * 12
    + last.getUTCMonth() - first.getUTCMonth();
  if (anniversary(months) > endExclusive) months -= 1;
  const boundary = anniversary(months);
  return months + (endExclusive - boundary) / (anniversary(months + 1) - boundary);
}

export function calculateLeaveDuration({
  start_date, end_date, start_time, end_time, duration_unit = 'day', day_part, days: manual,
}) {
  const dateValue = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return NaN;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? date.valueOf() : NaN;
  };
  const start = dateValue(start_date), end = dateValue(end_date);
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('请选择有效的开始日期和结束日期');
  if (end < start) throw new Error('结束日期不能早于开始日期');
  const calendarDays = (end - start) / 86400000 + 1;
  if (String(manual ?? '').trim()) return parseLeaveDuration(manual, duration_unit);
  if (duration_unit === 'day') return parseLeaveDuration(calendarDays === 1 && day_part ? day_part : calendarDays, 'day');
  if (duration_unit === 'month') {
    const months = calendarMonthAmount(start, end + 86400000);
    return { ...parseLeaveDuration(months, 'month'), days: calendarDays };
  }
  if (duration_unit !== 'hour') throw new Error('请选择请假时长单位');
  const clockMinutes = value => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value || '')) return NaN;
    return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  };
  const from = clockMinutes(start_time), to = clockMinutes(end_time);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('请选择开始时间和结束时间');
  const minutes = (calendarDays - 1) * 1440 + to - from;
  if (minutes <= 0) throw new Error('结束时间必须晚于开始时间');
  return parseLeaveDuration(minutes / 60, 'hour');
}

function leaveMonthsOf(record) {
  if (record.duration_manual === false) {
    try { return calculateLeaveDuration({ ...record, days: '' }).months; }
    catch { /* 历史日期无效时保留原有时长。 */ }
  }
  return Number(record.months ?? record.duration ?? 0);
}

export function formatLeaveDuration(record) {
  const days = Number(record?.days) || 0;
  /* 时段按 24 小时制显示（用户 11-22 要求）：历史「上午/下午/整天」也换成作息表钟点段，
     后面的天数保留，否则只看钟点看不出这是一半天还是一整天。 */
  if (record?.day_part) {
    const label = leaveDayPartLabel(record.day_part);
    return days ? label + '（' + Number(Number(days).toFixed(2)) + '天）' : label;
  }
  if (record?.duration_unit === 'morning') return leaveDayParts()[0].label + '（0.5天）';
  if (record?.duration_unit === 'afternoon') return leaveDayParts()[1].label + '（0.5天）';
  if (record?.duration_unit === 'month') {
    const months=leaveMonthsOf(record);
    return Number(Number(months).toFixed(2))+'个月';
  }
  const parts=[];
  if(Number(record.days)>0)parts.push(Number(Number(record.days).toFixed(2))+'天');
  if(Number(record.hours)>0)parts.push(Number(Number(record.hours).toFixed(2))+'小时');
  return parts.join(' / ') || '0天';
}

/* ================= 请假时间（坐班/上课/教研三张表的独立一列） ================= */
/* 用户 11-24 要求：请假列后面加一列「请假时间」，三种填法——
     · 小时：几小时就输几（2、3…）
     · 天　：上午 / 下午 / 全天
     · 月　：几个月就输几
   表格里存的是用户选的那一份 {unit, amount, part}，同时带上折算好的
   days/hours/months/duration_unit/day_part —— 展示只认标签，汇总与导出只认天数，
   两条路不互相推算，避免 0.5 天和「上午」各算一套。 */
export const LEAVE_TIME_UNITS = [
  { value: 'hour', label: '小时' },
  { value: 'day', label: '天' },
  { value: 'month', label: '月' },
];
export const LEAVE_TIME_PARTS = [
  { value: 'morning', label: '上午' },
  { value: 'afternoon', label: '下午' },
  { value: 'full', label: '全天' },
];
export function normalizeLeaveTime(input, periods = DEFAULT_PERIODS) {
  if (!input || typeof input !== 'object') return null;
  const unit = String(input.unit || '');
  /* 天档位随时记着：切到小时/月再切回来，还得是刚才选的上午/下午/全天，
     不能因为中间按小时存过一次就回落成上午。 */
  const keptPart = LEAVE_TIME_PARTS.some(item => item.value === String(input.part || ''))
    ? String(input.part) : 'full';
  if (unit === 'day') {
    const part = LEAVE_TIME_PARTS.find(item => item.value === keptPart) || LEAVE_TIME_PARTS[2];
    const index = part.value === 'morning' ? 0 : part.value === 'afternoon' ? 1 : 2;
    const label = leaveDayParts(periods)[index]?.label || '';
    return {
      unit: 'day', amount: part.value === 'full' ? 1 : 0.5, part: part.value,
      duration_unit: part.value === 'full' ? 'day' : part.value,
      duration: part.value === 'full' ? 1 : 0.5,
      days: part.value === 'full' ? 1 : 0.5, hours: 0, months: 0, day_part: label,
    };
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit === 'month') {
    return {
      unit: 'month', amount, part: keptPart, duration_unit: 'month', duration: amount,
      days: Number((amount * 30).toFixed(2)), hours: 0, months: amount, day_part: '',
    };
  }
  if (unit !== 'hour') return null;
  return { unit: 'hour', amount, part: keptPart, duration_unit: 'hour', duration: amount, days: 0, hours: amount, months: 0, day_part: '' };
}
export function formatLeaveTime(value) {
  if (!value) return '';
  if (value.unit === 'day') {
    const part = LEAVE_TIME_PARTS.find(item => item.value === value.part) || LEAVE_TIME_PARTS[2];
    return part.label;
  }
  const amount = Number(value.amount);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return Number(amount.toFixed(2)) + (value.unit === 'month' ? '个月' : '小时');
}
/* 请假记录 → 表格控件值。请假表里手写的记录没有 leave_time，按 duration_unit 反推：
   上午/下午直接对得上，day + day_part 的按作息表前后半段判断，剩下的一律算全天。 */
export function leaveTimeFromRecord(record, periods = DEFAULT_PERIODS) {
  if (!record) return null;
  const stored = normalizeLeaveTime(record.leave_time, periods);
  if (stored) return stored;
  const unit = record.duration_unit;
  if (unit === 'hour') {
    const amount = Number(record.hours ?? record.duration ?? 0);
    return amount > 0 ? { unit: 'hour', amount, part: 'full' } : null;
  }
  if (unit === 'month') {
    const amount = leaveMonthsOf(record);
    return amount > 0 ? { unit: 'month', amount, part: 'full' } : null;
  }
  if (unit === 'morning' || unit === 'afternoon') return { unit: 'day', amount: 0.5, part: unit };
  const parts = leaveDayParts(periods);
  const label = leaveDayPartLabel(record.day_part, periods);
  if (label && parts[0] && label === parts[0].label) return { unit: 'day', amount: 0.5, part: 'morning' };
  if (label && parts[1] && label === parts[1].label) return { unit: 'day', amount: 0.5, part: 'afternoon' };
  return { unit: 'day', amount: 1, part: 'full' };
}

export const SUMMARY_COUNT_FIELDS = [
  ['seatPresent', '坐班'], ['classes', '上课'], ['listens', '听课'], ['research', '教研'],
];

export function attendanceSummaryTotals(rows) {
  return {
    rows, expectedTeachers: rows.length,
    ...Object.fromEntries(SUMMARY_COUNT_FIELDS.map(([key]) => [key, rows.reduce((sum, row) => sum + row[key], 0)])),
    leavePeople: rows.filter(row => row.leaveDays > 0 || row.leaveHours > 0).length,
  };
}

export function attendanceSummaryMonthBounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('请选择有效月份');
  const [year, monthNumber] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { start: month + '-01', end: month + '-' + count, count };
}

export function summarizeAttendanceMonth({ month, grade, teachers, tables, leaveRecords }) {
  const { start, end, count } = attendanceSummaryMonthBounds(month);
  const dates = new Map();
  for (const table of tables) {
    const date = table.sheet_date;
    if (!date || date < start || date > end || table.grade !== grade || table.deleted_at) continue;
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(table);
  }
  const personKey = row => String(row.name || '').trim() + '\u0000' + String(row.subject || '').trim();
  const rosterIds = new Map(teachers.map(teacher => [personKey(teacher), teacher.id]));
  const keyOf = row => {
    const id = row.teacherId ?? rosterIds.get(personKey(row));
    return id == null ? personKey(row) : 'id:' + id;
  };
  const totals = new Map(teachers.map((teacher, index) => [keyOf(teacher), {
    serial: index + 1, teacherId: teacher.id, name: teacher.name, subject: teacher.subject || '',
    seatPresent: 0, classes: 0, listens: 0, research: 0, leaveDays: 0, leaveHours: 0,
  }]));
  const duration = (record, key) => Number(record[key]) || 0;
  for (let day = 1; day <= count; day++) {
    const date = month + '-' + String(day).padStart(2, '0');
    const list = dates.get(date) || [];
    const leaves = activeLeavesFor(leaveRecords, date, grade);
    if (!list.length && !leaves.length) continue;
    const slot = type => keeperForDailySlot(list, date, grade, type);
    const seat = slot('seat');
    const saved = seat?.meta?.workspace_results?.summary?.rows;
    const rows = saved || calculateDailySummary({
      teachers, date, leaveRecords: leaves, seatRows: seat?.rows || [],
      classRows: slot('class')?.rows || [], researchRows: slot('research')?.rows || [],
    }).rows;
    for (const row of rows) {
      const key = keyOf(row);
      if (!totals.has(key)) totals.set(key, {
        serial: totals.size + 1, teacherId: row.teacherId, name: row.name, subject: row.subject,
        seatPresent: 0, classes: 0, listens: 0, research: 0, leaveDays: 0, leaveHours: 0,
      });
      const total = totals.get(key);
      for (const [field] of SUMMARY_COUNT_FIELDS) total[field] += Number(row[field]) || 0;
      const ownLeaves = leaves.filter(leave => String(leave.name || leave.teacher || '').trim() === row.name
        && (!leave.subject || !row.subject || leave.subject === row.subject));
      for (const [field, unit] of [['leaveDays', 'days'], ['leaveHours', 'hours']]) {
        const full = ownLeaves.reduce((sum, leave) => sum + duration(leave, unit), 0);
        // The daily sheet displays the whole duration of overlapping leave records.
        // Count each recorded duration once across its calendar days, except a reviewed daily adjustment.
        total[field] += saved && Math.abs(duration(row, field) - full) > 1e-8
          ? duration(row, field)
          : ownLeaves.reduce((sum, leave) => {
            const first = leave.start_date || leave.from;
            const last = leave.end_date || leave.to || first;
            const days = (Date.parse(last) - Date.parse(first)) / 86400000 + 1;
            return sum + duration(leave, unit) / (days > 0 ? days : 1);
          }, 0);
      }
    }
  }
  return [...totals.values()].map(row => ({
    ...row, leaveDays: Number(row.leaveDays.toFixed(2)), leaveHours: Number(row.leaveHours.toFixed(2)),
  }));
}

export function updateAttendanceSummaryRow(row, values) {
  const next = { ...row };
  for (const [key, label] of SUMMARY_COUNT_FIELDS) {
    if (!(key in values)) continue;
    const value = String(values[key] ?? '').trim();
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(label + '次数须为非负整数');
    }
    next[key] = Number(value);
  }
  if ('leaveDuration' in values) {
    const value = String(values.leaveDuration ?? '').trim();
    const match = /^(?:(\d+(?:\.\d+)?)\s*天(?:\s*[/／]\s*)?)?\s*(?:(\d+(?:\.\d+)?)\s*小时)?$/.exec(value);
    if (!match || /[/／]$/.test(value) || (value && !match[1] && !match[2])) {
      throw new Error('请假时长请填写 0天、0.5天、2小时或 1天 / 2小时');
    }
    next.leaveDays = Number(match[1] || 0);
    next.leaveHours = Number(match[2] || 0);
    if (!Number.isFinite(next.leaveDays + next.leaveHours)) throw new Error('请假时长超出范围');
  }
  return next;
}

export function importAttendanceSummary(grid, rows) {
  const columns = [...SUMMARY_COUNT_FIELDS, ['leaveDuration', '请假时长']];
  const clean = cell => String(cell ?? '').trim();
  const headerIndex = grid.findIndex(line => line.map(clean).includes('姓名'));
  if (headerIndex < 0) throw new Error('找不到「姓名」列，请使用汇总表的导出文件');
  const header = grid[headerIndex].map(clean);
  const nameIndex = header.indexOf('姓名'), subjectIndex = header.indexOf('学科');
  const fields = columns.map(([key, label]) => [key, header.indexOf(label)]).filter(([, index]) => index >= 0);
  if (!fields.length) throw new Error('找不到可导入的统计列');
  const result = rows.slice(), seen = new Set();
  for (const [offset, line] of grid.slice(headerIndex + 1).entries()) {
    if (line.every(cell => !clean(cell)) || line.some(cell => clean(cell).startsWith('导出时间：'))) continue;
    const name = clean(line[nameIndex]), subject = clean(line[subjectIndex]);
    const matches = rows.map((row, index) => ({row, index})).filter(({row}) =>
      row.name === name && (!subject || row.subject === subject));
    const label = '第 ' + (headerIndex + offset + 2) + ' 行';
    if (matches.length !== 1) throw new Error(label + '无法唯一匹配教师，请核对姓名和学科');
    const [{row, index}] = matches;
    if (seen.has(index)) throw new Error(label + '教师重复，请核对导入文件');
    const values = Object.fromEntries(fields.filter(([, col]) => clean(line[col]) !== '').map(([key, col]) => [key, line[col]]));
    if (!Object.keys(values).length) continue;
    try { result[index] = updateAttendanceSummaryRow(row, values); }
    catch (error) { throw new Error(label + ' · ' + error.message); }
    seen.add(index);
  }
  if (!seen.size) throw new Error('没有可导入的统计记录');
  return { rows: result, count: seen.size };
}

/**
 * 导出网格由「三级标题 + 表头 + 数据」组成（用户 11-15 要求）：
 * 第一行一级标题（谁的哪张表），第二行日期星期 · 节次（起—止时段），
 * 第三行应到/坐班/上课/听课/教研/请假/未登记人数，之后才是表头与数据。
 * 表头是第一条多列的行，标题行都只有一格，据此定位，避免把标题当数据切走。
 */
export function splitAttendanceExportGrid(grid = []) {
  const rows = Array.isArray(grid) ? grid.filter(row => Array.isArray(row)) : [];
  const headerIndex = rows.findIndex(row => row.length > 1);
  const safeIndex = headerIndex < 0 ? Math.max(0, rows.length - 1) : headerIndex;
  return {
    headings: rows.slice(0, safeIndex).map(row => String(row[0] ?? '')),
    headers: rows[safeIndex] || [],
    rows: rows.slice(safeIndex + 1),
  };
}

/**
 * 导出网格分页：PNG 一张长图在手机/预览器里没法上下滑动，按固定行数切页，
 * 每页都带同一份表头，导出后逐页查看或打印。
 */
export function paginateExportGrid(grid, rowsPerPage = 18) {
  const { headers, rows: body } = splitAttendanceExportGrid(grid);
  const size = Math.max(1, Number(rowsPerPage) || 18);
  const pageCount = Math.max(1, Math.ceil(body.length / size));
  return Array.from({ length: pageCount }, (_, index) => ({
    index,
    pageCount,
    headers,
    rows: body.slice(index * size, (index + 1) * size),
  }));
}

const EXPORT_HEADERS = Object.freeze({
  roster: ['序号','归属部门','归属年级','姓名','学科','坐班','上课','听课','教研','请假','请假时间','备注'],
  seat: ['序号','归属部门','归属年级','姓名','学科','坐班','上课','听课','教研','请假','请假时间','备注'],
  class: ['序号','归属部门','归属年级','姓名','学科','班级','节次','上课时间','上课状态','听课教师','备注'],
  research: ['序号','归属部门','归属年级','姓名','学科','教研时间','地点','主持人','签到状态','备注'],
  leave: ['序号','归属部门','归属年级','姓名','学科','请假类型','开始日期','结束日期','时段','请假时长','备注'],
});

const exportRowData = row => row?.data && typeof row.data === 'object' ? row.data : {};
/* 「—」看不出是没登记还是导出丢了，统一写成「未登记」。
   用户 11-12 裁决：导出要让每位教师的状态都能看到，空白表格没有意义。 */
const exportStatusLabel = value => value === 'y' ? '✓' : value === 'n' ? '✗' : '未登记';
const exportName = row => String(row?.name || row?.teacher || '').trim();
/* 旧数据把时段存在 period，PRD 版存在 day_part（作息表钟点段），导出都要认。 */
const exportLeavePeriod = record => String(record?.period || record?.time_period || record?.part_of_day
  || record?.period_label || leaveDayPartLabel(record?.day_part) || '').trim();
const exportLeaveDuration = record => {
  const raw = Number(record?.duration) || 0;
  const days = Number(record?.days ?? (record?.duration_unit === 'hour' ? 0 : raw)) || 0;
  const hours = Number(record?.hours ?? (record?.duration_unit === 'hour' ? raw : 0)) || 0;
  if (days > 0 || hours > 0) return formatLeaveDuration({ days, hours });
  const period = exportLeavePeriod(record);
  if (['上午', '下午'].includes(period) || leaveDayParts().slice(0, 2).some(item => item.label === period)) return '0.5天';
  return '未填写';
};

/**
 * 四个页签的导出都以「当前导出范围内的全量教师名单」为准（用户 11-12 裁决，
 * 推翻了此前「只导出对应记录」的旧规则）：有记录的教师显示记录内容与状态，
 * 没有记录的教师也要出现，状态明确写「未登记 / 未请假」，不再留白。
 * 列头仍按页签分类，不做成统一的花名册式列。
 */
export function buildAttendanceExportGrid({
  type = 'seat', grade = '', date = '', endDate = date, period = 1, teachers = [],
  seatRows = [], classRows = [], researchRows = [], leaveRecords = [],
  teacherMeta = {}, resolvePeriodRange = () => [], includeUnlisted = true, worksheetEntries = null, summaryRows = null,
  summaryMonth = '',
} = {}) {
  const people = (Array.isArray(teachers) ? teachers : [])
    .filter(teacher => teacher && Number(teacher.active ?? 1) !== 0);
  const teacherByName = new Map(people.map(teacher => [String(teacher.name || '').trim(), teacher]));
  const departmentOf = teacher => {
    const meta = teacher ? (teacherMeta?.[String(teacher.id)] || {}) : {};
    return meta.department || meta.dept || teacher?.department || '高中部';
  };
  const gradeOf = (teacher, row) => teacher?.grade || row?.grade || grade;
  const periodLabel = value => Number(value) === 0 ? '全天' : '第' + Number(value) + '节';
  const rangeText = value => {
    const range = typeof resolvePeriodRange === 'function' ? resolvePeriodRange(Number(value)) : [];
    return Array.isArray(range) && range.filter(Boolean).length ? range.filter(Boolean).join('—') : '—';
  };
  /* 全天导出要同时算「全天登记」（__teacherGrid['0']）和第 1~9 节的分节登记：
     页面在全天模式下读的是 '0'，只遍历 1~9 会让导出全是「未登记」。 */
  const periodNumbers = Number(period) === 0
    ? [0, ...Array.from({ length: 9 }, (_, index) => index + 1)]
    : [Number(period)];
  /* 表内登记的请假按节次生效（用户 11-15 反馈）：导出某一节时只带这一节的请假，
     全天导出才汇总当天全部，避免第 1 节的请假被带到第 8 节。 */
  const scopedLeaveRecords = periodNumbers.length > 1 ? leaveRecords : leavesForPeriod(leaveRecords, period);
  /* 坐班表行内填写的请假/备注写进 __teacherGrid，导出优先取这些填写值；
     touched 记录该字段是否被显式填写过，填过后又清空按「无」处理。 */
  const gridCell = (teacher, key) => {
    let touched = false;
    for (const list of [seatRows, classRows, researchRows]) {
      const row = (Array.isArray(list) ? list : []).find(item =>
        !rowData(item).__deleted && matchesGridTeacher(item, teacher));
      if (!row) continue;
      const grid = rowData(row).__teacherGrid || {};
      for (const no of periodNumbers) {
        const record = grid[String(no)];
        if (!record || !Object.prototype.hasOwnProperty.call(record, key)) continue;
        touched = true;
        /* 请假时间是对象（{unit, amount, part} + 折算字段），不能 String() 成 [object Object] */
        if (key === 'leave_time') {
          const time = normalizeLeaveTime(record[key]);
          if (time) return { touched: true, value: time };
          continue;
        }
        const value = String(record[key] ?? '').trim();
        if (value) return { touched: true, value };
      }
    }
    return { touched, value: '' };
  };
  const baseTitle = type === 'roster' ? '花名册' : ({
    seat: '坐班表', class: '上课表', research: '教研表', leave: '请假表', summary: '汇总表',
  }[type] || '考勤表');
  /* 导出抬头要能独立看懂：谁的哪张表、哪一天星期几、哪一节、几点到几点（用户 11-15 要求）。 */
  const weekdayText = (() => {
    const matched = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!matched) return '';
    const day = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3])).getDay();
    return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][day] || '';
  })();
  /* 三级标题（用户 11-15 要求）：
     一级 = 谁的哪张表；二级 = 日期星期 · 节次（起—止时段）；
     三级 = 应到/坐班/上课/听课/教研/请假/未登记人数。
     导出时间不写进标题，由各导出通道画在右下角。 */
  /* 统一「年级在前、表名在后」：高一年级教师教研表 / 高一年级教师上课表…
     以前只给坐班表、花名册这么排，其余表是「教研表 · 高一年级」，
     同一批导出表抬头顺序不一致，打印出来看着像两套东西（用户 11-15 要求）。 */
  const titleHead = (grade || '全部年级') + '教师' + baseTitle;
  const summaryRange = type === 'summary' && summaryMonth ? attendanceSummaryMonthBounds(summaryMonth) : null;
  const datedTitle = date + (weekdayText ? ' ' + weekdayText : '');
  const subtitle = summaryRange ? '月汇总 · ' + summaryRange.start + ' 至 ' + summaryRange.end
    : type === 'summary' ? '日汇总 · ' + datedTitle
    : datedTitle + ' · ' + periodLabel(period) + '（' + rangeText(period) + '）';
  const heading = statsLine => [[titleHead], [subtitle], [statsLine]];

  if (worksheetEntries && (type === 'class' || type === 'research')) {
    const isClass = type === 'class';
    const count = key => worksheetEntries.filter(({ state }) => state[key] === 'y').length;
    const stats = isClass ? '上课 ' + count('class') + ' 人 · 听课 ' + count('listen') + ' 人'
      : '教研 ' + count('research') + ' 人';
    const headers = ['序号','归属部门','归属年级','姓名','学科',...(isClass?['上课','听课人']:['教研']),'备注'];
    const mark = value => value === 'y' || value === 'n' ? exportStatusLabel(value) : '';
    const rows = worksheetEntries.map(({teacher,state},index) => [
      index+1,departmentOf(teacher),gradeOf(teacher),teacher.name,teacher.subject||'',
      ...(isClass ? [mark(state.class),[mark(state.listen),...state.listeners].filter(Boolean).join(' ')]
        : [mark(state.research)]),state.remark,
    ]);
    return [...heading(stats),headers,...rows];
  }

  if (type === 'seat' || type === 'roster') {
    const activeLeaves = activeLeavesFor(scopedLeaveRecords, date);
    /* 导出表里同一人一次只能有一个状态（用户 11-15 裁决）：
       请假 > 上课 > 坐班 > 听课 > 教研，只给胜出的那一格打勾，其余留空。
       四类都没登记时，只在「坐班」格写「未登记」，避免整行空白看不出是漏登。 */
    const STATUS_PRIORITY = ['class', 'sit', 'listen', 'research'];
    const entries = people.map((teacher, index) => {
      const states = periodNumbers.map(currentPeriod => deriveRosterState(teacher, {
        seatRows, classRows, researchRows, leaveRecords, date, period: currentPeriod,
      }));
      const aggregate = key => {
        const values = states.map(state => key === 'listen'
          ? (state.listenStatus || (state.listen ? 'y' : 'u'))
          : key === 'research'
            ? (state.researchStatus || (state.research ? 'y' : 'u'))
            : (state[key] || 'u'));
        return values.includes('y') ? 'y' : values.includes('n') ? 'n' : 'u';
      };
      const name = String(teacher.name || '').trim();
      const leaves = activeLeaves.filter(item => {
        if (exportName(item) !== name) return false;
        const recordGrade = String(item.grade || teacher.grade || grade);
        return !grade || recordGrade === String(grade);
      });
      const leaveText = leaves.map(item => [
        item.type || '请假', exportLeavePeriod(item), exportLeaveDuration(item),
      ].filter(Boolean).join(' ')).join('；');
      const gridLeave = gridCell(teacher, 'leave');
      const gridLeaveTime = gridCell(teacher, 'leave_time');
      const gridRemark = gridCell(teacher, 'remark');
      const meta = teacherMeta?.[String(teacher.id)] || {};
      /* 行内填写的请假类型优先；没填过才回退到请假页记录。
         没填就留空，不再写「无」（用户 11-15 裁决：空白代表没有请假）。 */
      const leaveValue = gridLeave.value || (gridLeave.touched ? '' : leaveText);
      /* 请假时间：行内填的优先，没填过再用请假记录里的时长 */
      const leaveTimeText = leaves.map(item => formatLeaveTime(leaveTimeFromRecord(item))).filter(Boolean).join('；');
      const leaveTimeValue = formatLeaveTime(gridLeaveTime.value) || (gridLeaveTime.touched ? '' : leaveTimeText);
      const remarkValue = gridRemark.value || meta.remark || teacher.remark || teacher.note || '';
      const onLeave = !!leaveValue;
      const statusOf = {
        sit: aggregate('sit'), class: aggregate('class'),
        listen: aggregate('listen'), research: aggregate('research'),
      };
      const winner = onLeave ? '' : STATUS_PRIORITY.find(key => statusOf[key] === 'y' || statusOf[key] === 'n') || '';
      const cell = key => winner === key ? exportStatusLabel(statusOf[key]) : '';
      return {
        winner,
        onLeave,
        row: [
          index + 1, departmentOf(teacher), gradeOf(teacher), name, teacher.subject || '',
          winner || onLeave ? cell('sit') : '未登记',
          cell('class'), cell('listen'), cell('research'),
          leaveValue, leaveTimeValue, remarkValue,
        ],
      };
    });
    const rows = entries.map(entry => entry.row);
    const count = key => entries.filter(entry => entry.winner === key && entry.row[{ class: 6, sit: 5, listen: 7, research: 8 }[key]] === '✓').length;
    const leaveCount = rows.filter(row => row[9] !== '').length;
    /* 用户 11-19 需求：统计行不再展示「未登记 N 人」 */
    const statsLine = '坐班 ' + count('sit') + ' 人 · 上课 ' + count('class')
      + ' 人 · 听课 ' + count('listen') + ' 人 · 教研 ' + count('research') + ' 人'
      + ' · 请假 ' + leaveCount + ' 人';
    return [...heading(statsLine), EXPORT_HEADERS[type], ...rows];
  }

  if (type === 'class' || type === 'research') {
    /* 上课表 / 教研表导出与页面同一套口径（用户 11-15 反馈）：
       只导出本表显示的状态列，勾选取页面的跨表合并状态，以录入的为准。 */
    const activeLeaves = activeLeavesFor(scopedLeaveRecords, date);
    const ownRows = type === 'class' ? classRows : researchRows;
    const STATUS_PRIORITY = ['class', 'sit', 'listen', 'research'];
    const entries = people.map((teacher, index) => {
      const states = periodNumbers.map(currentPeriod => deriveRosterState(teacher, {
        seatRows, classRows, researchRows, leaveRecords, date, period: currentPeriod,
      }));
      const aggregate = key => {
        const values = states.map(state => key === 'listen'
          ? (state.listenStatus || (state.listen ? 'y' : 'u'))
          : key === 'research'
            ? (state.researchStatus || (state.research ? 'y' : 'u'))
            : (state[key] || 'u'));
        return values.includes('y') ? 'y' : values.includes('n') ? 'n' : 'u';
      };
      const name = String(teacher.name || '').trim();
      const leaves = activeLeaves.filter(item => {
        if (exportName(item) !== name) return false;
        const recordGrade = String(item.grade || teacher.grade || grade);
        return !grade || recordGrade === String(grade);
      });
      const gridLeave = gridCell(teacher, 'leave');
      const gridLeaveTime = gridCell(teacher, 'leave_time');
      const leaveValue = gridLeave.value || (gridLeave.touched ? ''
        : leaves.map(item => item.type || '请假').join('；'));
      const leaveTimeValue = formatLeaveTime(gridLeaveTime.value)
        || (gridLeaveTime.touched ? '' : leaves.map(item => formatLeaveTime(leaveTimeFromRecord(item))).filter(Boolean).join('；'));
      const onLeave = !!leaveValue;
      const statusOf = {
        sit: aggregate('sit'), class: aggregate('class'),
        listen: aggregate('listen'), research: aggregate('research'),
      };
      const winner = onLeave ? '' : STATUS_PRIORITY.find(key => statusOf[key] === 'y' || statusOf[key] === 'n') || '';
      const meta = teacherMeta?.[String(teacher.id)] || {};
      const ownRemark = deriveTableGridState(teacher, type, ownRows, {
        leaveRecords, date, period: periodNumbers[0],
      }).remark;
      const remarkValue = ownRemark || meta.remark || teacher.remark || teacher.note || '';
      return { winner, onLeave, statusOf, leaveValue, leaveTimeValue, teacher, remarkValue };
    });
    const count = key => entries.filter(entry => entry.winner === key && entry.statusOf[key] === 'y').length;
    const leaveCount = entries.filter(entry => entry.onLeave).length;
    const listenCount = count('listen');
    /* 用户 11-15 需求：子表只出对应状态的人，未登记人员不展示；
       听课/请假列有人才展示，统计数字也按需展示。 */
    const included = type === 'class'
      ? entries.filter(entry => entry.winner === 'class' || entry.winner === 'listen')
      : entries.filter(entry => entry.winner === 'research' || entry.onLeave);
    const showListen = type === 'class' && listenCount > 0;
    const showLeave = type === 'research' && leaveCount > 0;
    const rows = included.map((entry, index) => {
      const label = key => entry.winner === key ? exportStatusLabel(entry.statusOf[key]) : '';
      return [
        index + 1, departmentOf(entry.teacher), gradeOf(entry.teacher),
        String(entry.teacher.name || '').trim(), entry.teacher.subject || '',
        ...(type === 'class'
          ? [label('class'), ...(showListen ? [label('listen')] : [])]
          : [label('research'), ...(showLeave ? [entry.leaveValue, entry.leaveTimeValue] : [])]),
        entry.remarkValue,
      ];
    });
    const stats = type === 'class'
      ? ['上课 ' + count('class') + ' 人']
      : ['教研 ' + count('research') + ' 人'];
    if (showListen) stats.push('听课 ' + listenCount + ' 人');
    if (leaveCount > 0) stats.push('请假 ' + leaveCount + ' 人');
    const statsLine = stats.join(' · ');
    const headers = [
      '序号', '归属部门', '归属年级', '姓名', '学科',
      ...(type === 'class'
        ? ['上课', ...(showListen ? ['听课'] : [])]
        : ['教研', ...(showLeave ? ['请假', '请假时间'] : [])]),
      '备注',
    ];
    return [...heading(statsLine), headers, ...rows];
  }

  if (type === 'leave') {
    const teacherFor = record => people.find(teacher => String(teacher.name || '').trim() === exportName(record)
      && (!record.grade || teacher.grade === record.grade) && (!record.subject || teacher.subject === record.subject));
    const entries = leaveRecords.filter(record => {
      const start = String(record.start_date || record.from || '');
      const end = String(record.end_date || record.to || start);
      const recordGrade = String(record.grade || teacherFor(record)?.grade || '');
      return start && start <= endDate && end >= date && record.status !== '已撤销'
        && exportName(record) && (!grade || recordGrade === String(grade));
    }).sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || ''))
      || exportName(a).localeCompare(exportName(b), 'zh-CN'));
    const rows = entries.map((record, index) => {
      const name = exportName(record);
      const teacher = teacherFor(record);
      return [
        index + 1, teacher ? departmentOf(teacher) : (record.department || '高中部'),
        gradeOf(teacher, record), name, teacher?.subject || record.subject || '',
        record.type || '未填写', record.start_date || '', record.end_date || record.start_date || '',
        exportLeavePeriod(record) || '—', exportLeaveDuration(record),
        record.remark || '',
      ];
    });
    /* 用户 11-15 需求：请假表只统计请假人员，不再补未请假名单 */
    const numbered = rows.map((row, index) => [index + 1, ...row.slice(1)]);
    const statsLine = '请假 ' + entries.length + (endDate===date ? ' 人' : ' 条');
    return [...heading(statsLine), EXPORT_HEADERS.leave, ...numbered];
  }

  if (type === 'summary') {
    const summary = Array.isArray(summaryRows)
      ? attendanceSummaryTotals(summaryRows)
      : calculateDailySummary({ teachers: people, seatRows, classRows, researchRows, leaveRecords, date });
    /* 汇总行不一定带 teacherId（历史确认结果里没有这个字段），所以 id 优先、姓名兜底。 */
    const teacherById = new Map((Array.isArray(teachers) ? teachers : [])
      .filter(Boolean).map(teacher => [String(teacher.id), teacher]));
    const rowTeacher = row => teacherById.get(String(row.teacherId)) || teacherByName.get(String(row.name || '').trim());
    const rows = summary.rows.map((row, index) => [
      index + 1, departmentOf(rowTeacher(row)), gradeOf(rowTeacher(row), row),
      row.name, row.subject, row.seatPresent, row.classes, row.listens,
      row.research, formatLeaveDuration({ days: row.leaveDays, hours: row.leaveHours }),
    ]);
    /* 用户 11-15 需求：导出统一去掉「应到人数」 */
    const statsLine = '坐班 ' + summary.seatPresent
      + ' 次 · 上课 ' + summary.classes + ' 次 · 听课 ' + summary.listens
      + ' 人次 · 请假 ' + summary.leavePeople + ' 人';
    return [...heading(statsLine), ATTENDANCE_COLUMNS.summary, ...rows];
  }

  throw new Error('不支持的考勤导出类型：' + type);
}
