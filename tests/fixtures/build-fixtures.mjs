#!/usr/bin/env node
/**
 * build-fixtures.mjs (M02.8)
 *
 * Deterministically builds the committed EPUB test fixtures used by the
 * parity, unit, and e2e suites. Every zip entry gets a fixed timestamp and
 * stable ordering, so repeated runs produce byte-identical files.
 *
 * Fixtures:
 *   ordinary-chapters  — two chapters, plain prose, direct heading detection
 *   spine-order        — manifest order differs from spine order
 *   footnotes-front    — title page, text TOC, footnotes, NCX
 *   large-book         — >40k characters across chapters (long-input path)
 *   sample.pdf         — text-native PDF, two chapters with bookmarks (M11.1)
 *   scanned.pdf        — no text layer → ScannedPdfError (M11.1)
 *   columns.pdf        — two-column pages → left-then-right reading order (M11.5)
 *   headers.pdf        — running header + page numbers → stripped (M11.5)
 *   rotated.pdf        — all text sideways → RotatedPdfError (M11.5)
 *
 * Usage:
 *   node tests/fixtures/build-fixtures.mjs           # (re)write generated/*.epub
 *   node tests/fixtures/build-fixtures.mjs --verify  # fail if bytes changed
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(FIXTURE_DIR, 'generated');
const HASHES_PATH = path.join(FIXTURE_DIR, 'generated-hashes.json');
const verifyOnly = process.argv.includes('--verify');

const FIXED_DATE = new Date('2020-01-01T00:00:00Z');

/* ---------------------------------------------------------------- zip writer */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosTime =
    (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  return { dosTime, dosDate };
}

/**
 * @param {{name: string, data: Buffer, store?: boolean}[]} entries
 * @returns {Buffer}
 */
function buildZip(entries) {
  const { dosTime, dosDate } = dosDateTime(FIXED_DATE);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const crc = crc32(data);
    // Store bytes verbatim: deflate output varies across Node/zlib versions.
    const method = 0;
    const compressed = data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, compressed);
    centralParts.push({ buffer: Buffer.concat([central, nameBuf]), offset });
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralStart = offset;
  const centralBufs = [];
  for (const item of centralParts) {
    centralBufs.push(item.buffer);
    offset += item.buffer.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);

  return Buffer.concat([...localParts, ...centralBufs, end]);
}

/* ------------------------------------------------------------------ helpers */

function xhtml(body, { title = 'Chapter', lang = 'en' } = {}) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${title}</title></head>
<body>
${body}
</body>
</html>
`;
}

function opf({ id, title, language = 'en', manifestItems, spineItems, ncx = false }) {
  const ncxManifest = ncx
    ? `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n`
    : '';
  const ncxAttr = ncx ? ` toc="ncx"` : '';
  const dcIds = manifestItems
    .map(
      (item) =>
        `    <item id="${item.id}" href="${item.href}" media-type="${item.mediaType}"${item.properties ? ` properties="${item.properties}"` : ''}/>\n`
    )
    .join('');
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${language}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${id}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Pandrator Fixtures</dc:creator>
    <dc:language>${language}</dc:language>
    <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
${ncxManifest}${dcIds}  </manifest>
  <spine${ncxAttr}>
${spineItems.map((ref) => `    <itemref idref="${ref}"/>`).join('\n')}
  </spine>
</package>
`;
}

function containerXml(opfPath) {
  return `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;
}

function navXhtml(entries) {
  const items = entries
    .map((entry) => `      <li><a href="${entry.href}">${entry.title}</a></li>`)
    .join('\n');
  return xhtml(
    `  <nav epub:type="toc" id="toc">
    <h1>Table of Contents</h1>
    <ol>
${items}
    </ol>
  </nav>`,
    { title: 'Contents' }
  );
}

function ncx({ id, title, points }) {
  const navPoints = points
    .map(
      (point, index) => `    <navPoint id="np${index + 1}" playOrder="${index + 1}">
      <navLabel><text>${point.title}</text></navLabel>
      <content src="${point.href}"/>
    </navPoint>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:${id}"/>
    <meta name="dtb:depth" content="1"/>
  </head>
  <docTitle><text>${title}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`;
}

/* ------------------------------------------------------------------ fixtures */

function fixtureOrdinaryChapters() {
  const chapter1 = xhtml(
    `  <section epub:type="chapter" id="c1">
    <h1>Chapter One</h1>
    <p>The seed rested beneath the frost line all winter, patient and unremarkable, waiting for the particular morning when the soil finally loosened its grip.</p>
    <p>&ldquo;You cannot hurry a root,&rdquo; the gardener said, tapping his spade against the stone border. Dr. Alves had written the same thing in her 1998 field guide, though nobody in the village owned a copy.</p>
    <p>By March the first green thread had found the light, thin as a whisper and twice as stubborn.</p>
  </section>`,
    { title: 'Chapter One' }
  );
  const chapter2 = xhtml(
    `  <section epub:type="chapter" id="c2">
    <h1>Chapter Two</h1>
    <p>The storm arrived without ceremony, dropping eighty millimetres of rain between dusk and the small hours, and the young oak drank every drop it could hold.</p>
    <p>By morning the lane had vanished under a brown sheet, and the old footbridge lay on its side like a tired animal.</p>
    <p>&ldquo;Hold fast,&rdquo; the gardener told the tree, which was nonsense, of course, but the tree held fast anyway.</p>
  </section>`,
    { title: 'Chapter Two' }
  );
  const nav = navXhtml([
    { href: 'chapter1.xhtml', title: 'Chapter One' },
    { href: 'chapter2.xhtml', title: 'Chapter Two' }
  ]);
  const content = opf({
    id: '11111111-1111-4111-8111-111111111111',
    title: 'The Test Oak',
    manifestItems: [
      { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
      { id: 'c1', href: 'chapter1.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'c2', href: 'chapter2.xhtml', mediaType: 'application/xhtml+xml' }
    ],
    spineItems: ['c1', 'c2']
  });
  return buildZip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml('OEBPS/content.opf')) },
    { name: 'OEBPS/content.opf', data: Buffer.from(content) },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav) },
    { name: 'OEBPS/chapter1.xhtml', data: Buffer.from(chapter1) },
    { name: 'OEBPS/chapter2.xhtml', data: Buffer.from(chapter2) }
  ]);
}

function fixtureSpineOrder() {
  // Manifest order: alpha, beta, gamma, front (alphabetical). Spine order:
  // gamma, alpha, front, beta — extraction must follow the spine.
  const block = (label, heading, paragraphs) =>
    xhtml(
      `  <section epub:type="chapter" id="${label}">
    <h1>${heading}</h1>
${paragraphs.map((p) => `    <p>${p}</p>`).join('\n')}
  </section>`,
      { title: heading }
    );
  const alpha = block('alpha', 'Alpha Wing', [
    'ALPHA-OPENING words that must appear second in the extracted book, before beta but after gamma.',
    'Alpha continues with a second paragraph so the block is unmistakable in review.'
  ]);
  const beta = block('beta', 'Beta Hall', [
    'BETA-OPENING words that must appear last in the extracted book despite their manifest position.',
    'Beta ends the book with a closing paragraph.'
  ]);
  const gamma = block('gamma', 'Gamma Room', [
    'GAMMA-OPENING words that must appear first in the extracted book because the spine leads with this file.',
    'Gamma answers with a second paragraph before the reading order moves on.'
  ]);
  const front = block('front', 'Frontispiece', [
    'FRONTISPIECE-OPENING words sit third in reading order even though the manifest lists this file last.'
  ]);
  const nav = navXhtml([
    { href: 'gamma.xhtml', title: 'Gamma Room' },
    { href: 'alpha.xhtml', title: 'Alpha Wing' },
    { href: 'front.xhtml', title: 'Frontispiece' },
    { href: 'beta.xhtml', title: 'Beta Hall' }
  ]);
  const content = opf({
    id: '22222222-2222-4222-8222-222222222222',
    title: 'The Spine Testament',
    manifestItems: [
      { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
      { id: 'alpha', href: 'alpha.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'beta', href: 'beta.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'gamma', href: 'gamma.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'front', href: 'front.xhtml', mediaType: 'application/xhtml+xml' }
    ],
    spineItems: ['gamma', 'alpha', 'front', 'beta']
  });
  return buildZip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml('OEBPS/content.opf')) },
    { name: 'OEBPS/content.opf', data: Buffer.from(content) },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav) },
    { name: 'OEBPS/alpha.xhtml', data: Buffer.from(alpha) },
    { name: 'OEBPS/beta.xhtml', data: Buffer.from(beta) },
    { name: 'OEBPS/gamma.xhtml', data: Buffer.from(gamma) },
    { name: 'OEBPS/front.xhtml', data: Buffer.from(front) }
  ]);
}

function fixtureFootnotesFrontMatter() {
  const titlepage = xhtml(
    `  <section epub:type="titlepage" role="doc-titlepage">
    <h1>The Lighthouse Ledger</h1>
    <p class="author">by Miriam Ash</p>
  </section>`,
    { title: 'The Lighthouse Ledger' }
  );
  const tocPage = xhtml(
    `  <nav epub:type="toc">
    <h1>Contents</h1>
    <ol>
      <li><a href="chapter1.xhtml">Chapter One: The Lamp</a></li>
      <li><a href="endnotes.xhtml">Notes</a></li>
    </ol>
  </nav>`,
    { title: 'Contents' }
  );
  const chapter1 = xhtml(
    `  <section epub:type="chapter" id="lamp">
    <h1>Chapter One: The Lamp</h1>
    <p>The keeper lit the lamp at six, as he had every evening since 1912<a epub:type="noteref" href="#fn1" role="doc-noteref">1</a>, and the beam began its slow arithmetic across the bay.</p>
    <p>Sailors claimed the light could count ships; the keeper knew it only counted weather.</p>
    <aside epub:type="footnote" id="fn1"><p>The lamp was installed in the spring of 1912 after the winter storm.</p></aside>
  </section>`,
    { title: 'Chapter One' }
  );
  const endnotes = xhtml(
    `  <section epub:type="backmatter" id="notes">
    <h1>Notes</h1>
    <ol>
      <li id="fn1-ref"><p>The lamp was installed in the spring of 1912 after the winter storm.</p></li>
    </ol>
  </section>`,
    { title: 'Notes' }
  );
  const nav = navXhtml([
    { href: 'chapter1.xhtml', title: 'Chapter One: The Lamp' },
    { href: 'endnotes.xhtml', title: 'Notes' }
  ]);
  const ncxFile = ncx({
    id: '33333333-3333-4333-8333-333333333333',
    title: 'The Lighthouse Ledger',
    points: [
      { title: 'Chapter One: The Lamp', href: 'chapter1.xhtml' },
      { title: 'Notes', href: 'endnotes.xhtml' }
    ]
  });
  const content = opf({
    id: '33333333-3333-4333-8333-333333333333',
    title: 'The Lighthouse Ledger',
    manifestItems: [
      { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
      { id: 'titlepage', href: 'titlepage.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'tocpage', href: 'tocpage.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'c1', href: 'chapter1.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'notes', href: 'endnotes.xhtml', mediaType: 'application/xhtml+xml' }
    ],
    spineItems: ['titlepage', 'tocpage', 'c1', 'notes'],
    ncx: true
  });
  return buildZip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml('OEBPS/content.opf')) },
    { name: 'OEBPS/content.opf', data: Buffer.from(content) },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav) },
    { name: 'OEBPS/toc.ncx', data: Buffer.from(ncxFile) },
    { name: 'OEBPS/titlepage.xhtml', data: Buffer.from(titlepage) },
    { name: 'OEBPS/tocpage.xhtml', data: Buffer.from(tocPage) },
    { name: 'OEBPS/chapter1.xhtml', data: Buffer.from(chapter1) },
    { name: 'OEBPS/endnotes.xhtml', data: Buffer.from(endnotes) }
  ]);
}

function fixtureLargeBook() {
  // Deterministic pseudo-text: 8 chapters x 12 paragraphs, comfortably over
  // the 20,000-character threshold that triggers the native process-pool
  // path in text_preprocessor (M05.12).
  const words = [
    'harbour',
    'lantern',
    'current',
    'granite',
    'meadow',
    'orrery',
    'compass',
    'thicket',
    'vellum',
    'cobalt',
    'marrow',
    'quarry',
    'saffron',
    'tundra',
    'willow',
    'zephyr',
    'ancient',
    'brisk',
    'clever',
    'deliberate',
    'earnest',
    'faultless',
    'gradual',
    'hollow',
    'patient',
    'quiet',
    'resolute',
    'steady',
    'uncommon',
    'vigilant',
    'wary',
    'zealous'
  ];
  let state = 0x2f6e2b1;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const sentence = () => {
    const length = 8 + Math.floor(rand() * 14);
    const parts = [];
    for (let i = 0; i < length; i += 1) {
      parts.push(words[Math.floor(rand() * words.length)]);
    }
    const text = parts.join(' ');
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
  };
  const paragraph = () => {
    const count = 3 + Math.floor(rand() * 3);
    return Array.from({ length: count }, sentence).join(' ');
  };

  const chapters = [];
  const manifestItems = [
    { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' }
  ];
  const spineItems = [];
  const navEntries = [];
  const zipEntries = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml('OEBPS/content.opf')) }
  ];

  for (let c = 1; c <= 8; c += 1) {
    const heading = `Chapter ${c}`;
    const paragraphs = Array.from({ length: 12 }, paragraph);
    const body = xhtml(
      `  <section epub:type="chapter" id="c${c}">
    <h1>${heading}</h1>
${paragraphs.map((p) => `    <p>${p}</p>`).join('\n')}
  </section>`,
      { title: heading }
    );
    chapters.push({ heading, href: `chapter${c}.xhtml` });
    manifestItems.push({
      id: `c${c}`,
      href: `chapter${c}.xhtml`,
      mediaType: 'application/xhtml+xml'
    });
    spineItems.push(`c${c}`);
    navEntries.push({ href: `chapter${c}.xhtml`, title: heading });
    zipEntries.push({ name: `OEBPS/chapter${c}.xhtml`, data: Buffer.from(body) });
  }

  const content = opf({
    id: '44444444-4444-4444-8444-444444444444',
    title: 'The Endless Field Notes',
    manifestItems,
    spineItems
  });
  zipEntries.splice(2, 0, { name: 'OEBPS/content.opf', data: Buffer.from(content) });
  zipEntries.push({ name: 'OEBPS/nav.xhtml', data: Buffer.from(navXhtml(navEntries)) });
  return buildZip(zipEntries);
}

/* ------------------------------------------------------------- pdf writer */

/**
 * Minimal deterministic PDF 1.4 writer for M11.1 fixtures: one Helvetica
 * font, absolute-positioned lines, optional top-level outline. No dates,
 * no compression, ASCII only — repeated runs are byte-identical.
 */
function pdfEscape(text) {
  return text.replace(/([\\()])/g, '\\$1');
}

function buildPdf({ pages, outline = [] }) {
  const objects = new Map(); // number → body string (without "N 0 obj" wrapper)
  let nextNumber = 3; // 1 = catalog, 2 = pages

  const fontNumber = nextNumber;
  nextNumber += 1;
  objects.set(
    fontNumber,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  );

  const pageNumbers = [];
  const contentNumbers = [];
  for (const page of pages) {
    const pageNumber = nextNumber;
    nextNumber += 1;
    const contentNumber = nextNumber;
    nextNumber += 1;
    pageNumbers.push(pageNumber);
    contentNumbers.push(contentNumber);

    const ops = [];
    if (Array.isArray(page)) {
      // Single measure: [{ text, size, x?, rotate? }, ...] drawn top-down.
      let y = 720;
      for (const line of page) {
        const x = line.x ?? 72;
        if (line.rotate) {
          ops.push(`BT /F1 ${line.size} Tf 0 1 -1 0 ${x} ${y} Tm (${pdfEscape(line.text)}) Tj ET`);
        } else {
          ops.push(`BT /F1 ${line.size} Tf ${x} ${y} Td (${pdfEscape(line.text)}) Tj ET`);
        }
        y -= line.size + 6;
      }
    } else {
      // Multi-column page: { columns: [{ x, lines }, ...] }.
      for (const column of page.columns) {
        let y = 720;
        for (const line of column.lines) {
          ops.push(`BT /F1 ${line.size} Tf ${column.x} ${y} Td (${pdfEscape(line.text)}) Tj ET`);
          y -= line.size + 6;
        }
      }
    }
    const stream = ops.join('\n');
    objects.set(contentNumber, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.set(
      pageNumber,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 ${fontNumber} 0 R >> >> /Contents ${contentNumber} 0 R >>`
    );
  }

  objects.set(
    2,
    `<< /Type /Pages /Kids [${pageNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageNumbers.length} >>`
  );

  let catalog = '<< /Type /Catalog /Pages 2 0 R';
  if (outline.length > 0) {
    const outlineNumber = nextNumber;
    nextNumber += 1;
    const itemNumbers = outline.map(() => {
      const number = nextNumber;
      nextNumber += 1;
      return number;
    });
    outline.forEach((entry, index) => {
      const itemNumber = itemNumbers[index];
      const prev = index > 0 ? ` /Prev ${itemNumbers[index - 1]} 0 R` : '';
      const next = index < outline.length - 1 ? ` /Next ${itemNumbers[index + 1]} 0 R` : '';
      objects.set(
        itemNumber,
        `<< /Title (${pdfEscape(entry.title)}) /Parent ${outlineNumber} 0 R ` +
          `/Dest [${pageNumbers[entry.page]} 0 R /XYZ null null null]${prev}${next} >>`
      );
    });
    objects.set(
      outlineNumber,
      `<< /Type /Outlines /First ${itemNumbers[0]} 0 R /Last ${itemNumbers[itemNumbers.length - 1]} 0 R /Count ${itemNumbers.length} >>`
    );
    catalog += ` /Outlines ${outlineNumber} 0 R`;
  }
  objects.set(1, `${catalog} >>`);

  const maxNumber = Math.max(...objects.keys());
  let body = '%PDF-1.4\n';
  const offsets = [];
  for (let number = 1; number <= maxNumber; number += 1) {
    const object = objects.get(number);
    if (object === undefined) throw new Error(`buildPdf: missing object ${number}`);
    offsets.push(body.length);
    body += `${number} 0 obj\n${object}\nendobj\n`;
  }
  const startxref = body.length;
  body += `xref\n0 ${maxNumber + 1}\n`;
  body += '0000000000 65535 f \n';
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${maxNumber + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

/** Two chapters with a bookmark outline → outline-driven chapter markers. */
function fixturePdfWithOutline() {
  return buildPdf({
    pages: [
      [
        { text: 'Chapter One', size: 16 },
        { text: 'Alpha paragraph sentence one describes the quiet field at dawn.', size: 11 },
        {
          text: 'Alpha paragraph sentence two continues with a longer wandering line that',
          size: 11
        },
        { text: 'crosses the page in a second visual line of ordinary prose text.', size: 11 },
        { text: 'Alpha paragraph sentence three closes the first block of narration.', size: 11 }
      ],
      [
        { text: 'Chapter Two', size: 16 },
        {
          text: 'Beta paragraph sentence one opens the second chapter of the fixture book.',
          size: 11
        },
        {
          text: 'Beta paragraph sentence two keeps the text comfortably above the scanned',
          size: 11
        },
        { text: 'PDF threshold so the text-native path is selected for this import.', size: 11 },
        { text: 'Beta paragraph sentence three finishes the sample narration cleanly.', size: 11 }
      ]
    ],
    outline: [
      { title: 'Chapter One', page: 0 },
      { title: 'Chapter Two', page: 1 }
    ]
  });
}

/** Single page with no text layer → ScannedPdfError (M11.1). */
function fixturePdfScanned() {
  return buildPdf({
    pages: [[{ text: '', size: 11 }]]
  });
}

/** Two pages, two text measures with a wide gutter → left-then-right order (M11.5). */
function fixturePdfColumns() {
  const page = (tag) => ({
    columns: [
      {
        x: 72,
        lines: [
          { text: `${tag} left line one begins the story.`, size: 11 },
          { text: `${tag} left line two keeps going here.`, size: 11 },
          { text: `${tag} left line three ends the half.`, size: 11 }
        ]
      },
      {
        x: 320,
        lines: [
          { text: `${tag} right line one opens measure two.`, size: 11 },
          { text: `${tag} right line two follows the order.`, size: 11 },
          { text: `${tag} right line three finishes neatly.`, size: 11 }
        ]
      }
    ]
  });
  return buildPdf({ pages: [page('PageOne'), page('PageTwo')] });
}

/** Five pages with a running header and page-number footer (M11.5). */
function fixturePdfRunningHeaders() {
  const pages = [];
  for (let n = 1; n <= 5; n += 1) {
    pages.push([
      { text: 'The Lantern Keeper', size: 9 },
      {
        text: `Keeper line ${n} a of the story continues with ordinary words here.`,
        size: 11
      },
      { text: `Keeper line ${n} b keeps the flowing paragraph alive with sense.`, size: 11 },
      { text: `Keeper line ${n} c adds more narration for the extracted text flow.`, size: 11 },
      { text: `Keeper line ${n} d closes this page with a final full sentence yes.`, size: 11 },
      { text: `- ${n} -`, size: 9 }
    ]);
  }
  return buildPdf({ pages });
}

/** Every line sideways → RotatedPdfError with the rotated share (M11.5). */
function fixturePdfRotated() {
  return buildPdf({
    pages: [
      [
        {
          text: 'Sideways heading that would scramble the reading order badly.',
          size: 12,
          rotate: true
        },
        {
          text: 'More rotated body text keeps the whole page turned on its side.',
          size: 11,
          rotate: true
        }
      ],
      [
        {
          text: 'Second sideways page repeats the rotated layout problem again.',
          size: 12,
          rotate: true
        },
        {
          text: 'All characters here are drawn at ninety degrees to upright now.',
          size: 11,
          rotate: true
        }
      ]
    ]
  });
}

/* --------------------------------------------------------------------- main */

/* ------------------------------------------------- markup import fixtures */

/*
 * Small two-chapter fixtures for the HTML / Markdown / FB2 / DOCX importers
 * (M12). All four carry the same narration text so the e2e expectations can
 * be asserted uniformly: two chapters, three paragraphs.
 */
const MARKUP_CH1 = [
  'Alpha paragraph one introduces the sample book.',
  'Alpha paragraph two keeps the chapter readable.'
];
const MARKUP_CH2 = ['Beta paragraph one continues the sample narration.'];

function fixtureNarrationHtml() {
  const p = (text) => `<p>${text}</p>`;
  return Buffer.from(
    [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head><meta charset="utf-8"><title>Narration Sample</title></head>',
      '<body>',
      '<h1>Chapter One</h1>',
      ...MARKUP_CH1.map(p),
      '<h1>Chapter Two</h1>',
      ...MARKUP_CH2.map(p),
      '</body>',
      '</html>',
      ''
    ].join('\n'),
    'utf8'
  );
}

function fixtureNarrationMarkdown() {
  return Buffer.from(
    [
      '# Chapter One',
      '',
      ...MARKUP_CH1.flatMap((text) => [text, '']),
      '# Chapter Two',
      '',
      ...MARKUP_CH2.flatMap((text) => [text, ''])
    ].join('\n'),
    'utf8'
  );
}

function fixtureNarrationFb2() {
  const section = (title, paragraphs) =>
    [
      '<section>',
      `<title><p>${title}</p></title>`,
      ...paragraphs.map((text) => `<p>${text}</p>`),
      '</section>'
    ].join('\n');
  return Buffer.from(
    [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">',
      '<description><title-info><book-title>Narration Sample</book-title></title-info></description>',
      '<body>',
      section('Chapter One', MARKUP_CH1),
      section('Chapter Two', MARKUP_CH2),
      '</body>',
      '</FictionBook>',
      ''
    ].join('\n'),
    'utf8'
  );
}

function fixtureNarrationDocx() {
  const heading = (text) =>
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const para = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
    heading('Chapter One'),
    ...MARKUP_CH1.map(para),
    heading('Chapter Two'),
    ...MARKUP_CH2.map(para),
    '</w:body></w:document>',
    ''
  ].join('\n');
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '</Types>',
    ''
  ].join('\n');
  const rels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '</Relationships>',
    ''
  ].join('\n');
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') }
  ]);
}

function fixtureNarrationOdt() {
  const heading = (text) => `<text:h text:style-name="Heading_20_1">${text}</text:h>`;
  const para = (text) => `<text:p text:style-name="Text_20_body">${text}</text:p>`;
  const contentXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">',
    '<office:body><office:text>',
    heading('Chapter One'),
    ...MARKUP_CH1.map(para),
    heading('Chapter Two'),
    ...MARKUP_CH2.map(para),
    '</office:text></office:body></office:document-content>',
    ''
  ].join('\n');
  const manifest = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">',
    '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>',
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>',
    '</manifest:manifest>',
    ''
  ].join('\n');
  return buildZip([
    {
      name: 'mimetype',
      data: Buffer.from('application/vnd.oasis.opendocument.text', 'utf8'),
      store: true
    },
    { name: 'content.xml', data: Buffer.from(contentXml, 'utf8') },
    { name: 'META-INF/manifest.xml', data: Buffer.from(manifest, 'utf8') }
  ]);
}

const fixtures = {
  'ordinary-chapters.epub': fixtureOrdinaryChapters(),
  'spine-order.epub': fixtureSpineOrder(),
  'footnotes-front.epub': fixtureFootnotesFrontMatter(),
  'large-book.epub': fixtureLargeBook(),
  'sample.pdf': fixturePdfWithOutline(),
  'scanned.pdf': fixturePdfScanned(),
  'columns.pdf': fixturePdfColumns(),
  'headers.pdf': fixturePdfRunningHeaders(),
  'rotated.pdf': fixturePdfRotated(),
  'narration.html': fixtureNarrationHtml(),
  'narration.md': fixtureNarrationMarkdown(),
  'narration.fb2': fixtureNarrationFb2(),
  'narration.docx': fixtureNarrationDocx(),
  'narration.odt': fixtureNarrationOdt()
};

const hashes = Object.fromEntries(
  Object.entries(fixtures).map(([name, data]) => [
    name,
    { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length }
  ])
);

if (verifyOnly) {
  if (!existsSync(HASHES_PATH)) {
    console.error('build-fixtures: missing generated-hashes.json; run without --verify first');
    process.exit(1);
  }
  const expected = JSON.parse(readFileSync(HASHES_PATH, 'utf8'));
  if (JSON.stringify(expected) !== JSON.stringify(hashes)) {
    for (const [name, info] of Object.entries(hashes)) {
      const want = expected[name];
      if (!want || want.sha256 !== info.sha256) {
        console.error(
          `build-fixtures: ${name} drifted (expected ${want?.sha256}, got ${info.sha256})`
        );
      }
    }
    process.exit(1);
  }
  console.log(`build-fixtures: verify passed (${Object.keys(hashes).length} fixtures unchanged)`);
  process.exit(0);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const [name, data] of Object.entries(fixtures)) {
  writeFileSync(path.join(OUT_DIR, name), data);
}
writeFileSync(HASHES_PATH, `${JSON.stringify(hashes, null, 2)}\n`);
console.log(`build-fixtures: wrote ${Object.keys(hashes).length} fixtures`);
for (const [name, info] of Object.entries(hashes)) {
  console.log(`  ${name}: ${info.bytes} bytes`);
}
