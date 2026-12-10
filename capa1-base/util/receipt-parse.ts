// Lee monto, fecha y referencia del texto que el OCR sacó de un comprobante (Zelle, Cash App, transferencia, Venmo…).
// Solo propone: la persona revisa los datos antes de guardar el pago.
const MONTHS: Record<string, number> = {
  ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8,
  sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12,
};
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) =>
  y > 1999 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null;

function toNumber(raw: string): number | null {
  let s = raw.replace(/[^\d.,]/g, "");
  if (/\d,\d{2}$/.test(s) && !/\.\d{2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseReceipt(text: string): { amount: string; paidAt: string; reference: string } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Monto: solo números con "$" o con centavos (no años, horas ni códigos). Primero en líneas con palabra clave.
  const money = (l: string) =>
    [...l.matchAll(/\$\s?-?\s?(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?)|(?<![\d/.-])(\d{1,3}(?:[.,]\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?![\d/.-])/g)]
      .map((m) => toNumber(m[1] ?? m[2])).filter((n): n is number => n !== null);
  let amount: number | null = null;
  for (const l of lines) {
    if (!/\b(total|monto|amount|importe|pagad[oa]|paid|cantidad|sent|enviad[oa])\b/i.test(l)) continue;
    const nums = money(l);
    if (nums.length) { amount = Math.max(...nums); break; }
  }
  if (amount === null) { const all = money(text); if (all.length) amount = Math.max(...all); }

  // Fecha: 2026-11-25 · 25/11/2026 o 11/25/2026 · 25 nov 2026 · Nov 25, 2026
  let paidAt: string | null = null;
  const t = text.toLowerCase();
  const ymd = t.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (ymd) paidAt = iso(+ymd[1], +ymd[2], +ymd[3]);
  if (!paidAt) {
    const dmy = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|\d{2})\b/);
    if (dmy) {
      const y = dmy[3].length === 2 ? 2000 + +dmy[3] : +dmy[3];
      const a = +dmy[1], b = +dmy[2];
      paidAt = a > 12 ? iso(y, b, a) : iso(y, a, b); // EE. UU. (mm/dd) salvo que el primero sea > 12
    }
  }
  if (!paidAt) {
    const dMonY = t.match(/\b(\d{1,2})\s*(?:de\s+)?([a-zé]{3,10})\.?\s*(?:de\s+|,\s*)?(20\d{2})\b/);
    const monDY = t.match(/\b([a-zé]{3,10})\.?\s+(\d{1,2}),?\s+(20\d{2})\b/);
    if (dMonY && MONTHS[dMonY[2].slice(0, 3)]) paidAt = iso(+dMonY[3], MONTHS[dMonY[2].slice(0, 3)], +dMonY[1]);
    else if (monDY && MONTHS[monDY[1].slice(0, 3)]) paidAt = iso(+monDY[3], MONTHS[monDY[1].slice(0, 3)], +monDY[2]);
  }

  // Referencia: palabra completa (confirmación, referencia, transaction, ID…) o "#", seguida de un código con dígitos
  const ref = text.match(/(?:\b(?:confirmaci[oó]n|confirmation|referencia|reference|transacci[oó]n|transaction|n[uú]mero|id)\b|#)\s*(?:no\.?|number|n[uú]m\.?|code|c[oó]digo)?\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,})/i);

  return { amount: amount !== null ? amount.toFixed(2) : "", paidAt: paidAt ?? "", reference: ref?.[1] ?? "" };
}
