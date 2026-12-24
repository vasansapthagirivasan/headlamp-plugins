/** RFC 4180 CSV, so exports open cleanly in spreadsheets. */
// Fields needing quotes contain a comma, quote or line break: accepts 'a,b', rejects 'ab'.
// https://regex101.com/?regex=%5B%22%2C%5Cr%5Cn%5D&testString=a%2Cb
const NEEDS_QUOTES = /[",\r\n]/;

const field = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : String(v);
  return NEEDS_QUOTES.test(s) ? `"${s.split('"').join('""')}"` : s;
};

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map(r => r.map(field).join(',')).join('\r\n');
}

/** Triggers a browser download of `text` (no server round trip). */
export function downloadText(filename: string, text: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
