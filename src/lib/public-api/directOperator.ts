// Server-rendered, private testing operator. No capability exists in this HTML.
import { randomBytes } from "node:crypto";
import { DIRECT_TEST } from "./directTest";

export const DIRECT_HUMAN_PROTOCOL = "lb-release02-human/v1";

// A literal script avoids serializing transpiler helpers into the browser page.
// Only the pinned WEB window can prepare; only a trusted button click can issue.
export const DIRECT_OPERATOR_SCRIPT = String.raw`(() => {
 'use strict';
 const status = document.getElementById('status');
 const summary = document.getElementById('summary');
 const authorize = document.getElementById('authorize');
 const cancel = document.getElementById('cancel');
 authorize.disabled = true;
 let state = 'waiting', requestId = null, frozen = null, spent = false, aborter = null;
 const peer = window.opener;
 const reasons = ['invalid-message','invalid-request','unsupported-state','widget-failed',
  'expired','cancelled','operator-closed','issuance-failed','transfer-failed'];
 const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
 function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
   Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
 }
 function send(type, extra) {
  if (!peer || peer.closed) throw new Error('peer-closed');
  const message = { protocol: config.protocol, type };
  if (requestId) message.request_id = requestId;
  peer.postMessage(Object.assign(message, extra || {}), config.web);
 }
 function stop(reason, notify = true) {
  if (state === 'closed') return;
  state = 'closed'; authorize.disabled = true; frozen = null;
  if (aborter) aborter.abort();
  summary.textContent = '';
  status.textContent = 'Prueba detenida. No reintentar; solicitar el cierre al operador.';
  if (notify && requestId) { try { send('abort', { reason }); } catch {} }
 }
 function validForm(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const required = ['check_in','check_out','room_type','adults','children','full_name',
   'email','accepted_nightly_rate_clp','idempotency_key'];
  const allowed = required.concat(['phone','notes','website']);
  if (!required.every(k => Object.hasOwn(value,k)) ||
      Object.keys(value).some(k => !allowed.includes(k))) return false;
  if (Object.values(value).some(v => typeof v !== 'string' &&
      !(typeof v === 'number' && Number.isFinite(v)))) return false;
  if (typeof value.full_name !== 'string' || !/^PRUEBA LB-RELEASE-02(?: |$)/.test(value.full_name) ||
      typeof value.email !== 'string' || !/^lb-release02[.+a-z0-9-]*@example\.invalid$/.test(value.email) ||
      typeof value.idempotency_key !== 'string' || !uuid.test(value.idempotency_key)) return false;
  if (Object.hasOwn(value,'website') && value.website !== '') return false;
  return JSON.stringify(value).length <= 6000;
 }
 if (window !== window.top || location.origin !== config.panel || location.search ||
     location.hash || !peer || peer === window || peer.closed) {
  stop('invalid-message', false); return;
 }
 window.addEventListener('message', event => {
  if (event.origin !== config.web || event.source !== peer || state === 'closed') return;
  const message = event.data;
  if (!message || message.protocol !== config.protocol) return;
  if (state === 'waiting') {
   if (!exactKeys(message,['protocol','type','request_id','request']) ||
       message.type !== 'prepare' || typeof message.request_id !== 'string' || !uuid.test(message.request_id)) {
    stop('invalid-message', false); return;
   }
   requestId = message.request_id;
   if (!validForm(message.request)) { stop('invalid-request'); return; }
   // Copy values exactly: optional presence, spaces and case are part of binding.
   frozen = Object.freeze(JSON.parse(JSON.stringify(message.request)));
   summary.textContent = JSON.stringify(frozen, null, 2);
   state = 'prepared';
   status.textContent = 'Revisa estos datos. Resuelve Turnstile personalmente en WEB antes de autorizar.';
   try { send('prepared'); } catch { stop('transfer-failed'); }
   return;
  }
  if (message.request_id !== requestId) return;
  if (message.type === 'abort') {
   if (!exactKeys(message,['protocol','type','request_id','reason']) ||
       !reasons.includes(message.reason)) { stop('invalid-message'); return; }
   stop(message.reason, false); return;
  }
  if (state === 'prepared' && message.type === 'widget-ready' &&
      exactKeys(message,['protocol','type','request_id','success']) && message.success === true) {
   state = 'widget-ready'; authorize.disabled = false;
   status.textContent = 'WEB informa éxito del widget. Revisa el resumen y autoriza una sola vez.';
   return;
  }
  // Never renew, accept another form, or authorize on receipt of a message.
  if (state !== 'finished') stop('unsupported-state');
 });
 authorize.addEventListener('click', async event => {
  if (!event.isTrusted || state !== 'widget-ready' || spent || !frozen) return;
  if (peer.closed) { stop('operator-closed', false); return; }
  spent = true; state = 'issuing'; authorize.disabled = true;
  status.textContent = 'Solicitando una autorización. No recargar ni repetir.';
  const body = JSON.stringify({ request: frozen, ttl_seconds: 300 });
  aborter = new AbortController();
  const timer = window.setTimeout(() => { stop('issuance-failed'); }, 10000);
  let grant = null;
  try {
   const response = await fetch(config.endpoint, { method: 'POST',
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body, signal: aborter.signal });
   if (state !== 'issuing') return;
   if (response.status !== 201) throw new Error('issuance-failed');
   grant = await response.json();
   if (state !== 'issuing') return;
   if (!exactKeys(grant,['authorization','expires_at']) ||
       typeof grant.authorization !== 'string' || !/^[a-f0-9]{64}$/.test(grant.authorization) ||
       typeof grant.expires_at !== 'string' || !Number.isFinite(Date.parse(grant.expires_at))) {
    throw new Error('issuance-failed');
   }
   send('authorization', { authorization: grant.authorization, expires_at: grant.expires_at });
   state = 'finished'; frozen = null; summary.textContent = '';
   status.textContent = 'Autorización enviada a WEB. Vuelve allí para el único envío manual.';
  } catch { stop('issuance-failed'); }
  finally { grant = null; window.clearTimeout(timer); aborter = null; }
 });
 cancel.addEventListener('click', event => { if (event.isTrusted) stop('cancelled'); });
 window.addEventListener('pagehide', () => {
  if (state !== 'finished') stop('operator-closed');
  frozen = null;
 });
 try { send('ready'); } catch { stop('transfer-failed', false); }
})();`;

export function directOperatorPage(): { html: string; headers: Record<string, string> } {
    const nonce = randomBytes(18).toString("base64"); // CSP nonce, never a grant.
    const config = JSON.stringify({
        panel: DIRECT_TEST.panel,
        web: DIRECT_TEST.web,
        endpoint: "/api/testing/direct-authorization",
        protocol: DIRECT_HUMAN_PROTOCOL,
    }).replace(/</g, "\\u003c");
    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Autorizar prueba sintética — PANEL testing</title>
<style nonce="${nonce}">body{font:16px system-ui;max-width:760px;margin:2rem auto;padding:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f4;padding:1rem}button{padding:.75rem;margin:.5rem .5rem .5rem 0}button:disabled{opacity:.5}</style></head>
<body><h1>Autorizar prueba sintética</h1>
<p>Solo testing. Una autorización y un envío; la actividad comercial sigue cerrada.</p>
<p id="status" role="status">Esperando conexión con la ventana WEB de la prueba.</p>
<pre id="summary" aria-label="Formulario exacto de prueba"></pre>
<button id="authorize" type="button" disabled>Autorizar este formulario una vez</button>
<button id="cancel" type="button">Cancelar prueba</button>
<script nonce="${nonce}">const config=Object.freeze(${config});${DIRECT_OPERATOR_SCRIPT}</script>
</body></html>`;
    return { html, headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store, private",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    } };
}
