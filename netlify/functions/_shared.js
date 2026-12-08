import { createHash, createHmac, randomBytes } from 'node:crypto';

const API_ROOT = 'https://sheets.googleapis.com/v4/spreadsheets';
const SESSION_COOKIE = 'labauto_session';
const SESSION_DAYS = 30;
const MAX_BODY_BYTES = 16 * 1024;

export class FunctionError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export function handleError(error) {
  if (error instanceof FunctionError) return json({ error: error.message, code: error.code }, error.status);
  console.error(error);
  return json({ error: 'Darbību neizdevās pabeigt. Mēģini vēlreiz.' }, 500);
}

export async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new FunctionError(415, 'Pieprasījumam jābūt JSON formātā.');
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new FunctionError(413, 'Pieprasījums ir pārāk liels.');
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new FunctionError(400, 'Pieprasījuma datus nevar nolasīt.');
  }
}

function config() {
  const required = ['APP_PIN', 'SESSION_SECRET'];
  for (const name of required) {
    if (!process.env[name]) throw new FunctionError(500, `Netlify iestatījumā trūkst ${name}.`);
  }
  if (!/^\d{4}$/u.test(process.env.APP_PIN)) throw new FunctionError(500, 'APP_PIN jābūt četriem cipariem.');
  if (process.env.SESSION_SECRET.length < 32) throw new FunctionError(500, 'SESSION_SECRET ir pārāk īss.');
  return process.env;
}

function cookieValue(request) {
  return (request.headers.get('cookie') ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1) ?? '';
}

function signature(value, secret) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function session(request) {
  const env = config();
  const match = /^(\d{10})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/u.exec(cookieValue(request));
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return null;
  const unsigned = `${match[1]}.${match[2]}`;
  return signature(unsigned, env.SESSION_SECRET) === match[3] ? { expiry: Number(match[1]) } : null;
}

export function requireSession(request) {
  if (!session(request)) throw new FunctionError(401, 'Lai turpinātu, ievadi PIN kodu.');
}

export function issueCookie() {
  const env = config();
  const expiry = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const nonce = randomBytes(16).toString('base64url');
  const unsigned = `${expiry}.${nonce}`;
  const value = `${unsigned}.${signature(unsigned, env.SESSION_SECRET)}`;
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

export function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function authHeaders() {
  const env = config();
  if (!env.GOOGLE_SHEET_ID || !env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_PRIVATE_KEY) {
    throw new FunctionError(500, 'Google Sheets savienojuma iestatījumi nav pilnīgi.');
  }
  return env;
}

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const key = env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n');
  const { createSign } = await import('node:crypto');
  const sign = createSign('RSA-SHA256');
  sign.update(`${header}.${claim}`);
  sign.end();
  const assertion = `${header}.${claim}.${sign.sign(key, 'base64url')}`;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) throw new FunctionError(502, 'Google autorizācija neizdevās. Pārbaudi servisa konta atslēgu.');
  const data = await response.json();
  if (!data.access_token) throw new FunctionError(502, 'Google neatgrieza piekļuves žetonu.');
  return data.access_token;
}

export async function googleRequest(path, options = {}) {
  const env = authHeaders();
  const token = await accessToken(env);
  const response = await fetch(`${API_ROOT}${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Google Sheets response', response.status, body);
    throw new FunctionError(502, 'Google Sheet pieprasījums neizdevās. Pārbaudi tabulas ID un servisa konta piekļuvi.');
  }
  return body;
}

function encodeRange(title, range) {
  return encodeURIComponent(`'${title.replaceAll("'", "''")}'!${range}`);
}

function text(value) {
  return value == null ? '' : String(value).trim();
}

function isoDate(value) {
  const input = text(value);
  const lv = input.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/u);
  if (lv) return `${lv[3]}-${lv[2].padStart(2, '0')}-${lv[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/u.test(input) ? input : '';
}

function number(value) {
  const input = String(value ?? '').trim();
  if (!input) return null;
  const parsed = Number(input.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseSheet(title, rows, sheetId) {
  const header = rows[2] ?? [];
  const isVehicle = text(header[1]).toLocaleLowerCase('lv').includes('dat') &&
    text(header[2]).toLocaleLowerCase('lv').includes('šof') &&
    text(header[5]).toLocaleLowerCase('lv').includes('odometr');
  if (!isVehicle) return null;

  const entries = [];
  const occupiedRows = [];
  let lastFormulaRow = null;
  for (let index = 3; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    if (row.slice(1, 9).some((value) => text(value))) occupiedRows.push(index + 1);
    if (row.slice(9, 14).some((value) => text(value))) lastFormulaRow = index + 1;
    const date = isoDate(row[1]);
    const driver = text(row[2]);
    const purpose = text(row[3]);
    const route = text(row[4]);
    const odometer = number(row[5]);
    if (!date && odometer == null) continue;
    entries.push({ row: index + 1, date, driver, purpose, route, odometer, kilometers: number(row[10]) });
  }
  const last = entries.filter((entry) => entry.date || entry.odometer != null).at(-1);
  return { title, sheetId, entries, occupiedRows, lastFormulaRow, lastRow: last?.row ?? 3, odometer: last?.odometer ?? null };
}

export async function workbook() {
  const env = authHeaders();
  const metadata = await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}?fields=sheets(properties(sheetId,title))`);
  const sheets = metadata.sheets?.map((sheet) => ({ title: sheet.properties.title, sheetId: sheet.properties.sheetId })).filter((sheet) => sheet.title && Number.isInteger(sheet.sheetId)) ?? [];
  if (sheets.length === 0) throw new FunctionError(502, 'Google Sheet nesatur cilnes.');
  const query = sheets.map(({ title }) => `ranges=${encodeRange(title, 'A:N')}`).join('&');
  const values = await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values:batchGet?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE&${query}`);
  const parsed = (values.valueRanges ?? []).map((range, index) => parseSheet(sheets[index].title, range.values ?? [], sheets[index].sheetId)).filter(Boolean);
  const drivers = new Map();
  const recent = [];
  for (const vehicle of parsed) {
    for (const entry of vehicle.entries) {
      if (entry.driver) {
        const existing = drivers.get(entry.driver) ?? { purposes: new Map(), routes: new Map() };
        if (entry.purpose) existing.purposes.set(entry.purpose, (existing.purposes.get(entry.purpose) ?? 0) + 1);
        if (entry.route) existing.routes.set(entry.route, (existing.routes.get(entry.route) ?? 0) + 1);
        drivers.set(entry.driver, existing);
      }
      if (entry.date && entry.driver) recent.push({ vehicle: vehicle.title, vehicleId: vehicle.title, ...entry });
    }
  }
  const suggestions = (map) => [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'lv')).map(([value]) => value).slice(0, 6);
  return {
    sheetId: env.GOOGLE_SHEET_ID,
    parsed,
    output: {
      vehicles: parsed.map((vehicle) => ({ id: vehicle.title, name: vehicle.title, odometer: vehicle.odometer, lastRow: vehicle.lastRow })),
      drivers: [...drivers.keys()].sort((a, b) => a.localeCompare(b, 'lv')),
      history: Object.fromEntries([...drivers.entries()].map(([name, value]) => [name, { purposes: suggestions(value.purposes), routes: suggestions(value.routes) }])),
      recent: recent.sort((a, b) => b.row - a.row).slice(0, 20),
    },
  };
}

export function cleanTrip(body) {
  const date = text(body.date);
  const driver = text(body.driver);
  const purpose = text(body.purpose);
  const route = text(body.route);
  const odometer = number(body.odometer);
  if (!body.vehicleId || !date || !driver || !purpose || !route || !Number.isSafeInteger(odometer)) throw new FunctionError(400, 'Aizpildi visus obligātos brauciena laukus.');
  if (body.fuel != null && (!Number.isFinite(body.fuel.liters) || !Number.isFinite(body.fuel.netAmount) || !text(body.fuel.document))) throw new FunctionError(400, 'Pārbaudi degvielas uzpildes laukus.');
  return { date, driver, purpose, route, odometer, fuel: body.fuel ?? null };
}

export { API_ROOT, SESSION_COOKIE };
