import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, openWorkbook } from './workbook.js';

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
const dataDirectory = resolve(projectDirectory, process.env.LABAUTO_DATA_DIR ?? '.local-data');
const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 8888);
const pin = process.env.LABAUTO_PIN ?? '1234';
const sessionName = 'labauto_session';
const sessionSeconds = 30 * 24 * 60 * 60;
const attemptLimit = 5;
const attemptWindow = 5 * 60 * 1000;
const maxBodyBytes = 16 * 1024;
const demoReceipt = { liters: 42.6, netAmount: 58.74, document: 'DEMO-014' };

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

let attempts = { count: 0, reset: 0 };
const revokedSessions = new Map();

if (!/^\d{4}$/u.test(pin)) throw new Error('LABAUTO_PIN jābūt tieši četriem cipariem.');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT jābūt diapazonā 0–65535.');

const workbook = await openWorkbook(dataDirectory);
const keyPath = join(dataDirectory, 'session.key');
try {
  await writeFile(keyPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const secret = (await readFile(keyPath, 'utf8')).trim();
if (!/^[0-9a-f]{64}$/u.test(secret)) throw new Error('Lokālā sesijas atslēga nav derīga.');
const signingKey = createHmac('sha256', Buffer.from(secret, 'hex')).update(pin).digest();

function headers() {
  return {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
}

function sendJson(response, status, data, extra = {}) {
  response.writeHead(status, { ...headers(), 'Content-Type': 'application/json; charset=utf-8', ...extra });
  response.end(JSON.stringify(data));
}

function sign(value) {
  return createHmac('sha256', signingKey).update(value).digest('base64url');
}

function sessionCookie(value, maxAge) {
  return sessionName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge;
}

function issueSession() {
  const expiry = Math.floor(Date.now() / 1000) + sessionSeconds;
  const nonce = randomBytes(16).toString('base64url');
  const value = expiry + '.' + nonce;
  return sessionCookie(value + '.' + sign(value), sessionSeconds);
}

function activeSession(request) {
  const item = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(sessionName + '='));
  const match = /^(\d{10})\.([a-zA-Z0-9_-]{22})\.([a-zA-Z0-9_-]{43})$/u.exec(item?.slice(sessionName.length + 1) ?? '');
  if (!match) return null;
  const [, expiry, nonce, signature] = match;
  const seconds = Number(expiry);
  if (seconds <= Math.floor(Date.now() / 1000) || revokedSessions.has(nonce)) return null;

  const expected = sign(expiry + '.' + nonce);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? { nonce, seconds } : null;
}

function removeExpiredRevocations() {
  const now = Math.floor(Date.now() / 1000);
  for (const [nonce, expiry] of revokedSessions) {
    if (expiry <= now) revokedSessions.delete(nonce);
  }
}

async function bodyAsJson(request, maxBytes = maxBodyBytes) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Pieprasījumam jābūt JSON formātā.');
  }

  const buffers = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new ApiError(413, 'Pieprasījums ir pārāk liels.');
    }
    buffers.push(chunk);
  }

  try {
    const data = JSON.parse(Buffer.concat(buffers).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new ApiError(400, 'Pieprasījuma datus nevar nolasīt.');
  }
}

async function login(request, response) {
  const now = Date.now();
  if (attempts.reset <= now) attempts = { count: 0, reset: now + attemptWindow };
  if (attempts.count >= attemptLimit) {
    return sendJson(response, 429, { error: 'Pārāk daudz PIN mēģinājumu. Pagaidi dažas minūtes.' }, {
      'Retry-After': String(Math.ceil((attempts.reset - now) / 1000)),
    });
  }

  // Reserve the attempt before reading the body so parallel requests share the same limit.
  attempts.count += 1;
  const { pin: value } = await bodyAsJson(request);
  if (typeof value !== 'string' || !/^\d{4}$/u.test(value) ||
      !timingSafeEqual(Buffer.from(value), Buffer.from(pin))) {
    throw new ApiError(401, 'PIN kods nav pareizs.');
  }

  attempts = { count: 0, reset: 0 };
  return sendJson(response, 200, { authenticated: true }, { 'Set-Cookie': issueSession() });
}

async function api(request, response, route) {
  const method = request.method;
  const session = activeSession(request);
  if (method === 'GET' && route === '/api/session') {
    return sendJson(response, 200, { authenticated: Boolean(session) });
  }
  if (method === 'POST' && route === '/api/login') return login(request, response);
  if (method === 'POST' && route === '/api/logout') {
    if (session) {
      removeExpiredRevocations();
      revokedSessions.set(session.nonce, session.seconds);
    }
    return sendJson(response, 200, { authenticated: false }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (!session) throw new ApiError(401, 'Lai turpinātu, ievadi PIN kodu.');
  if (method === 'GET' && route === '/api/data') {
    return sendJson(response, 200, await workbook.read());
  }
  if (method === 'POST' && route === '/api/trips') {
    const body = await bodyAsJson(request);
    return sendJson(response, 200, { trip: await workbook.save(body) });
  }
  if (method === 'POST' && route === '/api/receipt-demo') {
    return sendJson(response, 200, demoReceipt);
  }
  if (method === 'POST' && route === '/api/receipt-extract') {
    const body = await bodyAsJson(request, 8 * 1024 * 1024);
    if (!process.env.GEMINI_API_KEY) throw new ApiError(503, 'Lokālajā demo nav iestatīts GEMINI_API_KEY. Vari aizpildīt čeku laukus manuāli.');
    if (typeof body.image !== 'string' || !body.image) throw new ApiError(400, 'Čeka attēls nav derīgs.');
    const mimeType = /^image\/(?:jpeg|png|webp|heic|heif)$/u.test(String(body.mimeType ?? '')) ? body.mimeType : 'image/jpeg';
    const prompt = 'Atbildi tikai ar JSON objektu {"date":"YYYY-MM-DD","liters":number,"netAmount":number,"document":"string"}. Nolasiet no čeka datumu, litrus, summu bez PVN un dokumenta numuru. Ja vērtība nav skaidri redzama, izmanto null; neizdomā trūkstošus datus.';
    const gemini = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(process.env.GEMINI_MODEL ?? 'gemini-2.0-flash') + ':generateContent?key=' + encodeURIComponent(process.env.GEMINI_API_KEY), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: body.image } }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
    });
    const result = await gemini.json().catch(() => ({}));
    if (!gemini.ok) throw new ApiError(502, 'Čeka nolasīšana neizdevās.');
    const text = result.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text ?? '';
    try { return sendJson(response, 200, JSON.parse(text)); } catch { throw new ApiError(502, 'AI atgrieza nederīgus čeka datus.'); }
  }
  if (method === 'POST' && route === '/api/simulation-save') {
    throw new ApiError(503, 'Lokālais demo nesaglabā simulācijas rindas Google Sheet. Izmanto publicēto Netlify versiju.');
  }
  throw new ApiError(404, 'Pieprasītā darbība nav pieejama.');
}

async function handle(request, response) {
  const receivedHost = request.headers.host?.toLowerCase();
  const { port: boundPort } = server.address();
  if (receivedHost !== 'localhost:' + boundPort && receivedHost !== host + ':' + boundPort) {
    throw new ApiError(403, 'LabAuto demo ir pieejams tikai šajā datorā.');
  }
  const route = new URL(request.url, 'http://' + receivedHost).pathname;
  if (route.startsWith('/api/')) {
    if ((request.headers.origin && request.headers.origin !== 'http://' + receivedHost) ||
        request.headers['sec-fetch-site'] === 'cross-site') {
      throw new ApiError(403, 'Pieprasījums no citas vietnes netika pieņemts.');
    }
    return api(request, response, route);
  }

  const file = staticFiles.get(route);
  if (!file || (request.method !== 'GET' && request.method !== 'HEAD')) {
    throw new ApiError(404, 'Lapa nav atrasta.');
  }
  const [filename, contentType] = file;
  const content = await readFile(join(projectDirectory, 'public', filename));
  response.writeHead(200, { ...headers(), 'Content-Type': contentType, 'Content-Length': content.length });
  response.end(request.method === 'HEAD' ? undefined : content);
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    if (error instanceof ApiError) {
      return sendJson(response, error.status, { error: error.message, code: error.code });
    }
    console.error(error);
    return sendJson(response, 500, { error: 'Darbību neizdevās pabeigt. Mēģini vēlreiz.' });
  });
});

server.listen(port, host, () => {
  console.log('LabAuto lokālais demo pieejams http://' + host + ':' + server.address().port);
});
