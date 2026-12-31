/** RFC 4180: quoted fields, escaped quotes, CRLF. Cells are trimmed, and empty rows are left out. */
export function csvRows(text: string, sep: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endField = () => {
    row.push(field.trim());
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') field += src[++i];
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) endField();
    else if (c === "\n") endRow();
    else field += c;
  }
  if (field || row.length) endRow();
  return rows.filter((r) => r.some(Boolean));
}
