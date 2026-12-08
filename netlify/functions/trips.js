import { authHeaders, cleanTrip, handleError, json, requireSession, readJson, workbook, googleRequest } from './_shared.js';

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
    const row = vehicle.lastRow + 1;
    if (vehicle.occupiedRows.includes(row)) return json({ error: 'Nākamās rindas ievades laukos jau ir dati. Atsvaidzini tabulu un mēģini vēlreiz.', code: 'ROW_NOT_EMPTY' }, 409);
    const previous = vehicle.odometer;
    const kilometers = previous == null ? null : trip.odometer - previous;
    if ((kilometers < 0 || kilometers > 1000) && body.confirmOdometer !== true) return json({ error: 'Pārbaudi un apstiprini odometra rādījumu.', code: 'ODOMETER_CONFIRMATION_REQUIRED' }, 409);
    const dateMatch = trip.date.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
    const sheetDate = dateMatch ? `${dateMatch[3]}.${dateMatch[2]}.${dateMatch[1]}.` : trip.date;
    const values = [[sheetDate, trip.driver, trip.purpose, trip.route, trip.odometer, trip.fuel?.liters ?? '', trip.fuel?.netAmount ?? '', trip.fuel?.document ?? '']];
    const env = authHeaders();
    const range = encodeURIComponent(`'${vehicle.title.replaceAll("'", "''")}'!B${row}:I${row}`);
    await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${range}?valueInputOption=USER_ENTERED&includeValuesInResponse=true`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ majorDimension: 'ROWS', values }) });
    const formulaRows = vehicle.lastFormulaRow
      ? Array.from({ length: Math.max(0, row - vehicle.lastFormulaRow) }, (_, index) => vehicle.lastFormulaRow + index + 1)
      : [];
    const formattingRequests = [
      ...formulaRows.map((destinationRow) => ({ copyPaste: { source: { sheetId: vehicle.sheetId, startRowIndex: vehicle.lastFormulaRow - 1, endRowIndex: vehicle.lastFormulaRow, startColumnIndex: 9, endColumnIndex: 14 }, destination: { sheetId: vehicle.sheetId, startRowIndex: destinationRow - 1, endRowIndex: destinationRow, startColumnIndex: 9, endColumnIndex: 14 }, pasteType: 'PASTE_FORMULA' } })),
      { repeatCell: { range: { sheetId: vehicle.sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 1, endColumnIndex: 9 }, cell: { userEnteredFormat: { textFormat: { fontFamily: 'Calibri', fontSize: 11 } } }, fields: 'userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize' } },
      { repeatCell: { range: { sheetId: vehicle.sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat.horizontalAlignment' } },
      { repeatCell: { range: { sheetId: vehicle.sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 5, endColumnIndex: 6 }, cell: { userEnteredFormat: { horizontalAlignment: 'RIGHT', textFormat: { fontFamily: 'Arial', fontSize: 11 } } }, fields: 'userEnteredFormat.horizontalAlignment,userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize' } },
    ];
    await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}:batchUpdate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: formattingRequests }) });
    return json({ trip: { vehicleId: vehicle.title, vehicle: vehicle.title, ...trip, kilometers, row } });
  } catch (error) { return handleError(error); }
}
