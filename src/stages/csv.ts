export interface CsvRow {
  /** 1-based line in the file, for error messages. */
  line: number;
  cells: Record<string, string>;
}

/** Quoted fields, doubled quotes and CRLF; the first row names the columns. Empty cells are dropped. */
export function parseCsv(text: string): { columns: string[]; rows: CsvRow[] } {
  const records: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = '';
  let isQuoted = false;
  let line = 1;
  let startLine = 1;
  const endRecord = (): void => {
    fields.push(field.trim());
    if (fields.some(Boolean)) records.push({ line: startLine, fields });
    fields = [];
    field = '';
  };
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\n') line++;
    if (isQuoted) {
      if (c !== '"') field += c;
      else if (source[i + 1] === '"') {
        field += '"';
        i++;
      } else isQuoted = false;
    } else if (c === '"') isQuoted = true;
    else if (c === ',') {
      fields.push(field.trim());
      field = '';
    } else if (c === '\n') {
      endRecord();
      startLine = line;
    } else field += c;
  }
  if (isQuoted) throw new Error(`line ${startLine}: a quote is never closed`);
  endRecord();

  const [header, ...body] = records;
  if (!header) throw new Error('the file is empty');
  const columns = header.fields;
  return {
    columns,
    rows: body.map((record) => {
      if (record.fields.length > columns.length) {
        throw new Error(
          `line ${record.line}: ${record.fields.length} values for ${columns.length} columns (put numbers like 1,234 in quotes)`,
        );
      }
      const cells = columns.map((name, i) => [name, record.fields[i] ?? ''] as const);
      return { line: record.line, cells: Object.fromEntries(cells.filter(([, value]) => value)) };
    }),
  };
}
