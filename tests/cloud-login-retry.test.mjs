import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser } from './test-browser.mjs';

installBrowser({ href: 'https://githubalong.github.io/mywork-master/app.html' });

const okResponse = () => Response.json({
  access_token: 'token-only-for-test',
  refresh_token: 'refresh-only-for-test',
  expires_in: 3600,
  user: { id: '00000000-0000-0000-0000-000000000001', phone: '+8613000000000' },
});

test('登录请求网络抖动一次会自动重试，老师无需重新点登录', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('Failed to fetch');
    return okResponse();
  };
  const { loginPhone } = await import('../js/cloud.js?login-retry=' + Date.now());
  const s = await loginPhone('13000000000', 'password-for-test');
  assert.equal(s.uid, '00000000-0000-0000-0000-000000000001');
  assert.equal(calls, 2);
});

test('连续两次都连不上时给人话报错，不把英文 Failed to fetch 抛给老师', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new TypeError('Failed to fetch'); };
  const { loginPhone } = await import('../js/cloud.js?login-fail=' + Date.now());
  await assert.rejects(
    () => loginPhone('13000000000', 'password-for-test'),
    (error) => {
      assert.match(error.message, /连不上云端登录服务|离线状态/);
      assert.doesNotMatch(error.message, /Failed to fetch/);
      return true;
    },
  );
  assert.equal(calls, 2);
});
