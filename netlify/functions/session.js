import { handleError, json, session } from './_shared.js';

export default async function handler(request) {
  try { return json({ authenticated: Boolean(session(request)) }); } catch (error) { return handleError(error); }
}
