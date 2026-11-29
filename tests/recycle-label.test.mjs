import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RECYCLE_KIND_LABEL, recycleKindLabel, recycleKindSummary } from '../js/recycle-label.mjs';

const recycleSource = await readFile(new URL('../js/recycle.js', import.meta.url), 'utf8');

test('清空确认框里的类型用中文，不露英文 entity', () => {
  const rows = [
    { entity: 'selfstudy_tasks', title: '今日自习任务', location: '未知位置' },
    { entity: 'misconduct_records', title: '上课有人睡觉', location: '小助手 → 违纪' },
    { entity: 'bulletin_records', title: '留言测试', location: '小助手 → 留言板' },
  ];
  assert.equal(recycleKindLabel(rows[0]), '自习任务');
  assert.equal(recycleKindLabel(rows[1]), '违纪');
  assert.equal(recycleKindLabel(rows[2]), '留言板');
  for (const r of rows) {
    assert.doesNotMatch(recycleKindLabel(r), /^[a-z_]+$/);
  }
});

test('未知实体也不会退回英文原码', () => {
  assert.equal(recycleKindLabel({ entity: 'brand_new_table', location: '' }), '其他内容');
  assert.equal(recycleKindLabel({ entity: '', location: '未知位置' }), '其他内容');
});

test('批量汇总按类型给出人话统计', () => {
  const rows = [
    { entity: 'bulletin_records', location: '小助手 → 留言板' },
    { entity: 'bulletin_records', location: '小助手 → 留言板' },
    { entity: 'bulletin_records', location: '小助手 → 留言板' },
    { entity: 'misconduct_records', location: '小助手 → 违纪' },
    { entity: 'misconduct_records', location: '小助手 → 违纪' },
    { entity: 'selfstudy_tasks', location: '未知位置' },
  ];
  assert.equal(recycleKindSummary(rows), '留言板 3 项、违纪 2 项、自习任务 1 项');
});

test('所有后端实体都有中文映射', () => {
  const entities = [
    'items', 'todos', 'class_records', 'courses', 'periods', 'invigilations', 'trips',
    'trip_items', 'materials', 'attachments', 'homework', 'attendance_tables', 'attendance_rows',
    'teachers', 'students', 'categories', 'punishments', 'exceptions', 'reminders', 'rosters',
    'punish_records', 'misconduct_records', 'bulletin_records', 'lessons', 'selfstudy_tasks',
    'preps', 'studies', 'notes', 'students_att',
  ];
  for (const e of entities) {
    assert.ok(RECYCLE_KIND_LABEL[e], `${e} 缺少中文名`);
    assert.doesNotMatch(RECYCLE_KIND_LABEL[e], /^[a-z_]+$/, `${e} 中文名仍是英文`);
  }
});

test('清空确认框确实接上了新的翻译函数', () => {
  assert.match(recycleSource, /recycleKindLabel\(x\)/);
  assert.match(recycleSource, /recycleKindSummary\(rows\)/);
  assert.match(recycleSource, /rec-cfm-lead/);
  assert.doesNotMatch(recycleSource, /rec-cfm-row[^]{0,200}LABEL\[x\.entity\]/);
});

test('确认弹窗按富文本渲染清单，但默认仍然转义', async () => {
  const coreSource = await readFile(new URL('../js/core.js', import.meta.url), 'utf8');
  assert.match(coreSource, /confirmDialog\(text,\s*\{[^}]*html = false/);
  assert.match(coreSource, /html \? text : esc\(text\)/);
  assert.match(recycleSource, /okText: '永久删除', html: true/);
});

test('清空确认框的「还有 N 项」可展开查看全部，再收起', () => {
  assert.match(recycleSource, /data-a="more"/);
  assert.match(recycleSource, /class="rec-cfm-rest"/);
  assert.match(recycleSource, /onMount: \(box\) =>/);
  assert.match(recycleSource, /rest\.hidden = !open/);
  assert.match(recycleSource, /btn\.textContent = open \? '收起'/);
});

test('弹窗打开时锁住背景滚动，关闭后恢复原位', async () => {
  const coreSource = await readFile(new URL('../js/core.js', import.meta.url), 'utf8');
  const cssSource = await readFile(new URL('../css/app.css', import.meta.url), 'utf8');
  assert.match(coreSource, /function lockPageScroll\(\)/);
  assert.match(coreSource, /function unlockPageScroll\(\)/);
  assert.match(coreSource, /document\.body\.appendChild\(wrap\);\s*lockPageScroll\(\);/);
  assert.match(coreSource, /closed = true;\s*unlockPageScroll\(\);/);
  assert.match(coreSource, /sheetScrollLock\+\+ > 0/);
  assert.match(cssSource, /body\.sheet-open \{ position: fixed/);
  assert.match(cssSource, /\.sheet-mask \{[^}]*overscroll-behavior: contain/);
  assert.match(cssSource, /\.rec-cfm \{[^}]*overscroll-behavior: contain/);
});
