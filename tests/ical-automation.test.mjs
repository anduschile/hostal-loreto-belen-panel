import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { POLICY, authorizedScope, evaluate, validateSyncResponse, safeFailure, emit, exitCode } from '../scripts/ical-automation.mjs';

// Entire suite is offline. No process credentials or production transports used.
const originalFetch = globalThis.fetch;
before(() => { globalThis.fetch = () => { throw new Error('NETWORK FORBIDDEN IN OFFLINE TESTS'); }; });
after(() => { globalThis.fetch = originalFetch; });
const NOW = Date.parse('2026-12-15T16:00:00Z');
const iso = ms => new Date(ms).toISOString();
const SHA = '1'.repeat(40);
const env = (extra = {}) => ({
  GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: POLICY.repository, GITHUB_REF: POLICY.ref,
  GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA,
  ICAL_AUTOMATION_MODE: 'enabled', ICAL_AUTOMATION_APPROVED_SHA: SHA,
  ICAL_AUTOMATION_ARMED_AT: iso(NOW - 30 * 60_000), GH_READ_TOKEN: 'SYNTHETIC-GITHUB-NOT-A-CREDENTIAL',
  ICAL_CRON_URL: POLICY.endpoint, ICAL_CRON_TOKEN: 'a'.repeat(64), ...extra,
});
const good = () => ({ ok: true, synced: 1, scope: { room_id: 31, channels: 'booking' }, results: [{
  calendar_id: POLICY.calendarId, status: 'ok', counts: {
    inserted: 0, updated: 0, cancelled: 0, revived: 0, unchanged: 4,
    skipped_manual: 0, skipped_past: 0, conflicts: 0, pending_review: 0, held_empty_feed: false,
  },
}] });
function historyRun(extra = {}) {
  return { id: 99, head_sha: SHA, head_branch: 'master', event: 'schedule', run_attempt: 1,
    path: '.github/workflows/ical-sync.yml', created_at: iso(NOW - 10 * 60_000),
    status: 'completed', conclusion: 'success', ...extra };
}
function invocationJob(extra = {}) {
  return { name: POLICY.invocationJob, status: 'completed', conclusion: 'success',
    steps: [{ name: POLICY.attemptStep, conclusion: 'success' },
      { name: POLICY.effectiveStep, conclusion: 'success', completed_at: iso(NOW - 8 * 60_000) }], ...extra };
}
function fixture(options = {}) {
  const state = { api: [], post: [], workflowReads: 0 };
  const kind = options.kind || 'sync';
  const variables = env(options.env);
  const githubFetch = async (url, request) => {
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.equal(new URL(url).origin, 'https://api.github.com');
    state.api.push(url);
    if (options.githubError) throw new Error('PRIVATE URL AND TOKEN MUST NOT BE PRINTED');
    const path = url.split(`/repos/${POLICY.repository}`)[1];
    let body;
    if (path === '/actions/workflows/ical-sync.yml') {
      state.workflowReads++;
      body = { state: options.pauseBeforePost && state.workflowReads > 1 ? 'disabled_manually' : (options.workflowState || 'active') };
    } else if (path === '/git/ref/heads/master') {
      body = { object: { sha: options.head || SHA } };
    } else if (path === '/actions/runs/100') {
      body = { id: 100, head_sha: SHA, head_branch: 'master', event: variables.GITHUB_EVENT_NAME,
        run_attempt: 1, path: `.github/workflows/${kind === 'watchdog' ? 'ical-watchdog.yml' : 'ical-sync.yml'}`,
        created_at: iso(NOW - 60_000), ...options.self };
    } else if (path === '/actions/workflows/ical-sync.yml/runs?branch=master&per_page=100') {
      body = options.history || { total_count: 0, workflow_runs: [] };
    } else if (/^\/actions\/runs\/\d+\/jobs\?filter=latest&per_page=100$/.test(path)) {
      const id = Number(path.split('/')[3]);
      body = options.jobsByRun?.[id] || options.jobs || { total_count: 1, jobs: [invocationJob()] };
    } else {
      assert.fail(`Unexpected synthetic GitHub path: ${path}`);
    }
    return Response.json(body);
  };
  const productionFetch = async (url, request) => {
    assert.equal(url, POLICY.endpoint);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.Authorization, `Bearer ${variables.ICAL_CRON_TOKEN}`);
    state.post.push({ url, method: request.method, body: JSON.parse(request.body) });
    if (options.networkError) throw new Error('SENSITIVE-TRANSPORT-DETAIL');
    if (options.raw !== undefined) return new Response(options.raw, { status: options.http || 200,
      headers: { 'content-type': options.contentType || 'application/json' } });
    return Response.json(options.body || good(), { status: options.http || 200 });
  };
  return { state, async run() {
    try { return await evaluate({ kind, env: variables, githubFetch, productionFetch, now: NOW }); }
    catch (error) { return safeFailure(error); }
  } };
}

test('publicado + secretos presentes, modo ausente: mantenimiento y CERO llamadas', async () => {
  const f = fixture({ env: { ICAL_AUTOMATION_MODE: '' } });
  assert.equal((await f.run()).state, 'maintenance');
  assert.equal(f.state.api.length, 0);
  assert.equal(f.state.post.length, 0);
});
test('pausa explícita no depende de secretos: CERO llamadas', async () => {
  const f = fixture({ env: { ICAL_AUTOMATION_MODE: 'paused' } });
  assert.equal((await f.run()).state, 'paused');
  assert.equal(f.state.post.length + f.state.api.length, 0);
});
test('contextos no autorizados, reruns y dispatch inspect nunca invocan', async t => {
  for (const extra of [
    { GITHUB_ACTIONS: '' }, { GITHUB_REPOSITORY: 'foreign/repo' }, { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch', ICAL_OPERATION: '' },
  ]) await t.test(JSON.stringify(extra), async () => {
    const f = fixture({ env: extra }); const r = await f.run();
    assert.notEqual(r.state, 'effective'); assert.equal(f.state.post.length + f.state.api.length, 0);
  });
});
test('armado inválido, SHA distinto y modo desconocido fallan antes del transporte', async t => {
  for (const extra of [
    { ICAL_AUTOMATION_APPROVED_SHA: '' }, { ICAL_AUTOMATION_APPROVED_SHA: '2'.repeat(40) },
    { ICAL_AUTOMATION_ARMED_AT: '' }, { ICAL_AUTOMATION_ARMED_AT: iso(NOW + 1) },
    { ICAL_AUTOMATION_MODE: 'TRUE' },
  ]) await t.test(JSON.stringify(extra), async () => {
    const f = fixture({ env: extra }); assert.equal((await f.run()).state, 'rejected');
    assert.equal(f.state.post.length + f.state.api.length, 0);
  });
});
test('configuración de producción inválida no emite POST ni refleja secretos', async t => {
  for (const extra of [
    { ICAL_CRON_URL: '' }, { ICAL_CRON_URL: 'https://testing.invalid/api/public/ical-cron' },
    { ICAL_CRON_URL: POLICY.endpoint + '?private=DO-NOT-LOG' }, { ICAL_CRON_TOKEN: '' },
  ]) await t.test('config sintética', async () => {
    const f = fixture({ env: extra }); const r = await f.run();
    assert.equal(r.reason, 'invalid-production-configuration'); assert.equal(f.state.post.length, 0);
    assert.ok(!JSON.stringify(r).includes('DO-NOT-LOG'));
  });
});
test('repo cambia de HEAD o run no coincide: cierre seguro', async () => {
  for (const opts of [{ head: '2'.repeat(40) }, { self: { head_sha: '2'.repeat(40) } }]) {
    const f = fixture(opts); assert.equal((await f.run()).state, 'rejected'); assert.equal(f.state.post.length, 0);
  }
});
test('run en cola anterior al armado no se transforma en autorización', async () => {
  const f = fixture({ self: { created_at: iso(NOW - 40 * 60_000) } });
  assert.equal((await f.run()).reason, 'queued-before-arming'); assert.equal(f.state.post.length, 0);
});
test('pausa viva con vars antiguas: workflow deshabilitado cierra la llamada', async () => {
  for (const opts of [{ workflowState: 'disabled_manually' }, { pauseBeforePost: true }]) {
    const f = fixture(opts); assert.equal((await f.run()).state, 'paused'); assert.equal(f.state.post.length, 0);
  }
});
test('fallo GitHub no permite invocar a ciegas ni revelar error remoto', async () => {
  const f = fixture({ githubError: true }); const r = await f.run();
  assert.equal(r.reason, 'github-unavailable'); assert.equal(f.state.post.length, 0);
  assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
test('primera sincronización sintética válida: UN POST y evidencia efectiva saneada', async () => {
  const b = good(); b.private = 'DO-NOT-LOG'; b.results[0].private = 'DO-NOT-LOG';
  const f = fixture({ body: b }); const r = await f.run();
  assert.equal(r.state, 'effective'); assert.equal(r.effective, true); assert.equal(f.state.post.length, 1);
  assert.deepEqual(r.counts, Object.fromEntries(Object.entries(good().results[0].counts).filter(([k]) => k !== 'held_empty_feed')));
  assert.ok(!JSON.stringify(r).includes('DO-NOT-LOG'));
});
test('guard no recibe ni necesita secretos productivos y nunca sincroniza', async () => {
  const f = fixture({ kind: 'guard', env: { ICAL_CRON_TOKEN: '', ICAL_CRON_URL: '' } });
  assert.equal((await f.run()).state, 'ready'); assert.equal(f.state.post.length, 0);
});
test('canary: primera llamada permitida, siguientes cerradas por la marca efectiva', async () => {
  const first = fixture({ env: { ICAL_AUTOMATION_MODE: 'canary' } });
  assert.equal((await first.run()).state, 'effective'); assert.equal(first.state.post.length, 1);
  for (const kind of ['guard', 'sync', 'watchdog']) {
    const next = fixture({ kind, env: { ICAL_AUTOMATION_MODE: 'canary' },
      history: { total_count: 1, workflow_runs: [historyRun()] } });
    assert.equal((await next.run()).state, 'canary-complete');
    assert.equal(next.state.post.length, 0);
  }
});
test('canary fallido también mantiene circuito abierto, sin segundo intento', async () => {
  const f = fixture({ env: { ICAL_AUTOMATION_MODE: 'canary' },
    history: { total_count: 1, workflow_runs: [historyRun({ conclusion: 'failure' })] },
    jobs: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [] })] } });
  assert.equal((await f.run()).reason, 'circuit-open-previous-invocation');
  assert.equal(f.state.post.length, 0);
});
test('HTTP, JSON malformado, contenido excesivo y errores ambiguos no se reintentan', async t => {
  for (const opts of [
    { http: 404 }, { http: 500 }, { raw: 'SENSITIVE-invalid-json' },
    { raw: '{}', contentType: 'text/html' }, { raw: 'x'.repeat(65 * 1024) }, { networkError: true },
  ]) await t.test('respuesta sintética rechazada', async () => {
    const f = fixture(opts); const r = await f.run();
    assert.equal(r.state, 'rejected'); assert.equal(f.state.post.length, 1);
    assert.ok(!JSON.stringify(r).includes('SENSITIVE'));
  });
});
test('rechazo de cero/varios resultados, canal ajeno, errores, held, conflictos y pendientes', async t => {
  const mutations = [
    b => { b.ok = false; }, b => { b.synced = 0; b.results = []; },
    b => { b.synced = 2; b.results.push(structuredClone(b.results[0])); },
    b => { b.results[0].calendar_id = 'different-calendar'; }, b => { b.results[0].status = 'error'; },
    b => { b.results[0].status = 'held'; }, b => { b.results[0].status = 'skipped'; },
    b => { b.results[0].counts.conflicts = 1; }, b => { b.results[0].counts.pending_review = 1; },
    b => { b.results[0].counts.held_empty_feed = true; }, b => { b.results[0].counts.skipped_manual = 1; },
    b => { b.results[0].counts.unchanged = '4'; }, b => { delete b.results[0].counts.pending_review; },
    b => { b.results[0].warnings = ['SECRET-DETAIL']; }, b => { b.results[0].error = 'SECRET-DETAIL'; },
  ];
  for (let i = 0; i < mutations.length; i++) await t.test(`contrato ${i + 1}`, async () => {
    const b = good(); mutations[i](b); const f = fixture({ body: b }); const r = await f.run();
    assert.equal(r.state, 'rejected'); assert.equal(f.state.post.length, 1);
    assert.ok(!JSON.stringify(r).includes('SECRET-DETAIL'));
  });
});
test('circuito tras invocación fallida: el siguiente schedule NO reintenta', async () => {
  const f = fixture({ history: { total_count: 1, workflow_runs: [historyRun({ conclusion: 'failure' })] },
    jobs: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [] })] } });
  assert.equal((await f.run()).reason, 'circuit-open-previous-invocation'); assert.equal(f.state.post.length, 0);
});
test('circuito persiste tras varios jobs bloqueados sin invocación', async () => {
  const f = fixture({ history: { total_count: 2, workflow_runs: [historyRun({ id: 98, conclusion: 'failure' }), historyRun({ id: 99 })] },
    jobsByRun: { 99: { total_count: 1, jobs: [invocationJob({ conclusion: 'skipped', steps: [] })] },
      98: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [] })] } } });
  assert.equal((await f.run()).reason, 'circuit-open-previous-invocation'); assert.equal(f.state.post.length, 0);
});
test('rearmado explícito posterior deja el incidente antiguo fuera del nuevo epoch', async () => {
  const f = fixture({ env: { ICAL_AUTOMATION_ARMED_AT: iso(NOW - 2 * 60_000) },
    history: { total_count: 1, workflow_runs: [historyRun({ conclusion: 'failure' })] },
    jobs: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure' })] } });
  assert.equal((await f.run()).state, 'effective'); assert.equal(f.state.post.length, 1);
});
test('historia truncada, job incompleto o rerun previo: no invocar sin prueba', async t => {
  for (const opts of [
    { history: { total_count: 101, workflow_runs: [] } },
    { history: { total_count: 1, workflow_runs: [historyRun({ run_attempt: 2 })] } },
    { history: { total_count: 1, workflow_runs: [historyRun()] }, jobs: { total_count: 2, jobs: [] } },
    { history: { total_count: 1, workflow_runs: [historyRun({ status: 'in_progress' })] } },
  ]) await t.test('historial no acreditado', async () => {
    const f = fixture(opts); assert.equal((await f.run()).state, 'rejected'); assert.equal(f.state.post.length, 0);
  });
});
test('watchdog nunca requiere ni recibe secretos productivos; acepta marca efectiva reciente', async () => {
  const f = fixture({ kind: 'watchdog', env: { ICAL_CRON_TOKEN: '', ICAL_CRON_URL: '' },
    history: { total_count: 1, workflow_runs: [historyRun()] } });
  const r = await f.run(); assert.equal(r.state, 'healthy'); assert.equal(r.effective, false);
  assert.equal(f.state.post.length, 0); assert.equal(r.successRun, 99);
});
test('run verde ambiguo sin marca efectiva abre circuito del watchdog', async () => {
  const f = fixture({ kind: 'watchdog', env: { ICAL_AUTOMATION_ARMED_AT: iso(NOW - 3 * 3_600_000) },
    history: { total_count: 2, workflow_runs: [historyRun(), historyRun({ id: 98, created_at: iso(NOW - 2 * 3_600_000) })] },
    jobsByRun: { 99: { total_count: 1, jobs: [invocationJob({ steps: [] })] },
      98: { total_count: 1, jobs: [invocationJob({ steps: [{ name: POLICY.attemptStep, conclusion: 'success' },
        { name: POLICY.effectiveStep, conclusion: 'success', completed_at: iso(NOW - 90 * 60_000) }] })] } } });
  assert.equal((await f.run()).reason, 'circuit-open-previous-invocation'); assert.equal(f.state.post.length, 0);
});
test('run retrasado/en progreso no genera éxito nuevo ni oculta el último éxito vencido', async () => {
  for (const stale of [false, true]) {
    const f = fixture({ kind: 'watchdog', env: { ICAL_AUTOMATION_ARMED_AT: iso(NOW - 3 * 3_600_000) },
      history: { total_count: 2, workflow_runs: [historyRun({ status: 'in_progress' }),
        historyRun({ id: 98, created_at: iso(NOW - 2 * 3_600_000) })] },
      jobs: { total_count: 1, jobs: [invocationJob({ steps: [{ name: POLICY.attemptStep, conclusion: 'success' }, { name: POLICY.effectiveStep,
        conclusion: 'success', completed_at: iso(NOW - (stale ? 90 : 15) * 60_000) }] })] } });
    const r = await f.run();
    assert.equal(stale ? r.reason : r.state, stale ? 'effective-success-stale' : 'healthy');
    assert.equal(f.state.post.length, 0);
    assert.ok(!f.state.api.some(url => url.includes('/runs/99/jobs')));
  }
});
test('marker no acredita éxito si la ejecución global terminó cancelada o fallida', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const f = fixture({ kind: 'watchdog',
      history: { total_count: 1, workflow_runs: [historyRun({ conclusion })] } });
    assert.equal((await f.run()).reason, 'circuit-open-previous-invocation');
    assert.equal(f.state.post.length, 0);
  }
});
test('un watcher mantenido/inspeccionado no acredita salud ni hace POST', async () => {
  for (const extra of [{ ICAL_AUTOMATION_MODE: 'maintenance' },
    { ICAL_AUTOMATION_MODE: 'paused' }, { GITHUB_EVENT_NAME: 'workflow_dispatch', ICAL_OPERATION: 'inspect' }]) {
    const f = fixture({ kind: 'watchdog', env: extra });
    assert.notEqual((await f.run()).state, 'healthy');
    assert.equal(f.state.post.length + f.state.api.length, 0);
  }
});
test('sin éxito tras 60 minutos alerta; armado reciente es gracia, no salud', async () => {
  const old = fixture({ kind: 'watchdog', env: { ICAL_AUTOMATION_ARMED_AT: iso(NOW - 61 * 60_000) } });
  assert.equal((await old.run()).reason, 'no-effective-success'); assert.equal(old.state.post.length, 0);
  const recent = fixture({ kind: 'watchdog' });
  assert.equal((await recent.run()).state, 'awaiting-first-success'); assert.equal(recent.state.post.length, 0);
});
test('watchdog alerta sobre invocador deshabilitado mientras modo sigue enabled', async () => {
  const f = fixture({ kind: 'watchdog', workflowState: 'disabled_manually' });
  assert.equal((await f.run()).reason, 'enabled-workflow-disabled'); assert.equal(f.state.post.length, 0);
});
test('prueba explícita de alerta falla sintéticamente aun en mantenimiento y NO hace red', async () => {
  const f = fixture({ kind: 'watchdog', env: { GITHUB_EVENT_NAME: 'workflow_dispatch',
    ICAL_OPERATION: 'alert-test', ICAL_AUTOMATION_MODE: 'maintenance' } });
  const r = await f.run(); assert.equal(r.state, 'alert-test'); assert.equal(exitCode(r), 1);
  assert.equal(f.state.post.length + f.state.api.length, 0);
});
test('logs/summaries no incluyen respuesta, credenciales, URL ni detalles excepcionales', async () => {
  const f = fixture(); const r = await f.run(); const output = [];
  emit(r, { GITHUB_OUTPUT: 'outputs', GITHUB_STEP_SUMMARY: 'summary' }, (_path, value) => output.push(value), value => output.push(value));
  output.push(JSON.stringify(safeFailure(new Error('PRIVATE-TOKEN-URL'))));
  const joined = output.join('');
  assert.ok(!joined.includes(env().ICAL_CRON_TOKEN)); assert.ok(!joined.includes(POLICY.endpoint));
  assert.ok(!joined.includes('PRIVATE-TOKEN-URL')); assert.match(joined, /effective=true/);
});
test('CLI local es inerte aunque exista un transporte real en Node', () => {
  const out = execFileSync(process.execPath, ['scripts/ical-automation.mjs', 'sync'], { encoding: 'utf8', env: {} });
  assert.equal(JSON.parse(out).reason, 'not-github-actions');
});
test('contrato YAML: permisos de lectura, secretos solo en invoke, marker condicional y dispatch inerte', () => {
  const require = createRequire(import.meta.url); const yaml = require('js-yaml');
  const sync = yaml.load(readFileSync('.github/workflows/ical-sync.yml', 'utf8'));
  const watch = yaml.load(readFileSync('.github/workflows/ical-watchdog.yml', 'utf8'));
  for (const w of [sync, watch]) {
    assert.deepEqual(Object.keys(w.on).sort(), ['schedule', 'workflow_dispatch']);
    assert.equal(w.on.workflow_dispatch.inputs.operation.default, 'inspect');
    assert.deepEqual(w.permissions, {}); assert.equal(w.concurrency['cancel-in-progress'], false);
    for (const job of Object.values(w.jobs)) {
      assert.deepEqual(job.permissions, { contents: 'read', actions: 'read' });
      assert.match(job.if, /github\.repository/);
      for (const step of job.steps.filter(s => s.uses)) {
        assert.match(step.uses, /^actions\/checkout@[a-f0-9]{40}$/);
        assert.equal(step.with['persist-credentials'], false);
        assert.equal(step.with['fetch-depth'], 1);
        assert.equal(step.with['sparse-checkout'].trim(), w === watch ? 'scripts/ical-automation.mjs\nscripts/ical-watchdog-mail.mjs' : 'scripts/ical-automation.mjs');
        assert.equal(step.with['sparse-checkout-cone-mode'], false);
        assert.equal(step.with.ref, '${{ github.sha }}');
      }
    }
  }
  assert.ok(!JSON.stringify(sync.jobs.guard).includes('secrets.'));
  // El observador solo conoce los secretos del correo; nunca los del PANEL.
  assert.deepEqual([...new Set(JSON.stringify(watch).match(/secrets\.\w+/g))].sort(), ['secrets.ICAL_WATCHDOG_MAIL_TO', 'secrets.ICAL_WATCHDOG_RESEND_API_KEY']);
  assert.equal(sync.jobs.invoke.environment, 'ical-production');
  assert.match(sync.jobs.invoke.if, /needs\.guard\.outputs\.state == 'ready'/);
  const marker = sync.jobs.invoke.steps.find(x => x.name === POLICY.effectiveStep);
  assert.match(marker.if, /outputs\.effective == 'true'/);
});

// B1-fix: only the two reviewed defects and their immediate regressions.
const noPostJob = () => invocationJob({ steps: [
  { name: POLICY.attemptStep, conclusion: 'success' },
  { name: POLICY.effectiveStep, conclusion: 'skipped' },
  { name: POLICY.noPostStep, conclusion: 'success' },
] });
test('B1-fix orden temporal e IDs: cola posterior no bloquea; anterior sí', async t => {
  const current = NOW - 60_000;
  const cases = [
    [101, current + 1, 'queued', null], [101, current, 'queued', null],
    [99, current + 1, 'queued', null], // Date precedes ID as ordering key.
    [101, current - 1, 'queued', 'previous-run-still-pending'],
    [99, current, 'queued', 'previous-run-still-pending'],
    [99, current - 1, 'in_progress', 'previous-run-still-pending'],
    [101, current + 1, 'in_progress', 'concurrent-run-still-pending'],
    [101, current, 'in_progress', 'concurrent-run-still-pending'],
  ];
  for (const kind of ['guard', 'sync']) for (const [id, created, status, reason] of cases) {
    await t.test(`${kind}: ${id}/${created}/${status}`, async () => {
      const f = fixture({ kind, env: { ICAL_AUTOMATION_MODE: 'canary' },
        history: { total_count: 1, workflow_runs: [historyRun({ id, created_at: iso(created), status, conclusion: null })] } });
      const r = await f.run();
      assert.equal(reason ? r.reason : r.state, reason || (kind === 'guard' ? 'ready' : 'effective'));
      assert.equal(f.state.post.length, !reason && kind === 'sync' ? 1 : 0);
    });
  }
});
test('B1-fix canary acreditado se conserva con cola posterior, en guard y executor', async () => {
  for (const kind of ['guard', 'sync', 'watchdog']) {
    const f = fixture({ kind, env: { ICAL_AUTOMATION_MODE: 'canary' },
      history: { total_count: 2, workflow_runs: [historyRun({ id: 101, created_at: iso(NOW - 30_000), status: 'queued', conclusion: null }), historyRun()] } });
    const r = await f.run(); assert.equal(r.state, 'canary-complete'); assert.equal(r.noPost, true);
    assert.equal(f.state.post.length, 0);
  }
});
test('B1-fix ejecución posterior completada no se ignora: éxito e incidente', async t => {
  for (const incident of [false, true]) await t.test(String(incident), async () => {
    const f = fixture({ kind: 'sync', env: { ICAL_AUTOMATION_MODE: 'canary' },
      history: { total_count: 1, workflow_runs: [historyRun({ id: 101, created_at: iso(NOW - 30_000), conclusion: incident ? 'failure' : 'success' })] },
      jobs: { total_count: 1, jobs: [invocationJob({ steps: incident ? [] : [
        { name: POLICY.attemptStep, conclusion: 'success' },
        { name: POLICY.effectiveStep, conclusion: 'success', completed_at: iso(NOW - 10_000) },
      ] })] } });
    const r = await f.run(); assert.equal(incident ? r.reason : r.state, incident ? 'circuit-open-previous-invocation' : 'canary-complete');
    assert.equal(f.state.post.length, 0);
  });
});
test('B1-fix un éxito no oculta un incidente más antiguo del mismo armado', async () => {
  const f = fixture({ kind: 'sync', env: { ICAL_AUTOMATION_MODE: 'canary' },
    history: { total_count: 2, workflow_runs: [historyRun(), historyRun({ id: 98, created_at: iso(NOW - 900_000), conclusion: 'failure' })] },
    jobsByRun: { 98: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [] })] } } });
  assert.equal((await f.run()).reason, 'circuit-open-previous-invocation'); assert.equal(f.state.post.length, 0);
});
test('B1-fix verde sin marca ni no-POST acreditado bloquea, también antes de otra marca válida', async t => {
  for (const kind of ['guard', 'sync', 'watchdog']) for (const mode of ['canary', 'enabled']) {
    await t.test(`${kind}/${mode}`, async () => {
      const f = fixture({ kind, env: { ICAL_AUTOMATION_MODE: mode },
        history: { total_count: 2, workflow_runs: [historyRun(), historyRun({ id: 98, created_at: iso(NOW - 900_000) })] },
        jobsByRun: { 99: { total_count: 1, jobs: [invocationJob({ steps: [{ name: POLICY.attemptStep, conclusion: 'success' }] })] } } });
      assert.equal((await f.run()).reason, 'circuit-open-previous-invocation'); assert.equal(f.state.post.length, 0);
    });
  }
});
test('B1-fix no invocación demostrada: job ausente, omitido, executor omitido o marca explícita', async t => {
  const cases = [
    { total_count: 0, jobs: [] },
    { total_count: 1, jobs: [invocationJob({ conclusion: 'skipped', steps: [] })] },
    { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [{ name: POLICY.attemptStep, conclusion: 'skipped' }] })] },
    { total_count: 1, jobs: [noPostJob()] },
  ];
  for (const [i, jobs] of cases.entries()) await t.test(String(i), async () => {
    const f = fixture({ kind: 'sync', env: { ICAL_AUTOMATION_MODE: 'canary' }, history: { total_count: 1, workflow_runs: [historyRun()] }, jobs });
    assert.equal((await f.run()).state, 'effective'); assert.equal(f.state.post.length, 1);
  });
});
test('B1-fix evidencia ambigua o contradictoria no autoriza POST', async t => {
  const attempt = { name: POLICY.attemptStep, conclusion: 'success' };
  const effective = { name: POLICY.effectiveStep, conclusion: 'success', completed_at: iso(NOW - 480_000) };
  const idle = { name: POLICY.noPostStep, conclusion: 'success' };
  const cases = [[], [attempt], [effective], [idle],
    [attempt, idle, effective], [attempt, attempt, idle], [attempt, idle, idle],
    [{ ...attempt, conclusion: 'failure' }, idle],
  ];
  for (const [i, steps] of cases.entries()) await t.test(String(i), async () => {
    const f = fixture({ env: { ICAL_AUTOMATION_MODE: 'canary' }, history: { total_count: 1, workflow_runs: [historyRun()] },
      jobs: { total_count: 1, jobs: [invocationJob({ steps })] } });
    assert.equal((await f.run()).state, 'rejected'); assert.equal(f.state.post.length, 0);
  });
});
test('B1-fix no-POST explícito no borra incidentes ni cuenta como éxito del watchdog', async () => {
  const absent = fixture({ kind: 'watchdog', env: { ICAL_AUTOMATION_ARMED_AT: iso(NOW - 61 * 60_000) },
    history: { total_count: 1, workflow_runs: [historyRun()] }, jobs: { total_count: 1, jobs: [noPostJob()] } });
  assert.equal((await absent.run()).reason, 'no-effective-success'); assert.equal(absent.state.post.length, 0);
  const failed = fixture({ history: { total_count: 2, workflow_runs: [historyRun(), historyRun({ id: 98, conclusion: 'failure' })] },
    jobsByRun: { 99: { total_count: 1, jobs: [noPostJob()] }, 98: { total_count: 1, jobs: [invocationJob({ conclusion: 'failure', steps: [] })] } } });
  assert.equal((await failed.run()).reason, 'circuit-open-previous-invocation'); assert.equal(failed.state.post.length, 0);
});
test('B1-fix pausas, mantenimiento e inspección acreditan no-POST sin incidentes ficticios', async () => {
  for (const extra of [{ ICAL_AUTOMATION_MODE: 'maintenance' }, { ICAL_AUTOMATION_MODE: 'paused' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch', ICAL_OPERATION: 'inspect' }]) {
    for (const kind of ['sync', 'watchdog']) {
      const f = fixture({ kind, env: extra }); const r = await f.run();
      assert.equal(r.noPost, true); assert.notEqual(r.state, 'rejected');
      assert.equal(f.state.post.length + f.state.api.length, 0);
    }
  }
  const paused = fixture({ pauseBeforePost: true });
  assert.equal((await paused.run()).noPost, true); assert.equal(paused.state.post.length, 0);
  const ambiguous = fixture({ networkError: true });
  assert.equal((await ambiguous.run()).noPost, false); assert.equal(ambiguous.state.post.length, 1);
});
test('B1-fix emite prueba no_post explícita y YAML la registra solo sin éxito efectivo', () => {
  for (const result of [{ state: 'paused', effective: false, noPost: true }, safeFailure(new Error('private'))]) {
    const output = []; emit(result, { GITHUB_OUTPUT: 'out' }, (_p, s) => output.push(s), () => {});
    assert.match(output[0], new RegExp(`no_post=${result.noPost}\\n`));
  }
  const require = createRequire(import.meta.url); const yaml = require('js-yaml');
  const workflow = yaml.load(readFileSync('.github/workflows/ical-sync.yml', 'utf8'));
  assert.deepEqual(workflow.concurrency, { group: 'ical-sync-h01', 'cancel-in-progress': false });
  const step = workflow.jobs.invoke.steps.find(s => s.name === POLICY.noPostStep);
  assert.match(step.if, /outputs\.no_post == 'true'/); assert.match(step.if, /outputs\.effective == 'false'/);
  assert.ok(!JSON.stringify(step).includes('secrets.'));
});
test('B1-fix cola sustituida/cancelada antes de invoke no crea incidente falso', async () => {
  for (const kind of ['guard', 'sync', 'watchdog']) {
    const f = fixture({ kind, env: { ICAL_AUTOMATION_MODE: 'canary' },
      history: { total_count: 2, workflow_runs: [historyRun({ id: 101, created_at: iso(NOW - 30_000), conclusion: 'cancelled' }), historyRun()] },
      jobsByRun: { 101: { total_count: 0, jobs: [] } } });
    assert.equal((await f.run()).state, 'canary-complete'); assert.equal(f.state.post.length, 0);
  }
});
test('B1-fix salida inerte posterior preserva éxito canary, sin renovar frescura', async () => {
  for (const mode of ['canary', 'enabled']) {
    const f = fixture({ kind: 'watchdog', env: { ICAL_AUTOMATION_MODE: mode },
      history: { total_count: 2, workflow_runs: [historyRun(), historyRun({ id: 98, created_at: iso(NOW - 900_000) })] },
      jobsByRun: { 99: { total_count: 1, jobs: [noPostJob()] } } });
    const r = await f.run();
    assert.equal(r.state, mode === 'canary' ? 'canary-complete' : 'healthy');
    if (mode === 'enabled') assert.equal(r.successRun, 98);
    assert.equal(f.state.post.length, 0);
  }
});
test('B1-fix orden requiere IDs inequívocos y no acepta inventario duplicado', async () => {
  for (const opts of [{ self: { id: Number.MAX_SAFE_INTEGER + 1 } },
    { history: { total_count: 2, workflow_runs: [historyRun(), historyRun()] } }]) {
    const f = fixture(opts); assert.equal((await f.run()).state, 'rejected'); assert.equal(f.state.post.length, 0);
  }
});

// INT-64E7: conjunto autorizado H01 (Booking, o Booking + Airbnb). IDs de Airbnb ficticios.
const AIRBNB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', FOREIGN = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const DUAL = { ICAL_AUTOMATION_CHANNELS: 'booking,airbnb', ICAL_AUTOMATION_AIRBNB_CALENDAR_ID: AIRBNB };
const goodDual = () => { const b = good(); b.synced = 2; b.scope.channels = 'booking,airbnb';
  b.results.push({ ...structuredClone(b.results[0]), calendar_id: AIRBNB }); return b; };
const dualJob = (extra = {}) => invocationJob({ steps: [{ name: POLICY.attemptStep, conclusion: 'success' },
  { name: POLICY.effectiveStep, conclusion: 'skipped' },
  { name: POLICY.dualEffectiveStep, conclusion: 'success', completed_at: iso(NOW - 8 * 60_000) }], ...extra });
test('E7 un calendario: el POST declara solo Booking H01 en habitación 31', async () => {
  const f = fixture(); const r = await f.run();
  assert.equal(r.state, 'effective'); assert.equal(r.scope, 'booking');
  assert.deepEqual(f.state.post[0].body, { room_id: 31, calendars: [{ id: POLICY.calendarId, channel: 'booking' }] });
});
test('E7 dos calendarios autorizados: un POST, ambos resultados, en cualquier orden, contadores sumados', async () => {
  for (const reverse of [false, true]) {
    const b = goodDual(); if (reverse) b.results.reverse();
    const f = fixture({ env: DUAL, body: b }); const r = await f.run();
    assert.equal(r.state, 'effective'); assert.equal(r.scope, 'booking,airbnb'); assert.equal(r.counts.unchanged, 8);
    assert.equal(f.state.post.length, 1);
    assert.deepEqual(f.state.post[0].body.calendars, [{ id: POLICY.calendarId, channel: 'booking' }, { id: AIRBNB, channel: 'airbnb' }]);
  }
});
test('E7 alcance mal configurado: rechazo sin GitHub ni POST', async t => {
  for (const extra of [
    { ICAL_AUTOMATION_CHANNELS: 'airbnb' }, { ICAL_AUTOMATION_CHANNELS: '*' }, { ICAL_AUTOMATION_CHANNELS: 'airbnb,booking' },
    { ICAL_AUTOMATION_CHANNELS: 'booking,airbnb' }, { ...DUAL, ICAL_AUTOMATION_AIRBNB_CALENDAR_ID: POLICY.calendarId },
    { ...DUAL, ICAL_AUTOMATION_AIRBNB_CALENDAR_ID: `${AIRBNB},${FOREIGN}` },
  ]) for (const kind of ['guard', 'sync', 'watchdog']) await t.test(kind + JSON.stringify(extra), async () => {
    const f = fixture({ kind, env: extra }); assert.equal((await f.run()).state, 'rejected');
    assert.equal(f.state.post.length + f.state.api.length, 0);
  });
  assert.equal((await fixture({ env: { ICAL_AUTOMATION_MODE: '', ICAL_AUTOMATION_CHANNELS: '*' } }).run()).state, 'maintenance');
});
test('E7 parcial, duplicado, ajeno o servidor sin barrera: nunca es éxito', async t => {
  const cases = {
    'partial-sync-result': b => { b.synced = 1; b.results.pop(); },
    'duplicate-calendar-result': b => { b.results[1].calendar_id = POLICY.calendarId; },
    'unexpected-calendar': b => { b.results[1].calendar_id = FOREIGN; },
    'sync-not-ok': b => { b.results[1].status = 'skipped'; },
    'held-feed': b => { b.results[1].status = 'held'; },
    'conflicts-present': b => { b.results[1].counts.conflicts = 1; },
    'review-pending': b => { b.results[1].counts.pending_review = 1; },
    'server-scope-not-enforced': b => { delete b.scope; },
    'invalid-sync-result': b => { b.ok = false; b.results[1].status = 'error'; },
  };
  for (const [reason, mutate] of Object.entries(cases)) await t.test(reason, async () => {
    const b = goodDual(); mutate(b); const f = fixture({ env: DUAL, body: b });
    assert.equal((await f.run()).reason, reason); assert.equal(f.state.post.length, 1);
  });
  await t.test('synced no coincide', () => { const b = goodDual(); b.synced = 3;
    assert.throws(() => validateSyncResponse(200, b, authorizedScope(DUAL)), /partial-sync-result/); });
  await t.test('tres resultados', () => { const b = goodDual(); b.results.push({ ...b.results[0], calendar_id: FOREIGN });
    assert.throws(() => validateSyncResponse(200, b, authorizedScope(DUAL)), /unexpected-calendar/); });
  await t.test('respuesta de dos calendarios con alcance de uno', () => assert.throws(() => validateSyncResponse(200, goodDual()), /server-scope-not-enforced/));
});
test('E7 409 previo a la escritura: motivo propio y circuito abierto', async () => {
  const f = fixture({ env: DUAL, body: { ok: false }, http: 409 });
  const r = await f.run(); assert.equal(r.reason, 'server-rejected-scope-before-write'); assert.equal(r.noPost, false);
});
test('E7 watchdog y canary: solo cuenta la marca del conjunto vigente', async () => {
  const history = { total_count: 1, workflow_runs: [historyRun()] };
  const run = (extra, job, kind = 'watchdog') => fixture({ kind, env: extra, history, jobs: { total_count: 1, jobs: [job] } }).run();
  const ok = await run(DUAL, dualJob()); assert.equal(ok.state, 'healthy'); assert.equal(ok.scope, 'booking,airbnb');
  for (const kind of ['guard', 'sync', 'watchdog']) {
    assert.equal((await run(DUAL, invocationJob(), kind)).reason, 'scope-changed-without-rearming');
    assert.equal((await run({}, dualJob(), kind)).reason, 'scope-changed-without-rearming');
    assert.equal((await run({ ...DUAL, ICAL_AUTOMATION_MODE: 'canary' }, dualJob(), kind)).state, 'canary-complete');
  }
  const both = invocationJob(); both.steps.push({ name: POLICY.dualEffectiveStep, conclusion: 'success', completed_at: iso(NOW - 480_000) });
  assert.equal((await run({}, both)).reason, 'contradictory-invocation-evidence');
  assert.equal((await run(DUAL, dualJob({ conclusion: 'failure' }))).reason, 'circuit-open-previous-invocation');
});
test('E7 YAML: marcas excluyentes por alcance y variables en ambos workflows', () => {
  const yaml = createRequire(import.meta.url)('js-yaml');
  const load = f => yaml.load(readFileSync(`.github/workflows/${f}.yml`, 'utf8'));
  const sync = load('ical-sync'), steps = sync.jobs.invoke.steps;
  for (const w of [sync, load('ical-watchdog')]) for (const k of ['CHANNELS', 'AIRBNB_CALENDAR_ID'])
    assert.equal(w.env[`ICAL_AUTOMATION_${k}`], `\${{ vars.ICAL_AUTOMATION_${k} }}`);
  assert.match(steps.find(s => s.name === POLICY.effectiveStep).if, /scope == 'booking'$/);
  assert.match(steps.find(s => s.name === POLICY.dualEffectiveStep).if, /effective == 'true' && .*scope == 'booking,airbnb'$/);
  const out = []; emit({ state: 'effective', effective: true, scope: 'booking,airbnb' }, { GITHUB_OUTPUT: 'o' }, (_p, v) => out.push(v), () => {});
  assert.match(out[0], /^scope=booking,airbnb$/m);
});

// LB-COORD-28: operación continua. Contadores de la migración INT-64E7 (uncovered_nights presente).
const e28 = (extra = {}) => { const b = good(); Object.assign(b.results[0].counts, { uncovered_nights: 0 }, extra); return b; };
const step = (name, conclusion = 'success', extra = {}) => ({ name, conclusion, ...extra });
const softJob = name => invocationJob({ conclusion: 'failure', steps: [step(POLICY.attemptStep, 'failure'), step(name)] });
const at = min => iso(NOW - min * 60_000);
const okJob = (min, ...more) => invocationJob({ steps: [step(POLICY.attemptStep), step(POLICY.effectiveStep, 'success', { completed_at: at(min) }), ...more] });
const ARM = { ICAL_AUTOMATION_ARMED_AT: at(600) };
// Historial sintético: [id, minutos atrás, job]
const past = (rows, options = {}) => fixture({ env: { ...ARM, ...options.env }, ...options,
  history: { total_count: options.total ?? rows.length, workflow_runs: rows.map(([id, min, job, extra]) => historyRun({ id, created_at: at(min), conclusion: job.conclusion, ...extra })) },
  jobsByRun: Object.fromEntries(rows.map(([id, , job]) => [id, { total_count: 1, jobs: [job] }])) });
test('E28 reserva nueva protegida: éxito con aviso; noche sin cubrir o conflicto: detención', async () => {
  const fresh = await fixture({ body: e28({ inserted: 1, pending_review: 1 }) }).run();
  assert.deepEqual([fresh.state, fresh.review], ['effective', 'new']);
  const waiting = await fixture({ body: e28({ pending_review: 1 }) }).run();
  assert.deepEqual([waiting.state, waiting.review], ['effective', 'pending']);
  assert.equal((await fixture({ body: e28() }).run()).review, '');
  for (const [counts, reason] of [[{ uncovered_nights: 1 }, 'unprotected-nights'], [{ uncovered_nights: 1, pending_review: 1 }, 'unprotected-nights'],
    [{ conflicts: 1, pending_review: 1 }, 'conflicts-present'], [{ uncovered_nights: '0' }, 'invalid-sync-counts'], [{ uncovered_nights: null }, 'invalid-sync-counts']])
    assert.equal((await fixture({ body: e28(counts) }).run()).reason, reason);
});
test('E28 sin la migración nueva, un pendiente sigue deteniendo (el otro canal no estaría protegido)', async () => {
  const b = good(); b.results[0].counts.pending_review = 1;
  assert.equal((await fixture({ body: b }).run()).reason, 'review-pending');
});
test('E28 fallo de lectura o feed vacío: evidencia propia solo si el resto del conjunto es impecable', async () => {
  const dual = second => { const b = goodDual(); b.results[1] = { calendar_id: AIRBNB, ...second }; b.ok = second.status !== 'error'; return b; };
  const net = await fixture({ env: DUAL, body: dual({ status: 'error', error: 'PRIVATE-DETAIL' }) }).run();
  assert.deepEqual([net.state, net.reason, net.evidence, exitCode(net)], ['rejected', 'calendar-fetch-error', 'fetch-error', 1]);
  assert.ok(!JSON.stringify(net).includes('PRIVATE'));
  const heldCounts = { ...good().results[0].counts, held_empty_feed: true };
  const held = await fixture({ env: DUAL, body: dual({ status: 'held', counts: heldCounts, warnings: [] }) }).run();
  assert.deepEqual([held.reason, held.evidence], ['held-feed', 'held']);
  const hidden = dual({ status: 'error', error: 'x' }); hidden.results[0].counts.conflicts = 1;
  const r = await fixture({ env: DUAL, body: hidden }).run();
  assert.deepEqual([r.reason, r.evidence], ['conflicts-present', undefined]);
  const lying = dual({ status: 'error', error: 'x' }); lying.ok = true;
  assert.equal((await fixture({ env: DUAL, body: lying }).run()).evidence, undefined);
});
test('E28 fallos tolerados con límite: 1 vacío o 3 errores siguen; 2 vacíos o 4 errores detienen; un éxito reinicia', async () => {
  const E = POLICY.fetchErrorStep, H = POLICY.heldStep;
  const rows = names => names.map((n, i) => [99 - i, 20 + 30 * i, n === 'ok' ? okJob(19 + 30 * i) : softJob(n)]);
  for (const [names, stops] of [[[H], false], [[E, E, E], false], [[H, E, E], false], [[H, H], true], [[H, E, H], true], [[E, E, E, E], true],
    [[H, 'ok', H], false], [[E, E, 'ok', E, E], false]]) {
    const f = past(rows(names)); const r = await f.run();
    assert.equal(stops ? r.reason : r.state, stops ? 'circuit-open-previous-invocation' : 'effective', names.join());
    assert.equal(f.state.post.length, stops ? 0 : 1);
  }
  const canary = past(rows([H]), { env: { ICAL_AUTOMATION_MODE: 'canary' } });
  assert.equal((await canary.run()).reason, 'circuit-open-previous-invocation');
});
test('E28 un fallo tolerado no cuenta como salud: el watchdog alerta a los 60 minutos', async () => {
  const rows = [[99, 20, softJob(POLICY.fetchErrorStep)], [98, 50, softJob(POLICY.fetchErrorStep)], [97, 80, okJob(79)]];
  assert.equal((await past(rows, { kind: 'watchdog' }).run()).reason, 'effective-success-stale');
});
test('E28 evidencia contradictoria o duplicada no se tolera', async () => {
  for (const steps of [
    [step(POLICY.attemptStep, 'failure'), step(POLICY.heldStep), step(POLICY.fetchErrorStep)],
    [step(POLICY.attemptStep, 'failure'), step(POLICY.heldStep), step(POLICY.heldStep)],
    [step(POLICY.attemptStep), step(POLICY.heldStep)], [step(POLICY.attemptStep, 'failure'), step(POLICY.noWriteStep)],
    [step(POLICY.attemptStep), step(POLICY.effectiveStep, 'success', { completed_at: at(19) }), step(POLICY.noWriteStep)],
  ]) { const f = past([[99, 20, invocationJob({ steps })]]); assert.equal((await f.run()).state, 'rejected'); assert.equal(f.state.post.length, 0); }
});
test('E28 sincronización manual reciente (409 not_due): salida inerte; cualquier otro 409 detiene', async () => {
  const r = await fixture({ http: 409, body: { ok: false, reason: 'not_due' } }).run();
  assert.deepEqual([r.state, r.effective, r.noPost, r.noWrite, exitCode(r)], ['not-due', false, false, true, 0]);
  for (const body of [{ ok: false, reason: 'scope_mismatch' }, { ok: true, reason: 'not_due' }, {}])
    assert.equal((await fixture({ http: 409, body }).run()).reason, 'server-rejected-scope-before-write');
  const next = past([[99, 20, invocationJob({ steps: [step(POLICY.attemptStep), step(POLICY.noWriteStep)] })]]);
  assert.equal((await next.run()).state, 'effective');
});
test('E28 dos relojes casi simultáneos: la segunda no repite antes de 12 minutos', async () => {
  for (const kind of ['guard', 'sync']) {
    const f = past([[99, 9, okJob(8)]], { kind }); const r = await f.run();
    assert.deepEqual([r.state, r.noPost], ['recent', true]); assert.equal(f.state.post.length, 0);
  }
  assert.equal((await past([[99, 14, okJob(13)]]).run()).state, 'effective');
});
test('E28 más de 100 ejecuciones desde el armado: continúa con un éxito en la ventana; sin él, se detiene', async () => {
  assert.equal((await past([[99, 30, okJob(29)]], { total: 400 }).run()).state, 'effective');
  assert.equal((await past([[99, 30, noPostJob()]], { total: 400 }).run()).reason, 'history-window-exhausted');
});
test('E28 no relee lo ya acreditado por un éxito posterior, pero sí lo que terminó después de crearse este', async () => {
  const bad = invocationJob({ conclusion: 'failure', steps: [] });
  const before = past([[99, 30, okJob(29)], [98, 60, bad, { updated_at: at(58) }]]);
  assert.equal((await before.run()).state, 'effective'); assert.ok(!before.state.api.some(u => u.includes('/runs/98/jobs')));
  assert.equal((await past([[99, 30, okJob(29)], [98, 60, bad, { updated_at: at(25) }]]).run()).reason, 'circuit-open-previous-invocation');
});
test('E28 GitHub caído antes del POST: ejecutor inerte y acreditado; watchdog y guard lo informan', async () => {
  const r = await fixture({ githubError: true }).run(); assert.deepEqual([r.state, r.noPost, exitCode(r)], ['blocked', true, 0]);
  for (const kind of ['guard', 'watchdog']) assert.equal((await fixture({ kind, githubError: true }).run()).state, 'rejected');
});
test('E28 watchdog informa la clasificación pendiente sin perder la salud', async () => {
  for (const [name, review] of [[POLICY.reviewNewStep, 'new'], [POLICY.reviewPendingStep, 'pending'], ['otro', '']]) {
    const r = await past([[99, 20, okJob(19, step(name))]], { kind: 'watchdog' }).run(); assert.deepEqual([r.state, r.review], ['healthy', review]);
  }
});
test('E28 YAML: cada marca depende de una única salida y los fallos tolerados solo se marcan si el intento falló', () => {
  const yaml = createRequire(import.meta.url)('js-yaml');
  const steps = yaml.load(readFileSync('.github/workflows/ical-sync.yml', 'utf8')).jobs.invoke.steps;
  const cond = name => steps.find(s => s.name === name).if;
  assert.match(cond(POLICY.heldStep), /^failure\(\) && .*evidence == 'held'$/); assert.match(cond(POLICY.fetchErrorStep), /^failure\(\) && .*evidence == 'fetch-error'$/);
  assert.match(cond(POLICY.noWriteStep), /no_write == 'true' && .*effective == 'false'$/);
  assert.match(cond(POLICY.reviewNewStep), /effective == 'true' && .*review == 'new'$/); assert.match(cond(POLICY.reviewPendingStep), /effective == 'true' && .*review == 'pending'$/);
  const out = []; emit(safeFailure(Object.assign(new Error('x'), {})), { GITHUB_OUTPUT: 'o' }, (_p, v) => out.push(v), () => {});
  assert.match(out[0], /^no_write=false\nevidence=\nreview=$/m);
});
