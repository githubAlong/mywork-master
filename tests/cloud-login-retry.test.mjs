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

test('过期 token 并发请求只刷新一次，避免单次 refresh_token 竞态把会话误清', async () => {
  const { adoptTokens, getWorkbenchSnapshot, SESSION_STORAGE_KEY } = await import('../js/cloud.js?refresh-dedup=' + Date.now());
  adoptTokens({
    access_token: 'expired-access',
    refresh_token: 'single-use-refresh-1',
    expires_in: -120,
    user: { id: '00000000-0000-0000-0000-000000000002', phone: '+8613000000002' },
  });
  let refreshCalls = 0;
  const usedRefresh = new Set();
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/auth/v1/token?grant_type=refresh_token')) {
      refreshCalls += 1;
      const { refresh_token } = JSON.parse(opts.body);
      if (usedRefresh.has(refresh_token)) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      usedRefresh.add(refresh_token);
      await new Promise((r) => setTimeout(r, 20));
      return Response.json({
        access_token: 'fresh-access-2',
        refresh_token: 'single-use-refresh-2',
        expires_in: 3600,
        user: { id: '00000000-0000-0000-0000-000000000002', phone: '+8613000000002' },
      });
    }
    return Response.json([]);
  };
  await Promise.all([getWorkbenchSnapshot(), getWorkbenchSnapshot()]);
  assert.equal(refreshCalls, 1);
  assert.ok(localStorage.getItem(SESSION_STORAGE_KEY));
});

test('续期遇到断网不擦除本地凭证且不误报请先登录；真 400/401 失效返回 401 触发重登', async () => {
  const cloud = await import('../js/cloud.js?refresh-401=' + Date.now());
  const { handle } = await import('../js/localapi.js');
  cloud.adoptTokens({
    access_token: 'expired-access',
    refresh_token: 'valid-refresh',
    expires_in: -120,
    user: { id: '00000000-0000-0000-0000-000000000003', phone: '+8613000000003' },
  });

  /* 场景1：纯网络不可达 —— 保留 refresh_token，不报“请先登录” */
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(
    () => cloud.getWorkbenchSnapshot(),
    (err) => err.code === 'CLOUD_UNREACHABLE' && !/请先登录/.test(err.message),
  );
  assert.ok(cloud.session(), '断网不能把本地凭证擦掉');

  /* 场景2：refresh_token 真失效（400）—— 清空凭证，localapi 原样透出 401，core.api 派发 wb:unauth 供前端跳回登录页 */
  const dispatched = [];
  const prevDispatch = window.dispatchEvent;
  window.dispatchEvent = (ev) => { dispatched.push(ev?.type); };
  try {
    const { api } = await import('../js/core.js');
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    await assert.rejects(
      () => api.get('/attendance', { grade: '高一', sheet_date: '2026-12-03' }),
      (err) => err.code === 401 && /登录已过期/.test(err.message),
    );
    assert.equal(cloud.session(), null);
    assert.ok(dispatched.includes('wb:signout'), '应派发 wb:signout');
    assert.ok(dispatched.includes('wb:unauth'), '应派发 wb:unauth 跳回登录框');
  } finally {
    window.dispatchEvent = prevDispatch;
  }
});
