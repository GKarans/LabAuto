import { handleError, json, requireSession, workbook } from './_shared.js';

export default async function handler(request) {
  try { requireSession(request); return json((await workbook()).output); } catch (error) { return handleError(error); }
}
