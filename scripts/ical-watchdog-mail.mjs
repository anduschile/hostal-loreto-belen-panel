// Dedicated mail path. Never imports app mailers, contacts, DB or sync transport.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evaluate, POLICY, safeFailure } from './ical-automation.mjs';

export const MAIL_POLICY = Object.freeze({
  from: 'Hostal Loreto Belén <reservas@loretobelen.cl>',
  endpoint: 'https://api.resend.com/emails',
});
// Repositorio público: el destinatario único llega como secreto del Environment, nunca en el código.
const recipient = env => /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(env.ICAL_WATCHDOG_MAIL_TO || '') ? env.ICAL_WATCHDOG_MAIL_TO : null;

function mailGate(env) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === POLICY.repository &&
    env.GITHUB_REF === POLICY.ref && env.GITHUB_RUN_ATTEMPT === '1' &&
    ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID || '') &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') &&
    env.ICAL_WATCHDOG_MAIL_APPROVED_SHA === env.GITHUB_SHA &&
    env.ICAL_WATCHDOG_MAIL_ENABLED === 'true';
}

export async function observeAndNotify({ env, githubFetch, mailFetch, now }) {
  let observation;
  try {
    // No productionFetch is supplied: this entry point cannot invoke PANEL.
    observation = await evaluate({ kind: 'watchdog', env, githubFetch, now });
  } catch (error) { observation = safeFailure(error); }
  observation = { ...observation, noPost: true };
  // Preserve observer truth separately from workflow status. Green is NOT health.
  const result = { observation, delivery: 'not-needed', effective: false, noPost: true };
  // Reserva por clasificar: aviso al aparecer y un recordatorio diario (12:00–12:29 UTC, mañana en Chile). No es una detención.
  const at = new Date(typeof now === 'function' ? now() : now ?? Date.now());
  const review = observation.state === 'healthy' && (observation.review === 'new' ||
    (observation.review === 'pending' && at.getUTCHours() === 12 && at.getUTCMinutes() < 30));
  if (!review && !['alert-test', 'rejected'].includes(observation.state)) return result;
  if (!mailGate(env)) return { ...result, delivery: 'blocked' };
  const to = recipient(env);
  if (!to || !env.ICAL_WATCHDOG_RESEND_API_KEY || typeof mailFetch !== 'function') {
    return { ...result, delivery: 'not-configured' };
  }
  const synthetic = observation.state === 'alert-test';
  const payload = {
    from: MAIL_POLICY.from,
    to: [to],
    subject: synthetic ? 'PRUEBA — alerta sintética OTA H01' : review ? 'AVISO — reserva de canal por clasificar en H01' : 'ALERTA — watchdog OTA H01',
    text: [
      synthetic ? 'Prueba controlada; no es un incidente real.' :
        review ? 'Las fechas ya están bloqueadas y la sincronización continúa. Falta confirmar a qué reserva corresponden, en PANEL: Calendarios externos, Conciliación e incidencias.' : 'El watchdog detectó una condición que requiere revisión.',
      `Estado: ${observation.state}. Motivo: ${observation.reason}.`,
      'Este observador no ejecuta sincronizaciones ni accede a PANEL.',
      `Revisar: https://github.com/${POLICY.repository}/actions/runs/${env.GITHUB_RUN_ID}`,
      'Destinatario único autorizado durante pruebas: José. Confirmar recibido.',
    ].join('\n'),
  };
  // One bounded attempt; no redirects/retries/fallback recipients. A timeout may
  // have been accepted by the provider: inspect privately before any new dispatch.
  try {
    const response = await mailFetch(MAIL_POLICY.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${env.ICAL_WATCHDOG_RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': review ? `ical-review-${observation.successRun}-${at.toISOString().slice(0, 10)}` : `ical-watchdog-${env.GITHUB_RUN_ID}`,
      },
      body: JSON.stringify(payload),
    });
    // Never log provider responses, credentials or raw exceptions.
    if (response?.status !== 200) return { ...result, delivery: 'unconfirmed' };
    const reader = response.body?.getReader();
    if (!reader) return { ...result, delivery: 'unconfirmed' };
    let raw = '', size = 0;
    try {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4096) return { ...result, delivery: 'unconfirmed' };
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
      const body = JSON.parse(raw);
      return { ...result, delivery: typeof body.id === 'string' && /^[a-f0-9-]{36}$/.test(body.id) ? 'accepted' : 'unconfirmed' };
    } finally { await reader.cancel().catch(() => {}); }
  } catch { return { ...result, delivery: 'unconfirmed' }; }
}

export function report(result, env, write = appendFileSync, log = console.log) {
  log(JSON.stringify(result));
  if (env.GITHUB_OUTPUT) write(env.GITHUB_OUTPUT,
    `observation=${result.observation.state}\ndelivery=${result.delivery}\neffective=false\nno_post=true\n`);
  if (env.GITHUB_STEP_SUMMARY) write(env.GITHUB_STEP_SUMMARY,
    `### Watchdog H01\n\nObservación: **${result.observation.state}** (${result.observation.reason}).\n\nCorreo: **${result.delivery}**. accepted solo acredita aceptación del proveedor, no recepción.\n\nSin invocación PANEL. El estado verde del workflow no acredita salud ni entrega.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await observeAndNotify({ env: process.env, githubFetch: globalThis.fetch, mailFetch: globalThis.fetch });
    report(result, process.env);
  } catch {
    console.log('{"observation":"unavailable","delivery":"unconfirmed","noPost":true}');
  }
  // Expected incidents/mail failures are data, never native failure broadcasts.
  process.exitCode = 0;
}
