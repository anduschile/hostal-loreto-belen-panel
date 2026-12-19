import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackendTransport, createPlaywrightHandler, TESTING_ENDPOINT } from '../scripts/web67a/backend-transport.mjs';

// Inert fixtures only. No actual credentials or network requests.
const env = { LB_WEB67A_TEST_AUTH_TOKEN: 'fixture-private-auth' };
const body = { turnstile_token: 'fixture-turnstile' };
const created = { reservation_id: 827, code: 'LB-827', hold_expires_at: '2026-12-22T00:00:00.000Z',
  check_in: '2026-12-20', check_out: '2026-12-22', room_type: 'doble',
  nightly_rate_clp: 108000, nights: 2, total_price_clp: 216000 };
const response = (data = created, status = 201) => new Response(JSON.stringify(data), { status });
const rejected = { message: 'WEB67A_TRANSPORT_REJECTED' };

test('default mode and missing credentials reject before any network', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return response(); };
  await assert.rejects(createBackendTransport({ env, fetchImpl })({ body }), rejected);
  await assert.rejects(createBackendTransport({ execute: true, env: {}, fetchImpl })({ body }), rejected);
  await assert.rejects(createBackendTransport({ execute: true, env: { ...env, PUBLIC_API_RESERVATION_REQUESTS_ENABLED: 'true' }, fetchImpl })({ body }), rejected);
  assert.equal(calls, 0);
});

test('only exact HTTPS testing host, endpoint and POST; no alternate destination', async () => {
  let calls = 0;
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => { calls++; return response(); } });
  for (const url of [
    'https://reservaslb.anduschile.com/api/public/reservation-requests',
    TESTING_ENDPOINT.replace('https:', 'http:'), TESTING_ENDPOINT + '?a=1', TESTING_ENDPOINT + '#a',
    TESTING_ENDPOINT + '/', TESTING_ENDPOINT.replace('.com/', '.com.evil.invalid/'),
    TESTING_ENDPOINT.replace('https://', 'https://user:pass@'),
    TESTING_ENDPOINT.replace('.com/', '.com:443/'), TESTING_ENDPOINT.replace('reservation-requests', 'availability'),
  ]) await assert.rejects(forward({ url, body }), rejected);
  await assert.rejects(forward({ method: 'GET', body }), rejected);
  assert.equal(calls, 0);
});

test('auth stays in external fetch; four-attempt budget includes retries and preserves contract', async () => {
  const calls = [];
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return response({ ...created, debug: 'must be removed' });
  } });
  for (let i = 0; i < 4; i++) assert.deepEqual(await forward({ body }), { status: 201, body: created });
  await assert.rejects(forward({ body }), rejected);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, TESTING_ENDPOINT);
  assert.equal(calls[0].init.headers['x-lb-test-auth'], env.LB_WEB67A_TEST_AUTH_TOKEN);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(JSON.parse(calls[0].init.body).turnstile_token, body.turnstile_token);
});

test('case 9 omits auth without changing commercial gate', async () => {
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async (_url, init) => {
    assert.equal(init.headers['x-lb-test-auth'], undefined);
    return response({ error: 'servicio_deshabilitado' }, 503);
  } });
  assert.deepEqual(await forward({ body, authorize: false }), { status: 503, body: { error: 'servicio_deshabilitado' } });
  assert.equal(env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED, undefined);
});

test('rejects redirects, unexpected URLs and fetch errors without reflecting secrets', async () => {
  for (const fetchImpl of [
    async () => new Response(null, { status: 307, headers: { location: 'https://production.invalid' } }),
    async () => { throw new Error(env.LB_WEB67A_TEST_AUTH_TOKEN); },
    async () => { const r = response(); Object.defineProperty(r, 'url', { value: 'https://production.invalid' }); return r; },
  ]) await assert.rejects(createBackendTransport({ execute: true, env, fetchImpl })({ body }), rejected);
});

test('request bounds and auth in payload rejected before network', async () => {
  let calls = 0;
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => { calls++; return response(); } });
  for (const input of ['x'.repeat(8001), '{', 'null', '[]', JSON.stringify({ notes: env.LB_WEB67A_TEST_AUTH_TOKEN })]) {
    await assert.rejects(forward({ body: input }), rejected);
  }
  assert.equal(calls, 0);
});

test('response bounds, malformed JSON, auth and Turnstile reflection are blocked', async () => {
  for (const data of [
    { ...created, debug: { token: env.LB_WEB67A_TEST_AUTH_TOKEN } },
    { ...created, debug: body.turnstile_token },
    { ...created, debug: 'x'.repeat(16001) },
    { error: env.LB_WEB67A_TEST_AUTH_TOKEN },
  ]) await assert.rejects(createBackendTransport({ execute: true, env, fetchImpl: async () => response(data) })({ body }), rejected);
  await assert.rejects(createBackendTransport({ execute: true, env, fetchImpl: async () => new Response('{') })({ body }), rejected);
});

test('rate_changed details and missing detail stay distinct; honeypot does not invent ID', async () => {
  for (const data of [{ error: 'rate_changed', nightly_rate_clp: 118000, nights: 2, total_price_clp: 236000 }, { error: 'rate_changed' }]) {
    const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => response(data, 409) });
    assert.deepEqual((await forward({ body })).body, data);
  }
  const honeypot = { code: 'LB-12345', check_in: '2026-12-20', check_out: '2026-12-22', room_type: 'doble', hold_expires_at: created.hold_expires_at };
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => response(honeypot) });
  assert.deepEqual((await forward({ body })).body, honeypot);
});

test('Playwright browser side never receives auth or upstream headers', async () => {
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => response(created) });
  let fulfilled;
  await createPlaywrightHandler(forward)({
    request: () => ({ url: () => TESTING_ENDPOINT, method: () => 'POST', postData: () => JSON.stringify(body), headers: () => ({}) }),
    fulfill: async value => { fulfilled = value; }, abort: async () => assert.fail('unexpected abort'),
  });
  assert.deepEqual(JSON.parse(fulfilled.body), created);
  assert.equal(fulfilled.headers, undefined);
  assert.ok(!JSON.stringify(fulfilled).includes(env.LB_WEB67A_TEST_AUTH_TOKEN));
});

test('Playwright aborts production destination and browser auth; never continues request', async () => {
  let calls = 0;
  const forward = createBackendTransport({ execute: true, env, fetchImpl: async () => { calls++; return response(); } });
  for (const [url, headers] of [['https://production.invalid/api/public/reservation-requests', {}], [TESTING_ENDPOINT, { 'x-lb-test-auth': 'forbidden' }]]) {
    let aborted = false;
    await assert.rejects(createPlaywrightHandler(forward)({
      request: () => ({ url: () => url, method: () => 'POST', postData: () => JSON.stringify(body), headers: () => headers }),
      fulfill: async () => assert.fail('unexpected fulfillment'), abort: async () => { aborted = true; },
    }), rejected);
    assert.ok(aborted);
  }
  assert.equal(calls, 0);
});
