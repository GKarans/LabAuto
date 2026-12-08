import { timingSafeEqual } from 'node:crypto';
import { handleError, json, issueCookie, readJson } from './_shared.js';

export default async function handler(request) {
  try {
    const body = await readJson(request);
    const expected = Buffer.from(process.env.APP_PIN ?? '');
    const actual = Buffer.from(typeof body.pin === 'string' ? body.pin : '');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return json({ error: 'PIN kods nav pareizs.' }, 401);
    return json({ authenticated: true }, 200, { 'set-cookie': issueCookie() });
  } catch (error) { return handleError(error); }
}
