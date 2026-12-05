export interface LetterFacts {
  type: "salary_certificate" | "employment_certificate" | "experience_letter";
  company: string; crNo: string | null; today: string;
  name: string; staffNo: string; jobTitle: string | null; joinedOn: string | null;
  /** Set when the person has left. */
  left: boolean; leftOn: string | null;
  qid: string | null;
  /** Whole months, in dirhams. Only for a salary certificate. */
  pay: { basic: number; housing: number; food: number; transport: number } | null;
}
type Line = { text: string; bold?: boolean; size?: number; gap?: number; amount?: string };

const TITLES = { salary_certificate: "Salary Certificate", employment_certificate: "Employment Certificate", experience_letter: "Experience Letter" };
const day = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
const money = (dirhams: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 }).format(dirhams / 100);

/** The letter's text, only from the record. Null when the record lacks something the letter has to say. */
export function letterLines(f: LetterFacts): Line[] | null {
  if (!f.jobTitle || !f.joinedOn || f.joinedOn > f.today || (f.left && (!f.leftOn || f.leftOn > f.today)) || (f.type === "salary_certificate" && !f.pay)) return null;
  const who = `${f.name} (staff number ${f.staffNo}${f.qid ? `, Qatar ID ${f.qid}` : ""})`;
  const lines: Line[] = [
    { text: f.company, bold: true, size: 15 },
    ...(f.crNo ? [{ text: `Commercial registration ${f.crNo}`, size: 9 }] : []),
    { text: day(f.today), gap: 30 },
    { text: TITLES[f.type], bold: true, size: 15, gap: 24 },
    { text: "To whom it may concern,", gap: 18 },
    {
      text: f.left && f.leftOn
        ? `This is to certify that ${who} worked for ${f.company} as ${f.jobTitle} from ${day(f.joinedOn)} to ${day(f.leftOn)}.`
        : `This is to certify that ${who} has worked for ${f.company} since ${day(f.joinedOn)}. Current job title: ${f.jobTitle}.`,
      gap: 12,
    },
  ];
  if (f.type === "salary_certificate" && f.pay) {
    const { basic, housing, food, transport } = f.pay;
    lines.push({ text: f.left ? "Last monthly salary, in Qatari riyals:" : "Monthly salary, in Qatari riyals:", gap: 12 });
    for (const [text, v] of [["Basic salary", basic], ["Housing allowance", housing], ["Food allowance", food], ["Transport allowance", transport]] as const) if (v) lines.push({ text, amount: money(v) });
    lines.push({ text: "Total", amount: money(basic + housing + food + transport), bold: true });
  }
  lines.push({ text: "This letter was issued at the employee's request.", gap: 12 }, { text: `For ${f.company}`, gap: 36 }, { text: "Name, signature and stamp:", gap: 12 });
  return lines;
}

// Helvetica's character widths, from space to ~ (thousandths of the font size).
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const width = (s: string, size: number, bold = false) => ([...s].reduce((n, ch) => n + (WIDTHS[ch.charCodeAt(0) - 32] ?? 1000), 0) * size * (bold ? 1.1 : 1)) / 1000;

function wrap(text: string, size: number, bold: boolean | undefined, max: number): string[] {
  const out = [""];
  for (const word of text.split(/\s+/)) {
    let rest = word;
    const last = out[out.length - 1] as string;
    if (width(`${last} ${rest}`, size, bold) <= max) {
      out[out.length - 1] = last ? `${last} ${rest}` : rest;
      continue;
    }
    if (last) out.push("");
    while (width(rest, size, bold) > max) { // one word longer than the line
      let n = rest.length;
      while (width(rest.slice(0, n), size, bold) > max) n -= 1;
      out[out.length - 1] = rest.slice(0, n);
      out.push("");
      rest = rest.slice(n);
    }
    out[out.length - 1] = rest;
  }
  return out;
}

/**
 * One A4 page in the PDF reader's own Helvetica, so no library or font file is needed.
 * That font only has Western European letters: null when the text needs others (Arabic, for example).
 */
export function letterPdf(lines: Line[], scale = 1): Buffer | null {
  if (lines.some((l) => /[^\x20-\x7e\xa0-\xff]/.test(l.text))) return null;
  const [left, right] = [64, 531];
  let y = 778;
  let ops = "";
  const put = (s: string, x: number, size: number, bold?: boolean) => {
    ops += `BT /${bold ? "B" : "F"} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${s.replace(/[\\()]/g, "\\$&")}) Tj ET\n`;
  };
  for (const { text, bold, size: full = 11, gap = 0, amount } of lines) {
    const size = Math.round(full * scale * 10) / 10;
    y -= gap * scale;
    for (const part of wrap(text, size, bold, right - left)) {
      y -= size * 1.45;
      put(part, left, size, bold);
    }
    // Digits are equally wide in bold.
    if (amount) put(amount, 330 - width(amount, size), size, bold);
  }
  if (y < 100 && scale > 0.5) return letterPdf(lines, scale - 0.1); // very long names: smaller text, still one page with room to sign
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F 5 0 R /B 6 0 R >> >> >>",
    `<< /Length ${ops.length} >>\nstream\n${ops}endstream`,
    font("Helvetica"),
    font("Helvetica-Bold"),
  ];
  let pdf = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
