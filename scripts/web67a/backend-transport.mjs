// Node/CLI only. Never import from src/, WEB, or a browser bundle.
import { pathToFileURL } from 'node:url';

export const TESTING_ENDPOINT = 'https://reservaslb-testing.anduschile.com/api/public/reservation-requests';
const MAX_BODY_BYTES = 8_000;
const MAX_RESPONSE_BYTES = 16_000;
const fail = () => new Error('WEB67A_TRANSPORT_REJECTED');
const errors = new Set([
  'servicio_deshabilitado', 'solicitud_muy_grande', 'json_invalido', 'solicitud_invalida',
  'verificacion_requerida', 'verificacion_fallida', 'verificacion_no_disponible',
  'disponibilidad_no_verificable', 'no_disponible', 'fechas_invalidas', 'estadia_muy_larga',
  'tipo_invalido', 'datos_invalidos', 'demasiadas_solicitudes', 'rate_changed',
  'tarifa_no_aceptada', 'tarifa_no_disponible', 'error_interno',
]);
const fields = new Set(['check_in', 'check_out', 'room_type', 'adults', 'children', 'full_name',
  'email', 'phone', 'notes', 'idempotency_key', 'accepted_nightly_rate_clp', 'website',
  'body', 'campos_desconocidos']);

function containsSecret(value, secrets) {
  if (typeof value === 'string') return secrets.some(secret => secret && value.includes(secret));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => containsSecret(key, secrets) || containsSecret(item, secrets));
}

async function readLimited(stream, limit) {
  if (!stream) throw fail();
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limit) throw fail();
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sanitize(data, status) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail();
  const out = {};
  for (const key of ['reservation_id', 'nightly_rate_clp', 'nights', 'total_price_clp']) {
    if (data[key] === null) out[key] = null;
    else if (data[key] !== undefined) {
      if (!Number.isSafeInteger(data[key]) || data[key] <= 0) throw fail();
      out[key] = data[key];
    }
  }
  for (const [key, pattern] of Object.entries({
    code: /^[A-Za-z0-9-]{1,64}$/,
    check_in: /^\d{4}-\d{2}-\d{2}$/,
    check_out: /^\d{4}-\d{2}-\d{2}$/,
    room_type: /^(matrimonial|doble|triple|cuadruple)$/,
    hold_expires_at: /^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]{8,24}$/,
  })) {
    if (data[key] !== undefined) {
      if (typeof data[key] !== 'string' || !pattern.test(data[key])) throw fail();
      out[key] = data[key];
    }
  }
  if (status !== 201) {
    if (!errors.has(data.error)) throw fail();
    out.error = data.error;
    if (data.fields !== undefined) {
      if (!Array.isArray(data.fields) || !data.fields.every(field => fields.has(field))) throw fail();
      out.fields = data.fields;
    }
  }
  return out;
}

/** Explicit opt-in is a mechanical guard; it does not grant operational authorization. */
export function createBackendTransport({ execute = false, env = process.env, fetchImpl = fetch } = {}) {
  let attempts = 0;
  return async function forward({ url = TESTING_ENDPOINT, method = 'POST', body, authorize = true }) {
    try {
      // Exact string comparison also rejects credentials, ports, query, fragments and redirects.
      if (!execute || url !== TESTING_ENDPOINT || method !== 'POST' || attempts >= 4) throw fail();
      if (env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED === 'true') throw fail();
      const token = env.LB_WEB67A_TEST_AUTH_TOKEN;
      if (authorize && (typeof token !== 'string' || !token.trim())) throw fail();
      const raw = typeof body === 'string' ? body : JSON.stringify(body);
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_BODY_BYTES) throw fail();
      const payload = JSON.parse(raw);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || containsSecret(payload, [token])) throw fail();
      const headers = { 'content-type': 'application/json' };
      if (authorize) headers['x-lb-test-auth'] = token;
      attempts++;
      const response = await fetchImpl(TESTING_ENDPOINT, {
        method: 'POST', body: raw, headers, redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
      if (![201, 400, 409, 413, 429, 500, 503].includes(response.status) ||
          (response.url && response.url !== TESTING_ENDPOINT)) throw fail();
      const data = JSON.parse(await readLimited(response.body, MAX_RESPONSE_BYTES));
      if (containsSecret(data, [token, payload.turnstile_token])) throw fail();
      // No raw headers, cookies, response body, request data or error details cross this boundary.
      return { status: response.status, body: sanitize(data, response.status) };
    } catch {
      throw fail(); // Never propagate fetch errors that may include credentials or request data.
    }
  };
}

// Pass to context.route('**/api/public/reservation-requests**', handler) in Node Playwright.
export function createPlaywrightHandler(forward, { authorize = true } = {}) {
  return async route => {
    const request = route.request();
    try {
      if (request.headers()['x-lb-test-auth']) throw fail();
      const result = await forward({ url: request.url(), method: request.method(), body: request.postData(), authorize });
      await route.fulfill({ status: result.status, contentType: 'application/json', body: JSON.stringify(result.body) });
    } catch {
      await route.abort('blockedbyclient');
      throw fail();
    }
  };
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--execute-testing') {
    process.stdout.write('Preparado; sin red. Ejecución futura autorizada: --execute-testing; JSON por stdin.\n');
    return;
  }
  // stdin contains only a synthetic request including a fresh Turnstile token, never test auth.
  const body = await readLimited(process.stdin, MAX_BODY_BYTES);
  const result = await createBackendTransport({ execute: true })({ body });
  // CLI evidence excludes even sanitized free strings; full result is available in Node only.
  const { reservation_id, nightly_rate_clp, nights, total_price_clp, error } = result.body;
  process.stdout.write(JSON.stringify({ status: result.status, reservation_id, nightly_rate_clp, nights, total_price_clp, error }) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { process.stderr.write('WEB67A_TRANSPORT_REJECTED\n'); process.exitCode = 1; });
}
