import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser, MemoryStorage } from './test-browser.mjs';

installBrowser({ href: 'https://githubalong.github.io/mywork-master/app.html' });

const okResponse = () => Response.json({
  access_token: 'token-only-for-test',
  refresh_token: 'refresh-only-for-test',
  expires_in: 3600,
  user: { id: '00000000-0000-0000-0000-000000000001', phone: '+8613000000000' },
});

/* 带真实配额校验的 storage：写入后总量超过 limit 就抛 QuotaExceededError，
   删除键会释放占用 —— 这样能精确模拟「存储满 → 清理备份 → 再写成功」。 */
function quotaStorage(limit, initial = {}) {
  const s = new MemoryStorage();
  let used = 0;
  const set = s.setItem.bind(s);
  const del = s.removeItem.bind(s);
  for (const [k, v] of Object.entries(initial)) { set(k, v); used += v.length; }
  s.setItem = (k, v) => {
    const val = String(v);
    const prev = s.getItem(k);
    const prevLen = prev == null ? 0 : prev.length;
    if (used - prevLen + val.length > limit) {
      const e = new Error(`Failed to execute 'setItem' on 'Storage': Setting the value of '${k}' exceeded the quota.`);
      e.name = 'QuotaExceededError';
      throw e;
    }
    used = used - prevLen + val.length;
    set(k, val);
  };
  s.removeItem = (k) => {
    const prev = s.getItem(k);
    if (prev != null) used -= prev.length;
    del(k);
  };
  return s;
}

test('本地存储满但有旧库备份时，自动清理后登录成功', async () => {
  const storage = quotaStorage(5100, {
    wb_before_db_switch_uid_2026: 'x'.repeat(5000),
  });
  globalThis.localStorage = storage;
  globalThis.fetch = async () => okResponse();
  const { loginPhone } = await import('../js/cloud.js?storage-full=' + Date.now());
  const session = await loginPhone('13000000000', 'password-for-test');
  assert.equal(session.uid, '00000000-0000-0000-0000-000000000001');
  assert.equal(storage.getItem('wb_before_db_switch_uid_2026'), null, '旧库备份应被清掉腾空间');
  assert.ok(storage.getItem('wb_supa_tok'), '登录凭据应写入成功');
});

test('存储满且无备份可清时，给中文指引而不是浏览器英文原文', async () => {
  const storage = quotaStorage(500, { wb_static_db_v1: 'y'.repeat(500) });
  globalThis.localStorage = storage;
  globalThis.fetch = async () => okResponse();
  const { loginPhone } = await import('../js/cloud.js?storage-nospace=' + Date.now());
  await assert.rejects(
    () => loginPhone('13000000000', 'password-for-test'),
    (error) => {
      assert.match(error.message, /存储空间已满.*数据导出与备份/);
      assert.doesNotMatch(error.message, /Failed to execute|exceeded the quota/);
      assert.equal(error.code, 'WB_STORAGE_FULL');
      return true;
    },
  );
});
