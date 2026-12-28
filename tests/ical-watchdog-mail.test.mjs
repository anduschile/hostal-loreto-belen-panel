import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { observeAndNotify, MAIL_POLICY, report } from '../scripts/ical-watchdog-mail.mjs';
import { POLICY } from '../scripts/ical-automation.mjs';

const sha = 'a'.repeat(40);
const env = {
  GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: POLICY.repository, GITHUB_REF: POLICY.ref,
  GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '12345',
  GITHUB_SHA: sha, ICAL_OPERATION: 'alert-test', ICAL_AUTOMATION_MODE: 'maintenance',
  GH_READ_TOKEN: 'fake-github-local-only',
  ICAL_WATCHDOG_MAIL_APPROVED_SHA: sha, ICAL_WATCHDOG_MAIL_ENABLED: 'true',
  ICAL_WATCHDOG_RESEND_API_KEY: 'fake-local-only', ICAL_WATCHDOG_MAIL_TO: 'destinatario@example.org',
};
const accepted = () => Response.json({ id: '00000000-0000-0000-0000-000000000001' });
const noGithub = async () => assert.fail('unexpected GitHub access');

test('synthetic alert: one fixed recipient, sender, endpoint; no CC/BCC/guest imports or PANEL call', async () => {
  const calls = [];
  const result = await observeAndNotify({ env: { ...env, EMAIL_TO: 'third@example.org', CC: 'third@example.org' },
    githubFetch: noGithub, mailFetch: async (...args) => { calls.push(args); return accepted(); } });
  assert.equal(result.observation.state, 'alert-test');
  assert.equal(result.delivery, 'accepted');
  assert.equal(result.noPost, true);
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, MAIL_POLICY.endpoint);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['Idempotency-Key'], 'ical-watchdog-12345');
  assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(), ['from', 'subject', 'text', 'to']);
  assert.deepEqual(JSON.parse(options.body).to, ['destinatario@example.org']);
  assert.equal(JSON.parse(options.body).from, MAIL_POLICY.from);
  assert.match(JSON.parse(options.body).subject, /^PRUEBA/);
});

test('inspect, maintenance and paused never mail or access external transports', async () => {
  for (const variant of [
    { ICAL_OPERATION: 'inspect' },
    { ICAL_OPERATION: 'check' },
    { ICAL_OPERATION: 'check', ICAL_AUTOMATION_MODE: 'paused' },
  ]) {
    const result = await observeAndNotify({ env: { ...env, ...variant }, githubFetch: noGithub, mailFetch: noGithub });
    assert.equal(result.delivery, 'not-needed');
  }
});

test('mail disabled by default or unapproved SHA: zero mail calls', async () => {
  for (const variant of [
    { ICAL_WATCHDOG_MAIL_ENABLED: undefined }, { ICAL_WATCHDOG_MAIL_ENABLED: 'false' },
    { ICAL_WATCHDOG_MAIL_APPROVED_SHA: undefined }, { ICAL_WATCHDOG_MAIL_APPROVED_SHA: 'b'.repeat(40) },
    { GITHUB_RUN_ID: 'invalid' }, { GITHUB_SHA: 'invalid' },
  ]) {
    const result = await observeAndNotify({ env: { ...env, ...variant }, githubFetch: noGithub, mailFetch: noGithub });
    assert.equal(result.delivery, 'blocked');
  }
});

test('foreign repository/branch/event, reruns and local contexts cannot send', async () => {
  for (const variant of [
    { GITHUB_REPOSITORY: 'other/repo' }, { GITHUB_REF: 'refs/heads/testing' },
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_ACTIONS: 'false' },
  ]) {
    const result = await observeAndNotify({ env: { ...env, ...variant }, githubFetch: noGithub, mailFetch: noGithub });
    assert.equal(result.observation.state, 'blocked');
    assert.equal(result.delivery, 'not-needed');
  }
});

test('missing credential is explicit, never mocked as delivery', async () => {
  const result = await observeAndNotify({ env: { ...env, ICAL_WATCHDOG_RESEND_API_KEY: '' }, mailFetch: noGithub });
  assert.equal(result.delivery, 'not-configured');
  for (const to of ['', 'sin-arroba', 'a@example.org,b@example.org', 'X <a@example.org>'])
    assert.equal((await observeAndNotify({ env: { ...env, ICAL_WATCHDOG_MAIL_TO: to }, mailFetch: noGithub })).delivery, 'not-configured');
});
test('reserva por clasificar: aviso al aparecer, recordatorio diario y nunca datos de la reserva', async () => {
  const run = async (marker, clock) => {
    const now = Date.parse(clock), iso = ms => new Date(now - ms).toISOString(), mails = [];
    const job = { name: POLICY.invocationJob, status: 'completed', conclusion: 'success', steps: [{ name: POLICY.attemptStep, conclusion: 'success' },
      { name: POLICY.effectiveStep, conclusion: 'success', completed_at: iso(900_000) }, { name: marker, conclusion: 'success' }] };
    const base = { head_sha: sha, head_branch: 'master', event: 'workflow_dispatch', run_attempt: 1 };
    const bodies = [['/actions/workflows/ical-sync.yml', { state: 'active' }], ['/git/ref/heads/master', { object: { sha } }],
      ['/actions/runs/12345', { ...base, id: 12345, path: '.github/workflows/ical-watchdog.yml', created_at: iso(1000) }],
      ['/jobs?filter=latest&per_page=100', { total_count: 1, jobs: [job] }],
      ['per_page=100', { total_count: 1, workflow_runs: [{ ...base, id: 7, path: '.github/workflows/ical-sync.yml', created_at: iso(960_000), status: 'completed', conclusion: 'success' }] }]];
    const result = await observeAndNotify({ now, env: { ...env, ICAL_OPERATION: 'check', ICAL_AUTOMATION_MODE: 'enabled', ICAL_AUTOMATION_APPROVED_SHA: sha, ICAL_AUTOMATION_ARMED_AT: iso(3_600_000) },
      githubFetch: async url => Response.json(bodies.find(([end]) => url.endsWith(end))[1]), mailFetch: async (_u, o) => { mails.push(o); return accepted(); } });
    assert.equal(result.observation.state, 'healthy'); return mails;
  };
  const [mail] = await run(POLICY.reviewNewStep, '2026-12-20T18:22:00Z');
  assert.match(JSON.parse(mail.body).subject, /^AVISO/); assert.equal(mail.headers['Idempotency-Key'], 'ical-review-7-2026-12-20');
  assert.equal((await run(POLICY.reviewPendingStep, '2026-12-20T12:22:00Z')).length, 1);
  for (const [m, t] of [[POLICY.reviewPendingStep, '2026-12-20T12:52:00Z'], [POLICY.reviewPendingStep, '2026-12-20T18:22:00Z'], ['otro', '2026-12-20T12:22:00Z']]) assert.equal((await run(m, t)).length, 0);
});

test('provider failures, malformed/large bodies and ambiguity do not retry or expose raw data', async () => {
  for (const respond of [
    () => new Response('private-provider-detail', { status: 401 }),
    () => new Response('', { status: 429 }), () => new Response('', { status: 500 }),
    () => new Response('redirect', { status: 302 }), () => new Response('invalid-json'),
    () => Response.json({ id: 'bad-id' }), () => new Response('x'.repeat(4097)),
    () => { throw new Error('fake-secret-and-private-feed'); },
  ]) {
    let calls = 0;
    const result = await observeAndNotify({ env, mailFetch: async () => { calls++; return respond(); } });
    assert.equal(result.delivery, 'unconfirmed');
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(result), /fake-secret|private-provider|private-feed/);
  }
});

test('real observer rejection uses explicit mail and preserves incident truth', async () => {
  let calls = 0;
  const result = await observeAndNotify({ env: { ...env, ICAL_OPERATION: 'check', ICAL_AUTOMATION_MODE: 'invalid' },
    githubFetch: noGithub, mailFetch: async () => { calls++; return accepted(); } });
  assert.equal(result.observation.state, 'rejected');
  assert.equal(result.observation.reason, 'invalid-mode');
  assert.equal(result.delivery, 'accepted');
  assert.equal(calls, 1);
});

test('stale/no-effective-success observer path: only GitHub GET then single mail POST', async () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const activeEnv = { ...env, ICAL_OPERATION: 'check', ICAL_AUTOMATION_MODE: 'enabled',
    ICAL_AUTOMATION_APPROVED_SHA: sha, ICAL_AUTOMATION_ARMED_AT: '2026-12-20T10:00:00Z' };
  let mails = 0;
  const githubFetch = async (url, options) => {
    assert.ok(url.startsWith(`https://api.github.com/repos/${POLICY.repository}/`));
    assert.equal(options.method, 'GET');
    if (url.endsWith('/actions/workflows/ical-sync.yml')) return Response.json({ state: 'active' });
    if (url.endsWith('/git/ref/heads/master')) return Response.json({ object: { sha } });
    if (url.endsWith('/actions/runs/12345')) return Response.json({ id: 12345, head_sha: sha, head_branch: 'master',
      event: 'workflow_dispatch', run_attempt: 1, path: '.github/workflows/ical-watchdog.yml', created_at: '2026-12-20T11:59:00Z' });
    if (url.includes('/runs?')) return Response.json({ workflow_runs: [], total_count: 0 });
    assert.fail(url);
  };
  const result = await observeAndNotify({ env: activeEnv, now, githubFetch,
    mailFetch: async (url) => { assert.equal(url, MAIL_POLICY.endpoint); mails++; return accepted(); } });
  assert.equal(result.observation.reason, 'no-effective-success');
  assert.equal(result.delivery, 'accepted');
  assert.equal(mails, 1);
});

test('report makes observation and delivery visible without effective sync marker', () => {
  const writes = [], logs = [];
  report({ observation: { state: 'rejected', reason: 'internal-error' }, delivery: 'unconfirmed' },
    { GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' }, (path, value) => writes.push([path, value]), value => logs.push(value));
  assert.match(writes[0][1], /delivery=unconfirmed/);
  assert.match(writes[0][1], /effective=false/);
  assert.match(writes[1][1], /no acredita salud ni entrega/);
  assert.equal(logs.length, 1);
});

test('CLI default/local execution succeeds without native failure broadcast or network', () => {
  const child = spawnSync(process.execPath, ['scripts/ical-watchdog-mail.mjs'], {
    cwd: new URL('..', import.meta.url), env: {}, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(child.status, 0);
  assert.equal(JSON.parse(child.stdout).delivery, 'not-needed');
});

test('workflow connects only the dedicated wrapper and scoped mail secret', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ical-watchdog.yml', import.meta.url), 'utf8');
  assert.match(workflow, /continue-on-error: true/);
  assert.match(workflow, /environment: ical-watchdog-mail/);
  assert.match(workflow, /run: node scripts\/ical-watchdog-mail.mjs/);
  for (const f of ['../scripts/ical-watchdog-mail.mjs', '../.github/workflows/ical-watchdog.yml'])
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /@gmail\.com/, 'repositorio público: sin direcciones personales');
  assert.doesNotMatch(workflow, /ICAL_CRON_TOKEN|ICAL_CRON_URL|SUPABASE|run: node scripts\/ical-automation.mjs watchdog/);
});
