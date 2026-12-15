import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { POLICY, evaluate, validateSyncResponse, safeFailure, emit, exitCode } from '../scripts/ical-automation.mjs';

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
const good = () => ({ ok: true, synced: 1, results: [{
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
    state.post.push({ url, method: request.method });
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
        assert.equal(step.with['sparse-checkout'], 'scripts/ical-automation.mjs');
        assert.equal(step.with['sparse-checkout-cone-mode'], false);
        assert.equal(step.with.ref, '${{ github.sha }}');
      }
    }
  }
  assert.ok(!JSON.stringify(sync.jobs.guard).includes('secrets.'));
  assert.ok(!JSON.stringify(watch).includes('secrets.'));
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
