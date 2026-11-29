/* 回收站的类型名统一翻成人话。
   以前确认弹窗里直接写 entity（selfstudy_tasks / misconduct_records / bulletin_records），
   老师看不懂；这里统一成「自习任务 / 违纪 / 留言板」这类日常说法。 */

export const RECYCLE_KIND_LABEL = {
  items: '事项/任务', todos: '便签', class_records: '上课记录', invigilations: '监考', trips: '出差',
  trip_items: '出差发票', materials: '课件', notes: '笔记', homework: '作业',
  studies: '学习记录', courses: '课程', periods: '节次', categories: '分类',
  students: '学生', teachers: '教师', attendance_tables: '考勤表', attendance_rows: '考勤人员',
  punishments: '惩罚任务', exceptions: '课表调整', reminders: '提醒', attachments: '附件',
  lessons: '课程安排', selfstudy_tasks: '自习任务', preps: '备课', rosters: '点名名单',
  students_att: '考勤学生', punish_records: '惩罚记录',
  misconduct_records: '违纪', bulletin_records: '留言板',
};

/* 优先用后端给的中文路径（「小助手 → 违纪」→「违纪」），没路径再退回实体名映射。 */
export function recycleKindLabel(row = {}) {
  const at = String(row.location || '');
  const tail = at.split('→').map((s) => s.trim()).filter(Boolean).pop();
  if (tail && tail !== '未知位置') return tail;
  return RECYCLE_KIND_LABEL[row.entity] || '其他内容';
}

/* 确认弹窗顶部的分类汇总：违纪 4 项、留言板 3 项、自习任务 1 项 */
export function recycleKindSummary(rows = []) {
  const counts = new Map();
  for (const row of rows) {
    const kind = recycleKindLabel(row);
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .map(([kind, n]) => `${kind} ${n} 项`)
    .join('、');
}
