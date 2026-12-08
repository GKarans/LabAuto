import { handleError, json, requireSession } from './_shared.js';

export default async function handler(request) {
  try { requireSession(request); return json({ liters: 42.6, netAmount: 58.74, document: 'DEMO-014' }); } catch (error) { return handleError(error); }
}
