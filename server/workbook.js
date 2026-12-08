import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { demoWorkbook } from './demo-data.js';

const headerRow = 3;
const inputColumns = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
const historyLimit = 6;
const recentLimit = 8;
const savedRequestLimit = 500;
export const odometerWarningThreshold = 1000;

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function staleTrip() {
  return new ApiError(409, 'Tabulas dati ir mainījušies. Pārbaudi pēdējo odometra rādījumu un saglabā vēlreiz.', 'STALE_TRIP');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
}

function textKey(value) {
  return cleanText(value).toLocaleLowerCase('lv');
}

function asOdometer(value) {
  if (!hasValue(value)) return null;
  const number = typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function asDate(value) {
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  const localDate = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/u.exec(trimmed);
  const isoDate = localDate
    ? [localDate[3], localDate[2].padStart(2, '0'), localDate[1].padStart(2, '0')].join('-')
    : trimmed;

  if (!/^\d{4}-\d{2}-\d{2}$/u.test(isoDate)) return null;
  const date = new Date(isoDate + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === isoDate ? isoDate : null;
}

function lastEntry(rows) {
  let lastRow = null;
  for (const [number, cells] of Object.entries(rows)) {
    if (Number(number) <= headerRow) continue;
    if ((hasValue(cells.B) || hasValue(cells.F)) && (lastRow === null || Number(number) > lastRow)) {
      lastRow = Number(number);
    }
  }
  return { lastRow, odometer: lastRow === null ? null : asOdometer(rows[lastRow].F) };
}

function vehicleTrips(vehicle) {
  const trips = [];
  let previousOdometer = null;
  for (const [number, cells] of Object.entries(vehicle.rows).sort(([a], [b]) => Number(a) - Number(b))) {
    if (Number(number) <= headerRow) continue;
    if (!hasValue(cells.B) && !hasValue(cells.F)) continue;
    const odometer = asOdometer(cells.F);
    const date = asDate(cells.B);
    const driver = cleanText(cells.C);
    if (date && driver) {
      trips.push({
        vehicleId: vehicle.id,
        vehicle: vehicle.name,
        date,
        driver,
        purpose: cleanText(cells.D),
        route: cleanText(cells.E),
        odometer,
        kilometers: odometer === null || previousOdometer === null ? null : odometer - previousOdometer,
        row: Number(number),
      });
    }
    previousOdometer = odometer;
  }
  return trips;
}

function registerSuggestion(suggestions, value) {
  if (!value) return;
  const key = textKey(value);
  const current = suggestions.get(key);
  if (current) current.count += 1;
  else suggestions.set(key, { value, count: 1 });
}

function topSuggestions(suggestions) {
  return [...suggestions.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, historyLimit)
    .map(({ value }) => value);
}

function readData(workbook) {
  const allTrips = workbook.vehicles.flatMap(vehicleTrips)
    .sort((a, b) => b.date.localeCompare(a.date) || b.row - a.row);
  const driverData = new Map();

  for (const trip of allTrips) {
    const key = textKey(trip.driver);
    if (!driverData.has(key)) {
      driverData.set(key, { name: trip.driver, purposes: new Map(), routes: new Map() });
    }
    const driver = driverData.get(key);
    registerSuggestion(driver.purposes, trip.purpose);
    registerSuggestion(driver.routes, trip.route);
  }

  return {
    vehicles: workbook.vehicles.map(({ id, name, rows }) => ({ id, name, ...lastEntry(rows) })),
    drivers: [...driverData.values()].map(({ name }) => name).sort((a, b) => a.localeCompare(b, 'lv')),
    history: Object.fromEntries([...driverData.values()].map(({ name, purposes, routes }) => [
      name, { purposes: topSuggestions(purposes), routes: topSuggestions(routes) },
    ])),
    recent: allTrips.slice(0, recentLimit),
  };
}

function validateTrip(body) {
  const { vehicleId, expectedOdometer, expectedLastRow, confirmOdometer, requestId } = body;
  const date = asDate(body.date);
  const driver = cleanText(body.driver);
  const purpose = cleanText(body.purpose);
  const route = cleanText(body.route);
  const odometer = asOdometer(body.odometer);

  if (typeof vehicleId !== 'string' || !vehicleId) {
    throw new ApiError(400, 'Izvēlies automašīnu.');
  }
  if (!date) throw new ApiError(400, 'Ievadi derīgu brauciena datumu.');
  if (!driver || driver.length > 100) throw new ApiError(400, 'Ievadi šofera vārdu līdz 100 rakstzīmēm.');
  if (!purpose || purpose.length > 160) throw new ApiError(400, 'Ievadi brauciena mērķi līdz 160 rakstzīmēm.');
  if (!route || route.length > 200) throw new ApiError(400, 'Ievadi brauciena maršrutu līdz 200 rakstzīmēm.');
  if (odometer === null || odometer > 9999999) {
    throw new ApiError(400, 'Ievadi odometra rādījumu veselos kilometros (0–9 999 999).');
  }
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/u.test(requestId)) {
    throw new ApiError(400, 'Trūkst derīga saglabāšanas identifikatora. Mēģini vēlreiz.');
  }

  let fuel = null;
  if (body.fuel != null) {
    if (!isRecord(body.fuel)) throw new ApiError(400, 'Pārbaudi degvielas uzpildes laukus.');
    const { liters, netAmount } = body.fuel;
    const document = cleanText(body.fuel.document);
    if (!Number.isFinite(liters) || liters <= 0 || liters > 10000) {
      throw new ApiError(400, 'Ievadi derīgu uzpildītās degvielas daudzumu.');
    }
    if (!Number.isFinite(netAmount) || netAmount < 0 || netAmount > 100000) {
      throw new ApiError(400, 'Ievadi derīgu čeka summu bez PVN.');
    }
    if (!document || document.length > 100) {
      throw new ApiError(400, 'Ievadi čeka dokumenta numuru līdz 100 rakstzīmēm.');
    }
    fuel = { liters, netAmount, document };
  }

  const trip = { vehicleId, date, driver, purpose, route, odometer, fuel };
  const fingerprint = createHash('sha256').update(JSON.stringify(trip)).digest('hex');
  return { trip, expectedOdometer, expectedLastRow, confirmOdometer, requestId, fingerprint };
}

function errorForUnreadableWorkbook() {
  return new ApiError(503, 'Demo tabulu nevar nolasīt. Pārbaudi lokālā datu faila formātu.');
}

function validateWorkbook(workbook) {
  if (!isRecord(workbook) || !Array.isArray(workbook.vehicles) ||
      (workbook.requests !== undefined && !Array.isArray(workbook.requests))) {
    throw errorForUnreadableWorkbook();
  }
  const ids = new Set();
  for (const vehicle of workbook.vehicles) {
    if (!isRecord(vehicle) || !cleanText(vehicle.id) || !cleanText(vehicle.name) ||
        ids.has(vehicle.id) || !isRecord(vehicle.rows)) {
      throw errorForUnreadableWorkbook();
    }
    ids.add(vehicle.id);
    for (const [number, cells] of Object.entries(vehicle.rows)) {
      if (!/^[1-9]\d*$/u.test(number) || !Number.isSafeInteger(Number(number)) || !isRecord(cells)) {
        throw errorForUnreadableWorkbook();
      }
    }
  }
}

function serialize(workbook) {
  return JSON.stringify(workbook, null, 2) + '\n';
}

export async function openWorkbook(directory) {
  const path = join(directory, 'sheets.json');
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(path, serialize(demoWorkbook), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }

  let pending = Promise.resolve();

  async function snapshot() {
    try {
      const source = await readFile(path, 'utf8');
      const workbook = JSON.parse(source.replace(/^\uFEFF/u, ''));
      validateWorkbook(workbook);
      return { source, workbook };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw errorForUnreadableWorkbook();
    }
  }

  async function writeWorkbook(source, workbook) {
    const temporaryPath = join(directory, 'sheets-' + randomUUID() + '.tmp');
    try {
      await writeFile(temporaryPath, serialize(workbook), { flag: 'wx' });
      if (await readFile(path, 'utf8') !== source) throw staleTrip();
      await rename(temporaryPath, path);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async function saveTrip(body) {
    const { trip, expectedOdometer, expectedLastRow, confirmOdometer, requestId, fingerprint } = validateTrip(body);
    const { source, workbook } = await snapshot();
    const requests = workbook.requests ?? [];
    const prior = requests.find((entry) => entry?.id === requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new ApiError(409, 'Šis saglabāšanas identifikators jau izmantots citam braucienam.', 'REQUEST_ID_CONFLICT');
      }
      return prior.trip;
    }

    const vehicle = workbook.vehicles.find(({ id }) => id === trip.vehicleId);
    if (!vehicle) throw new ApiError(404, 'Izvēlētā automašīna tabulā vairs nav pieejama.');
    const { lastRow, odometer } = lastEntry(vehicle.rows);
    if (odometer !== expectedOdometer || lastRow !== expectedLastRow) throw staleTrip();

    const kilometers = odometer === null ? null : trip.odometer - odometer;
    if (kilometers !== null && (kilometers < 0 || kilometers > odometerWarningThreshold) && confirmOdometer !== true) {
      throw new ApiError(400, 'Apstiprini atšķirību no iepriekšējā odometra rādījuma.', 'ODOMETER_CONFIRMATION_REQUIRED');
    }

    const row = (lastRow ?? headerRow) + 1;
    const existing = vehicle.rows[row] ?? {};
    if (inputColumns.some((column) => hasValue(existing[column]))) {
      throw new ApiError(409, 'Nākamās rindas ievades laukos jau ir dati. Pārbaudi rindu tabulā.', 'ROW_NOT_EMPTY');
    }

    vehicle.rows[row] = {
      ...existing,
      B: trip.date,
      C: trip.driver,
      D: trip.purpose,
      E: trip.route,
      F: trip.odometer,
      G: trip.fuel?.liters ?? '',
      H: trip.fuel?.netAmount ?? '',
      I: trip.fuel?.document ?? '',
    };
    const { fuel, ...savedTrip } = { ...trip, vehicle: vehicle.name, kilometers, row };
    workbook.requests = [...requests, { id: requestId, fingerprint, trip: savedTrip }].slice(-savedRequestLimit);
    await writeWorkbook(source, workbook);
    return savedTrip;
  }

  return {
    async read() {
      const { workbook } = await snapshot();
      return readData(workbook);
    },
    save(body) {
      const operation = pending.then(() => saveTrip(body));
      pending = operation.catch(() => {});
      return operation;
    },
  };
}