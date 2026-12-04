import test from 'node:test';
import assert from 'node:assert/strict';
import { ROSTER_PHONE_BY_NAME, lookupRosterPhone, applyDefaultRosterPhones } from '../js/roster-phones.mjs';

test('教职工通讯录手机号匹配：兼容姓名空格与纸表异形字，通讯录没有的返回空串', () => {
  assert.equal(Object.keys(ROSTER_PHONE_BY_NAME).length, 201);
  assert.equal(lookupRosterPhone({ name: '毕晓鸿', subject: '语文', grade: '高二' }), '17771250510');
  assert.equal(lookupRosterPhone({ name: '秦媛媛', subject: '语文', grade: '高二' }), '18871835508');
  assert.equal(lookupRosterPhone({ name: '余   智', subject: '数学', grade: '高二' }), '13797236641');
  assert.equal(lookupRosterPhone({ name: '骆约翰', subject: '英语', grade: '高一' }), '13296641139');
  assert.equal(lookupRosterPhone({ name: '朱赐诏', subject: '数学', grade: '高一' }), '19207085215');
  assert.equal(lookupRosterPhone({ name: '李洪钰', subject: '语文', grade: '高三' }), '15587474924');
  assert.equal(lookupRosterPhone({ name: '李洪钰', subject: '语文', grade: '行政' }), '15587471924');
  assert.equal(lookupRosterPhone({ name: '曾大程', subject: '物理', grade: '高一' }), '');
});

test('applyDefaultRosterPhones：只回填花名册已有且未填手机号的教师，保留手填值且不新增人员', () => {
  const roster = [
    { id: 1, name: '毕晓鸿', subject: '语文', grade: '高二' },
    { id: 2, name: '姚蔼纹', subject: '语文', grade: '高二' },
    { id: 3, name: '曾大程', subject: '物理', grade: '高一' },
    { id: 4, name: '向琼', subject: '语文', grade: '高二', deleted_at: '2026-12-01T00:00:00Z' },
  ];
  const existing = {
    1: { phone: '17771250510', remark: '组长' },
    2: { phone: '', hireDate: '2025-09-01' },
  };
  const { teacherMeta, changed, filledCount } = applyDefaultRosterPhones(roster, existing);
  assert.equal(changed, true);
  assert.equal(filledCount, 1);
  assert.deepEqual(teacherMeta['1'], { phone: '17771250510', remark: '组长' });
  assert.deepEqual(teacherMeta['2'], { phone: '13597770369', hireDate: '2025-09-01' });
  assert.equal(teacherMeta['3'], undefined);
  assert.equal(teacherMeta['4'], undefined);
});
