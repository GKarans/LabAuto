import { cleanTrip, handleError, json, requireSession, readJson, workbook, googleRequest } from './_shared.js';

export default async function handler(request) {
  try {
    requireSession(request);
    const body = await readJson(request);
    const trip = cleanTrip(body);
    const current = await workbook();
    const vehicle = current.parsed.find((item) => item.title === body.vehicleId);
    if (!vehicle) return json({ error: 'Izvēlētā automašīnas cilne nav atrasta.' }, 404);
    const alreadySaved = vehicle.entries.find((entry) => entry.date === trip.date && entry.driver === trip.driver && entry.purpose === trip.purpose && entry.route === trip.route && entry.odometer === trip.odometer);
    if (alreadySaved) {
      const previous = vehicle.entries.find((entry) => entry.row === alreadySaved.row - 1)?.odometer ?? null;
      return json({ trip: { vehicleId: vehicle.title, vehicle: vehicle.title, ...trip, kilometers: previous == null ? null : trip.odometer - previous, row: alreadySaved.row } });
    }
    if (body.expectedLastRow !== vehicle.lastRow || body.expectedOdometer !== vehicle.odometer) return json({ error: 'Tabulas dati ir mainījušies. Atsvaidzini pēdējo odometru un mēģini vēlreiz.', code: 'STALE_TRIP' }, 409);
    const previous = vehicle.odometer;
    const kilometers = previous == null ? null : trip.odometer - previous;
    if ((kilometers < 0 || kilometers > 1000) && body.confirmOdometer !== true) return json({ error: 'Pārbaudi un apstiprini odometra rādījumu.', code: 'ODOMETER_CONFIRMATION_REQUIRED' }, 409);
    const values = [[trip.date, trip.driver, trip.purpose, trip.route, trip.odometer, trip.fuel?.liters ?? '', trip.fuel?.netAmount ?? '', trip.fuel?.document ?? '']];
    const range = encodeURIComponent(`'${vehicle.title.replaceAll("'", "''")}'!B:I`);
    const env = process.env;
    const result = await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=OVERWRITE&includeValuesInResponse=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ majorDimension: 'ROWS', values }) });
    const updatedRange = result.updates?.updatedRange ?? '';
    const row = Number(updatedRange.match(/(?:!|\b)[A-Z]+(\d+):[A-Z]+\d+$/u)?.[1] ?? vehicle.lastRow + 1);
    if (!Number.isInteger(row)) throw new Error('Google neatgrieza saglabātās rindas numuru.');
    return json({ trip: { vehicleId: vehicle.title, vehicle: vehicle.title, ...trip, kilometers, row } });
  } catch (error) { return handleError(error); }
}
