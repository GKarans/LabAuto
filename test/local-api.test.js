import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
const pin = '7358';

function waitForServer(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => finish(new Error('Server did not start: ' + output)), 6000);

    function finish(error, url) {
      clearTimeout(timer);
      child.stdout.off('data', onOutput);
      child.stderr.off('data', onOutput);
      child.off('error', finish);
      child.off('exit', onExit);
      if (error) reject(error);
      else resolve(url);
    }

    function onOutput(chunk) {
      output += chunk;
      const url = output.match(/(http:\/\/127\.0\.0\.1:[1-9]\d*)\r?\n/u)?.[1];
      if (url) finish(undefined, url);
    }

    function onExit(code) {
      finish(new Error(`Server exited with ${code}: ${output}`));
    }

    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.once('error', finish);
    child.once('exit', onExit);
  });
}

async function startDemo(t) {
  const tempRoot = await realpath(tmpdir());
  const directory = await mkdtemp(join(tempRoot, 'labauto-api-'));
  const workbookFile = join(directory, 'sheets.json');
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectDirectory,
    env: { ...process.env, PORT: '0', LABAUTO_PIN: pin, LABAUTO_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close').catch(() => {});
  t.after(async () => {
    child.kill();
    await closed;
    const cleanupPath = await realpath(directory);
    assert.equal(dirname(cleanupPath), tempRoot);
    await rm(cleanupPath, { recursive: true, force: true });
  });
  const url = await waitForServer(child);

  async function request(path, { body, cookie } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, headers: response.headers, json: await response.json() };
  }

  async function readWorkbook() {
    return JSON.parse(await readFile(workbookFile, 'utf8'));
  }

  async function editWorkbook(edit) {
    const workbook = await readWorkbook();
    edit(workbook);
    await writeFile(workbookFile, JSON.stringify(workbook));
  }

  async function login() {
    const response = await request('login', { body: { pin } });
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { authenticated: true });
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/iu);
    assert.match(setCookie, /(?:^|;\s*)SameSite=Strict(?:;|$)/iu);
    const cookie = setCookie.split(';')[0];
    return (path, body) => request(path, { body, cookie });
  }

  return { request, readWorkbook, editWorkbook, login };
}

function vehicle(records, id = 'furgons') {
  return records.find((item) => item.id === id);
}

function exampleTrip(vehicle, changes = {}) {
  return {
    requestId: randomUUID(),
    vehicleId: vehicle.id,
    expectedLastRow: vehicle.lastRow,
    expectedOdometer: vehicle.odometer,
    confirmOdometer: false,
    date: '2026-12-08',
    driver: 'Demo šoferis',
    purpose: 'Piegāde',
    route: 'Rīga – Ādaži – Rīga',
    odometer: (vehicle.odometer ?? 0) + 35,
    ...changes,
  };
}

test('PIN gate protects workbook, trip writes and the receipt demo', async (t) => {
  const { request, login } = await startDemo(t);
  assert.deepEqual((await request('session')).json, { authenticated: false });
  assert.equal((await request('data')).status, 401);
  assert.equal((await request('trips', { body: {} })).status, 401);
  assert.equal((await request('receipt-demo', { body: {} })).status, 401);
  assert.equal((await request('login', { body: { pin: '1234' } })).status, 401);

  const api = await login();
  assert.deepEqual((await api('session')).json, { authenticated: true });
  const receipt = await api('receipt-demo', {});
  assert.equal(receipt.status, 200);
  assert.ok(Number.isFinite(receipt.json.liters) && receipt.json.liters > 0);
  assert.ok(Number.isFinite(receipt.json.netAmount) && receipt.json.netAmount >= 0);
  assert.match(receipt.json.document, /^DEMO-/u);

  assert.deepEqual((await api('logout', {})).json, { authenticated: false });
  assert.equal((await api('data')).status, 401);
});

test('uses history across vehicles and only writes B–I of the next trip row', async (t) => {
  const { login, editWorkbook, readWorkbook } = await startDemo(t);
  const api = await login();
  await editWorkbook((workbook) => {
    const rows = vehicle(workbook.vehicles).rows;
    rows[7].M = '=L7*2';
    rows[8] = { A: 5, K: '=F8-J8' };
  });
  const before = await readWorkbook();
  const { json: data } = await api('data');
  assert.ok(data.drivers.includes('Demo šoferis'));
  assert.ok(data.history['Demo šoferis'].routes.includes('Rīga – Sigulda – Rīga'));
  assert.ok(data.history['Demo šoferis'].routes.includes('Rīga – Bauska – Rīga'));
  assert.equal(vehicle(data.vehicles).lastRow, 6);

  const trip = exampleTrip(vehicle(data.vehicles), { fuel: { liters: 42.6, netAmount: 58.74, document: '007/1' } });
  const saved = await api('trips', trip);
  assert.ok(saved.status >= 200 && saved.status < 300);
  assert.equal(saved.json.trip.row, 7);
  assert.equal(saved.json.trip.kilometers, 35);
  const after = await readWorkbook();
  const { rows } = vehicle(before.vehicles);
  assert.deepEqual(vehicle(after.vehicles).rows, {
    ...rows,
    7: {
      ...rows[7], B: trip.date, C: trip.driver, D: trip.purpose, E: trip.route, F: trip.odometer,
      G: 42.6, H: 58.74, I: '007/1',
    },
  });
  assert.deepEqual(after.vehicles.slice(1), before.vehicles.slice(1));
});

test('manual changes update the last physical row and invalidate stale drafts', async (t) => {
  const { login, editWorkbook, readWorkbook } = await startDemo(t);
  const api = await login();
  const firstView = (await api('data')).json;
  await editWorkbook((workbook) => {
    const rows = vehicle(workbook.vehicles).rows;
    rows[6].F = 39562;
    rows[11] = { B: '01.12.2026.', C: 'Demo šoferis', D: 'Labojums', E: 'Rīga', F: 39475 };
  });
  const stale = await api('trips', exampleTrip(vehicle(firstView.vehicles)));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'STALE_TRIP');

  const secondView = (await api('data')).json;
  const selected = vehicle(secondView.vehicles);
  assert.equal(selected.lastRow, 11);
  assert.equal(selected.odometer, 39475);
  const trip = exampleTrip(selected, { odometer: 39463 });
  const warn = await api('trips', trip);
  assert.equal(warn.status, 400);
  assert.equal(warn.json.code, 'ODOMETER_CONFIRMATION_REQUIRED');

  const saved = await api('trips', { ...trip, confirmOdometer: true });
  assert.equal(saved.json.trip.row, 12);
  assert.equal(saved.json.trip.kilometers, -12);
  const stored = vehicle((await readWorkbook()).vehicles).rows[12];
  assert.deepEqual([stored.G, stored.H, stored.I], ['', '', '']);
});

test('refuses to overwrite a manually filled cell in the next trip row', async (t) => {
  const { login, editWorkbook, readWorkbook } = await startDemo(t);
  const api = await login();
  await editWorkbook((workbook) => {
    vehicle(workbook.vehicles).rows[7].E = 'Manuāli ievadīts maršruts';
  });
  const before = await readWorkbook();
  const { json: data } = await api('data');
  const saved = await api('trips', exampleTrip(vehicle(data.vehicles)));
  assert.equal(saved.status, 409);
  assert.equal(saved.json.code, 'ROW_NOT_EMPTY');
  assert.deepEqual(await readWorkbook(), before);
});

test('serializes competing writes and returns the original row on retry', async (t) => {
  const { login, readWorkbook } = await startDemo(t);
  const api = await login();
  const { json: data } = await api('data');
  const selected = vehicle(data.vehicles);
  const requests = [exampleTrip(selected), exampleTrip(selected, { route: 'Rīga – Baltezers' })];
  const responses = await Promise.all(requests.map((trip) => api('trips', trip)));
  const winner = responses.findIndex((response) => response.status >= 200 && response.status < 300);
  assert.notEqual(winner, -1);
  assert.equal(responses[1 - winner].status, 409);
  assert.equal(responses[1 - winner].json.code, 'STALE_TRIP');

  const replay = await api('trips', requests[winner]);
  assert.deepEqual(replay.json.trip, responses[winner].json.trip);
  const rows = vehicle((await readWorkbook()).vehicles).rows;
  assert.equal(rows[7].E, requests[winner].route);
  assert.equal(rows[8], undefined);
});

test('empty auto tabs ignore header rows', async (t) => {
  const { login, editWorkbook } = await startDemo(t);
  const api = await login();
  await editWorkbook((workbook) => {
    vehicle(workbook.vehicles).rows = { 3: { B: 'Datums', F: 'Odometrs beigās' } };
  });
  const { json: data } = await api('data');
  const selected = vehicle(data.vehicles);
  assert.equal(selected.lastRow, null);
  assert.equal(selected.odometer, null);
  const saved = await api('trips', exampleTrip(selected));
  assert.equal(saved.json.trip.row, 4);
  assert.equal(saved.json.trip.kilometers, null);
});
