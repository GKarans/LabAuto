import { FunctionError, handleError, json, readJson, requireSession } from './_shared.js';

function clean(value) { return typeof value === 'string' ? value.trim() : ''; }

export default async function handler(request) {
  try {
    requireSession(request);
    const body = await readJson(request, 8 * 1024 * 1024);
    if (!process.env.GEMINI_API_KEY) throw new FunctionError(500, 'GEMINI_API_KEY nav iestatīts.');
    if (typeof body.image !== 'string' || !body.image || body.image.length > 7_500_000) throw new FunctionError(400, 'Čeka attēls nav derīgs vai ir pārāk liels.');
    const mimeType = /^image\/(?:jpeg|png|webp|heic|heif)$/u.test(clean(body.mimeType)) ? body.mimeType : 'image/jpeg';
    const prompt = `Tu esi čeka datu nolasītājs matemātikas simulācijai. Atbildi tikai ar JSON objektu bez Markdown: {"date":"YYYY-MM-DD","liters":number,"netAmount":number,"document":"string"}. Nolasiet tikai čeka datumā, litrus, summu bez PVN un dokumenta/čeka numuru. Ja vērtība nav skaidri redzama, izmanto null; neizdomā trūkstošus datus. Datums jāatgriež ISO formātā.`;
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(process.env.GEMINI_MODEL || 'gemini-2.0-flash')}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: body.image } }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { console.error('Gemini response', response.status, result); throw new FunctionError(502, 'Čeka nolasīšana neizdevās.'); }
    const text = result.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text ?? '';
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new FunctionError(502, 'AI atgrieza nederīgus čeka datus.'); }
    return json({ date: clean(parsed.date), liters: Number.isFinite(parsed.liters) ? parsed.liters : '', netAmount: Number.isFinite(parsed.netAmount) ? parsed.netAmount : '', document: clean(parsed.document) });
  } catch (error) { return handleError(error); }
}
