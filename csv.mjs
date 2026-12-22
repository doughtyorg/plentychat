function cell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function csvRows(headers, rows) {
  return [headers, ...rows].map(csvRow).join('\r\n');
}

export const csvRow = row => row.map(cell).join(',');
