// Standalone Actions runner: no app/DB imports, retries, private feeds or raw errors.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const POLICY = Object.freeze({
  repository: 'anduschile/hostal-loreto-belen-panel', ref: 'refs/heads/master', branch: 'master',
  // INT-64E7: conjunto cerrado del piloto. Booking queda fijado en código; Airbnb H01 aún no existe y su ID
  // se declara por variable, pero el servidor comprueba habitación y canal ANTES de escribir.
  roomId: 31, calendarId: '0b93dd23-51b6-4b1c-819e-e2ed18b254e3',
  endpoint: 'https://reservaslb.anduschile.com/api/public/ical-cron',
  syncWorkflow: 'ical-sync.yml', watchdogWorkflow: 'ical-watchdog.yml',
  invocationJob: 'ICAL_SYNC_H01', effectiveStep: 'ICAL_EFFECTIVE_H01_V1',
  dualEffectiveStep: 'ICAL_EFFECTIVE_H01_BOOKING_AIRBNB_V1', staleMs: 3_600_000,
  attemptStep: 'ICAL_PRODUCTION_ATTEMPT_H01_V1', noPostStep: 'ICAL_NO_POST_H01_V1',
});
export class AutomationFault extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new AutomationFault(code); };
const integer = n => Number.isSafeInteger(n) && n >= 0;
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const outcome = (state, reason, extra = {}) => ({ state, reason, effective: false, noPost: true, ...extra });

function context(env) {
  if (env.GITHUB_ACTIONS !== 'true') return outcome('blocked', 'not-github-actions');
  if (env.GITHUB_REPOSITORY !== POLICY.repository || env.GITHUB_REF !== POLICY.ref) {
    return outcome('blocked', 'repository-or-branch');
  }
  if (!['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)) return outcome('blocked', 'event-not-authorized');
  if (env.GITHUB_RUN_ATTEMPT !== '1') return outcome('blocked', 'rerun-not-authorized');
  return null;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Conjunto exacto autorizado: solo Booking (por omisión) o Booking + Airbnb. No hay comodines ni listas libres.
export function authorizedScope(env) {
  const channels = env.ICAL_AUTOMATION_CHANNELS || 'booking';
  const booking = { id: POLICY.calendarId, channel: 'booking' };
  if (channels === 'booking') return { key: channels, marker: POLICY.effectiveStep, calendars: [booking] };
  if (channels !== 'booking,airbnb') fail('invalid-channel-scope');
  const id = env.ICAL_AUTOMATION_AIRBNB_CALENDAR_ID || '';
  if (!UUID.test(id) || id === POLICY.calendarId) fail('invalid-airbnb-calendar');
  return { key: channels, marker: POLICY.dualEffectiveStep, calendars: [booking, { id, channel: 'airbnb' }] };
}
function configuration(env, now) {
  const mode = env.ICAL_AUTOMATION_MODE || 'maintenance';
  if (!['maintenance', 'paused', 'canary', 'enabled'].includes(mode)) fail('invalid-mode');
  if (mode === 'maintenance' || mode === 'paused') return outcome(mode, 'explicit-no-invocation');
  if (!/^[a-f0-9]{40}$/.test(env.ICAL_AUTOMATION_APPROVED_SHA || '') ||
      env.ICAL_AUTOMATION_APPROVED_SHA !== env.GITHUB_SHA) fail('unapproved-revision');
  const armed = time(env.ICAL_AUTOMATION_ARMED_AT);
  if (!Number.isFinite(armed) || armed > now ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(env.ICAL_AUTOMATION_ARMED_AT || '')) fail('invalid-arming-time');
  if (!/^[1-9]\d*$/.test(env.GITHUB_RUN_ID || '')) fail('invalid-run-id');
  return { armed, sha: env.ICAL_AUTOMATION_APPROVED_SHA, canary: mode === 'canary', scope: authorizedScope(env) };
}
async function boundedJson(response, limit, code) {
  if (!response || response.status !== 200) fail(code);
  let raw = '', size = 0;
  const decoder = new TextDecoder();
  try {
    for await (const chunk of response.body || []) {
      size += chunk.byteLength;
      if (size > limit) fail('response-too-large');
      raw += decoder.decode(chunk, { stream: true });
    }
    raw += decoder.decode();
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof AutomationFault) throw error;
    fail('invalid-json-response');
  }
}
function githubClient(env, transport) {
  if (!env.GH_READ_TOKEN) fail('missing-github-read-token');
  return async path => {
    let response;
    try {
      response = await transport(`https://api.github.com/repos/${POLICY.repository}${path}`, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${env.GH_READ_TOKEN}`, Accept: 'application/vnd.github+json' },
      });
    } catch { fail('github-unavailable'); }
    return boundedJson(response, 2 * 1024 * 1024, 'github-http-error');
  };
}
async function liveControl(env, cfg, get, kind) {
  const filename = kind === 'watchdog' ? POLICY.watchdogWorkflow : POLICY.syncWorkflow;
  const [workflow, head, run] = await Promise.all([
    get(`/actions/workflows/${POLICY.syncWorkflow}`), get(`/git/ref/heads/${POLICY.branch}`),
    get(`/actions/runs/${env.GITHUB_RUN_ID}`),
  ]);
  if (workflow.state !== 'active') return outcome('paused', 'workflow-disabled');
  if (head.object?.sha !== cfg.sha) fail('default-branch-changed');
  if (!Number.isSafeInteger(run.id) || String(run.id) !== env.GITHUB_RUN_ID || run.head_sha !== cfg.sha ||
      run.head_branch !== POLICY.branch || run.event !== env.GITHUB_EVENT_NAME ||
      run.run_attempt !== 1 || run.path !== `.github/workflows/${filename}`) fail('run-context-mismatch');
  if (!Number.isFinite(time(run.created_at)) || time(run.created_at) < cfg.armed) {
    return outcome('blocked', 'queued-before-arming');
  }
  return { run };
}
// Green is insufficient: only a successful invocation AND conditional marker
// count. Maintenance/inspection/alert tests never create that marker.
async function previousInvocation(env, cfg, get, clock, current, observePending = false) {
  const list = await get(`/actions/workflows/${POLICY.syncWorkflow}/runs?branch=master&per_page=100`);
  if (!Array.isArray(list.workflow_runs) || !integer(list.total_count) ||
      list.total_count < list.workflow_runs.length || list.workflow_runs.length > 100) fail('invalid-run-history');
  const runs = list.workflow_runs;
  if (new Set(runs.map(r => r.id)).size !== runs.length) fail('duplicate-history-run');
  if (runs.some(r => !Number.isFinite(time(r.created_at)) || time(r.created_at) > clock())) fail('invalid-history-time');
  const candidates = runs.filter(r => String(r.id) !== env.GITHUB_RUN_ID &&
    time(r.created_at) >= cfg.armed && r.head_sha === cfg.sha)
    .sort((a, b) => time(b.created_at) - time(a.created_at) || b.id - a.id);
  let latest = null;
  for (const run of candidates) {
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || run.head_branch !== POLICY.branch ||
        !['schedule', 'workflow_dispatch'].includes(run.event) ||
        run.path !== `.github/workflows/${POLICY.syncWorkflow}`) fail('invalid-history-context');
    if (run.run_attempt !== 1) fail('history-rerun-unverifiable');
    if (run.status !== 'completed') {
      // Dispatch order is not guaranteed. A later queued run must not deadlock
      // this one, but a later running invocation is not safe to assume idle.
      const order = time(run.created_at) - time(current.created_at) || run.id - current.id;
      if (!observePending && !(order > 0 && run.status === 'queued')) {
        fail(order < 0 ? 'previous-run-still-pending' : 'concurrent-run-still-pending');
      }
      continue;
    }
    const page = await get(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    if (!Array.isArray(page.jobs) || !integer(page.total_count) || page.total_count > page.jobs.length) fail('incomplete-job-history');
    const jobs = page.jobs.filter(j => j.name === POLICY.invocationJob);
    if (jobs.length > 1) fail('duplicate-invocation-job');
    const job = jobs[0];
    if (!job) continue; // Complete job inventory proves invoke was not created.
    if (job.status !== 'completed') fail('previous-invocation-pending');
    const steps = job.steps || [];
    if (!Array.isArray(steps)) fail('invalid-invocation-steps');
    const named = name => steps.filter(s => s.name === name);
    const attempts = named(POLICY.attemptStep), markers = [...named(POLICY.effectiveStep), ...named(POLICY.dualEffectiveStep)], idle = named(POLICY.noPostStep);
    if (attempts.length > 1 || idle.length > 1 || new Set(markers.map(s => s.name)).size !== markers.length) fail('duplicate-invocation-evidence');
    const marked = markers.filter(s => s.conclusion === 'success');
    if (marked.length > 1) fail('contradictory-invocation-evidence');
    const effective = marked.length === 1, noPost = idle[0]?.conclusion === 'success';
    if (effective && noPost) fail('contradictory-invocation-evidence');
    if (job.conclusion === 'skipped') {
      if (steps.length) fail('contradictory-invocation-evidence');
      continue;
    }
    if (effective) {
      if (attempts[0]?.conclusion !== 'success' || job.conclusion !== 'success' || run.conclusion !== 'success') {
        return { incident: true, runId: run.id };
      }
      // Un éxito de otro conjunto de canales no acredita el actual: ampliar o reducir canales exige rearmar.
      if (marked[0].name !== cfg.scope.marker) fail('scope-changed-without-rearming');
    } else {
      // A skipped executor or explicit no-POST marker is positive evidence of
      // no request. Missing steps/marker, even on green jobs, are ambiguous.
      if (attempts[0]?.conclusion === 'skipped' && !noPost) continue;
      if (noPost && attempts[0]?.conclusion === 'success') continue;
      return { incident: true, runId: run.id };
    }
    const completed = time(marked[0].completed_at);
    if (!Number.isFinite(completed) || completed < cfg.armed || completed < time(run.created_at) || completed > clock()) fail('invalid-effective-time');
    // Scan the entire epoch: a later/older completed incident must not be
    // hidden by an otherwise valid success (including out-of-order execution).
    if (!latest || completed > latest.completed) latest = { incident: false, runId: run.id, completed };
  }
  if (list.total_count > runs.length && !runs.some(r => time(r.created_at) < cfg.armed)) fail('history-window-exhausted');
  return latest;
}
function validateResult(result) {
  if (result.status !== 'ok') fail(result.status === 'held' ? 'held-feed' : 'sync-not-ok');
  if (result.error || (result.warnings !== undefined && (!Array.isArray(result.warnings) || result.warnings.length))) fail('sync-warning');
  const counts = result.counts;
  if (!counts || COUNT_KEYS.some(key => !integer(counts[key])) || counts.held_empty_feed !== false) fail('invalid-sync-counts');
  if (counts.conflicts > 0) fail('conflicts-present');
  if (counts.pending_review > 0) fail('review-pending');
  if (counts.skipped_manual > 0) fail('manual-skips');
  return counts;
}
const COUNT_KEYS = ['inserted', 'updated', 'cancelled', 'revived', 'unchanged', 'skipped_manual', 'skipped_past', 'conflicts', 'pending_review'];
// Igualdad EXACTA de conjuntos: ni parciales, ni duplicados, ni ajenos. `scope` es el eco del servidor: prueba
// que el deployment servido aplicó la barrera previa a la escritura (uno anterior no lo devuelve).
export function validateSyncResponse(httpStatus, body, scope = authorizedScope({})) {
  if (httpStatus !== 200) fail('production-http-error');
  if (!body || body.ok !== true || !Array.isArray(body.results)) fail('invalid-sync-result');
  if (body.scope?.room_id !== POLICY.roomId || body.scope?.channels !== scope.key) fail('server-scope-not-enforced');
  const expected = scope.calendars.map(c => c.id), received = body.results.map(r => r?.calendar_id);
  if (received.some(id => !expected.includes(id))) fail('unexpected-calendar');
  if (new Set(received).size !== received.length) fail('duplicate-calendar-result');
  if (received.length !== expected.length || body.synced !== expected.length) fail('partial-sync-result');
  const all = body.results.map(validateResult);
  return Object.fromEntries(COUNT_KEYS.map(key => [key, all.reduce((sum, counts) => sum + counts[key], 0)]));
}
export async function evaluate({ kind, env, githubFetch, productionFetch, now }) {
  const clock = typeof now === 'function' ? now : () => now ?? Date.now();
  const denied = context(env);
  if (denied) return denied;
  if (!['guard', 'sync', 'watchdog'].includes(kind)) fail('invalid-command');
  const operation = env.GITHUB_EVENT_NAME === 'schedule' ? (kind === 'watchdog' ? 'check' : 'sync') : (env.ICAL_OPERATION || 'inspect');
  if (operation === 'inspect') return outcome('inspection', 'no-production-request');
  if (kind === 'watchdog' && operation === 'alert-test') return outcome('alert-test', 'synthetic-alert-test');
  if (operation !== (kind === 'watchdog' ? 'check' : 'sync')) fail('invalid-operation');
  const cfg = configuration(env, clock());
  if (cfg.state) return cfg;
  const get = githubClient(env, githubFetch);
  const control = await liveControl(env, cfg, get, kind);
  if (control.state) {
    if (kind === 'watchdog' && control.reason === 'workflow-disabled') fail('enabled-workflow-disabled');
    return control;
  }
  const previous = await previousInvocation(env, cfg, get, clock, control.run, kind === 'watchdog');
  if (previous?.incident) fail('circuit-open-previous-invocation');
  if (cfg.canary && previous) return outcome('canary-complete', 'one-invocation-already-validated');
  if (kind === 'watchdog') {
    if (!previous) {
      if (clock() - cfg.armed > POLICY.staleMs) fail('no-effective-success');
      return outcome('awaiting-first-success', 'arming-grace-not-health');
    }
    if (clock() - previous.completed > POLICY.staleMs) fail('effective-success-stale');
    return outcome('healthy', 'effective-success-observed', { scope: cfg.scope.key, successRun: previous.runId, lastEffectiveAt: new Date(previous.completed).toISOString() });
  }
  if (kind === 'guard') return outcome('ready', 'armed-and-reviewed');
  if (env.ICAL_CRON_URL !== POLICY.endpoint || !/^[a-f0-9]{64}$/.test(env.ICAL_CRON_TOKEN || '')) fail('invalid-production-configuration');
  // Live pause recheck for old queued contexts. An in-flight HTTP request cannot be undone.
  const finalControl = await get(`/actions/workflows/${POLICY.syncWorkflow}`);
  if (finalControl.state !== 'active') return outcome('paused', 'workflow-disabled-before-post');
  if (typeof productionFetch !== 'function') fail('missing-production-transport');
  const attemptStartedAt = new Date(clock()).toISOString();
  let response;
  try {
    response = await productionFetch(POLICY.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(65_000),
      headers: { Authorization: `Bearer ${env.ICAL_CRON_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: POLICY.roomId, calendars: cfg.scope.calendars }) });
  } catch { fail('production-result-ambiguous'); }
  // 409: el servidor detectó un conjunto distinto o aún no vencido y no escribió nada. El circuito se abre igual.
  if (response?.status === 409) fail('server-rejected-scope-before-write');
  if (!response || response.status !== 200) fail('production-http-error');
  if (!(response.headers.get('content-type') || '').includes('application/json')) fail('production-not-json');
  const body = await boundedJson(response, 64 * 1024, 'production-http-error');
  const counts = validateSyncResponse(response.status, body, cfg.scope);
  return { state: 'effective', reason: 'validated-h01-sync', effective: true, noPost: false, scope: cfg.scope.key, attemptStartedAt, counts };
}
export function safeFailure(error) {
  return outcome('rejected', error instanceof AutomationFault ? error.code : 'internal-error', { noPost: false });
}
export function exitCode(result) { return ['rejected', 'alert-test'].includes(result.state) ? 1 : 0; }
export function emit(result, env, write = appendFileSync, log = console.log) {
  log(JSON.stringify(result));
  if (env.GITHUB_OUTPUT) write(env.GITHUB_OUTPUT, `state=${result.state}\neffective=${result.effective}\nno_post=${result.noPost === true}\nscope=${result.scope ?? ''}\n`);
  if (env.GITHUB_STEP_SUMMARY) write(env.GITHUB_STEP_SUMMARY,
    `### iCal H01\n\nEstado: **${result.state}**. Motivo: ${result.reason}.\n\nSincronización efectiva en este paso: **${result.effective}**.\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try { result = await evaluate({ kind: process.argv[2], env: process.env, githubFetch: globalThis.fetch, productionFetch: globalThis.fetch }); }
  catch (error) { result = safeFailure(error); }
  emit(result, process.env);
  process.exitCode = exitCode(result);
}
