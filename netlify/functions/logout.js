import { clearCookie, handleError, json } from './_shared.js';

export default async function handler() {
  try { return json({ authenticated: false }, 200, { 'set-cookie': clearCookie() }); } catch (error) { return handleError(error); }
}
