import { authHeaders, FunctionError, googleRequest, handleError, json, readJson, requireSession } from './_shared.js';

const targetTitle = 'KZ-8099 (Passat)';
const text = (value) => typeof value === 'string' ? value.trim() : '';

function dateForSheet(value) {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/u.exec(text(value));
  return match ? `${match[3]}.${match[2]}.${match[1]}.` : '';
}

function number(value, min = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : null;
}

export default async function handler(request) {
  try {
    requireSession(request);
    const body = await readJson(request, 512 * 1024);
    if (body.vehicleId !== targetTitle) throw new FunctionError(400, `Simulācija drīkst rakstīt tikai cilnē ${targetTitle}.`);
    const driver = text(body.driver);
    if (!driver || driver.length > 100) throw new FunctionError(400, 'Ievadi šofera vārdu.');
    if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 2000) throw new FunctionError(400, 'Simulācijas rindu skaits nav derīgs.');
    const rows = body.rows.map((row) => {
      const date = dateForSheet(row?.date);
      const purpose = text(row?.purpose);
      const route = text(row?.route);
      const kilometers = number(row?.kilometers);
      if (!date || !purpose || !route || kilometers === null) throw new FunctionError(400, 'Simulācijā ir nederīgs brauciena ieraksts.');
      const liters = row.liters == null ? '' : number(row.liters, 0.0001);
      const netAmount = row.netAmount == null ? '' : number(row.netAmount, 0);
      if (row.liters != null && liters === null) throw new FunctionError(400, 'Simulācijā ir nederīgs litru daudzums.');
      if (row.netAmount != null && netAmount === null) throw new FunctionError(400, 'Simulācijā ir nederīga summa bez PVN.');
      return [date, driver, purpose, route, kilometers, liters, netAmount, text(row.document)];
    });
    const env = authHeaders();
    const metadata = await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}?fields=sheets(properties(sheetId,title))`);
    const sheet = metadata.sheets?.map((item) => item.properties).find((item) => item.title === targetTitle);
    if (!sheet || !Number.isInteger(sheet.sheetId)) throw new FunctionError(404, `Google Sheet cilne ${targetTitle} nav atrasta.`);
    const range = encodeURIComponent(`'${targetTitle}'!A:K`);
    const values = await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${range}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
    const sourceRows = values.values ?? [];
    let lastInputRow = 3;
    let lastFormulaRow = null;
    for (let index = 3; index < sourceRows.length; index += 1) {
      const row = sourceRows[index] ?? [];
      if (row.slice(1, 9).some((cell) => text(cell))) lastInputRow = index + 1;
      if (row.slice(9, 11).some((cell) => text(cell))) lastFormulaRow = index + 1;
    }
    const startRow = lastInputRow + 1;
    const endRow = startRow + rows.length - 1;
    const writeRange = encodeURIComponent(`'${targetTitle}'!B${startRow}:I${endRow}`);
    await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}/values/${writeRange}?valueInputOption=USER_ENTERED`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ majorDimension: 'ROWS', values: rows }) });
    const formulaRows = lastFormulaRow ? Array.from({ length: Math.max(0, endRow - lastFormulaRow) }, (_, index) => lastFormulaRow + index + 1) : [];
    const requests = [
      ...formulaRows.map((destinationRow) => ({ copyPaste: { source: { sheetId: sheet.sheetId, startRowIndex: lastFormulaRow - 1, endRowIndex: lastFormulaRow, startColumnIndex: 9, endColumnIndex: 11 }, destination: { sheetId: sheet.sheetId, startRowIndex: destinationRow - 1, endRowIndex: destinationRow, startColumnIndex: 9, endColumnIndex: 11 }, pasteType: 'PASTE_FORMULA' } })),
      { repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: startRow - 1, endRowIndex: endRow, startColumnIndex: 1, endColumnIndex: 9 }, cell: { userEnteredFormat: { textFormat: { fontFamily: 'Calibri', fontSize: 11 } } }, fields: 'userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize' } },
      { repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: startRow - 1, endRowIndex: endRow, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat.horizontalAlignment' } },
      { repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: startRow - 1, endRowIndex: endRow, startColumnIndex: 5, endColumnIndex: 6 }, cell: { userEnteredFormat: { horizontalAlignment: 'RIGHT', textFormat: { fontFamily: 'Arial', fontSize: 11 } } }, fields: 'userEnteredFormat.horizontalAlignment,userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize' } },
    ];
    if (requests.length) await googleRequest(`/${encodeURIComponent(env.GOOGLE_SHEET_ID)}:batchUpdate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests }) });
    return json({ vehicle: targetTitle, count: rows.length, startRow, endRow });
  } catch (error) { return handleError(error); }
}
