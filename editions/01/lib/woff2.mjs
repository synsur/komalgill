// Reads the character map and the advance widths out of a WOFF2 file, so the build can tell when the site
// sets a character the subset font does not carry, and how wide a word will be set. Node built-ins only
// (zlib's Brotli).

import { brotliDecompressSync } from 'node:zlib';

const KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
  'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
  'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

export function woff2Tables(buf) { return woff2Read(buf).tables; }

// the font's tables as stored, and which of them WOFF2 stored in its transformed form
export function woff2Read(buf) {
  if (buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2 file');
  const numTables = buf.readUInt16BE(12);
  const compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const b = buf[at++];
      v = (v << 7) | (b & 0x7f);
      if (!(b & 0x80)) return v >>> 0;
    }
    throw new Error('bad WOFF2 table directory');
  };
  const dir = [];
  for (let t = 0; t < numTables; t++) {
    const flags = buf[at++];
    let tag;
    if ((flags & 0x3f) === 0x3f) { tag = buf.toString('latin1', at, at + 4); at += 4; } else tag = KNOWN_TAGS[flags & 0x3f];
    const version = flags >> 6;
    const origLength = base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    dir.push({ tag, transformed, length: transformed ? base128() : origLength });
  }
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  const tables = {};
  const transformed = new Set();
  let offset = 0;
  for (const entry of dir) {
    tables[entry.tag] = data.subarray(offset, offset + entry.length);
    if (entry.transformed) transformed.add(entry.tag);
    offset += entry.length;
  }
  return { tables, transformed };
}

// every code point the font maps to a glyph
export function woff2CodePoints(buf) { return new Set(woff2Glyphs(woff2Tables(buf)).keys()); }

// code point → glyph id, from the font's best Unicode cmap subtable
function woff2Glyphs(tables) {
  const cmap = tables.cmap;
  if (!cmap) throw new Error('the font has no cmap table');
  const glyphs = new Map();
  const numTables = cmap.readUInt16BE(2);
  let best = null;
  for (let t = 0; t < numTables; t++) {
    const platform = cmap.readUInt16BE(4 + t * 8), encoding = cmap.readUInt16BE(6 + t * 8), offset = cmap.readUInt32BE(8 + t * 8);
    const format = cmap.readUInt16BE(offset);
    const rank = format === 12 ? 3 : format === 4 && (platform === 3 || platform === 0) ? 2 : 0;
    if (rank && (!best || rank > best.rank)) best = { rank, format, offset, platform, encoding };
  }
  if (!best) throw new Error('the font has no Unicode cmap subtable this reader knows');
  const o = best.offset;
  if (best.format === 4) {
    const segCount = cmap.readUInt16BE(o + 6) / 2;
    const ends = o + 14, starts = ends + segCount * 2 + 2, deltas = starts + segCount * 2, ranges = deltas + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const end = cmap.readUInt16BE(ends + s * 2), start = cmap.readUInt16BE(starts + s * 2);
      const delta = cmap.readUInt16BE(deltas + s * 2), range = cmap.readUInt16BE(ranges + s * 2);
      for (let c = start; c <= end && c < 0xffff; c++) {
        let glyph;
        if (range === 0) glyph = (c + delta) & 0xffff;
        else {
          const g = cmap.readUInt16BE(ranges + s * 2 + range + (c - start) * 2);
          glyph = g === 0 ? 0 : (g + delta) & 0xffff;
        }
        if (glyph) glyphs.set(c, glyph);
      }
    }
  } else {
    const groups = cmap.readUInt32BE(o + 12);
    for (let g = 0; g < groups; g++) {
      const start = cmap.readUInt32BE(o + 16 + g * 12), end = cmap.readUInt32BE(o + 20 + g * 12), first = cmap.readUInt32BE(o + 24 + g * 12);
      for (let c = start; c <= end; c++) glyphs.set(c, first + (c - start));
    }
  }
  return glyphs;
}

/* How wide the font sets a run of text, in em, before letter-spacing and kerning (kerning only ever
   tightens this font's pairs, so the figure errs wide). A character the font lacks counts as `missing` em. */
export function woff2Measure(buf, missing = 0.62) {
  const { tables, transformed } = woff2Read(buf);
  const { head, hhea, hmtx } = tables;
  if (!head || !hhea || !hmtx) throw new Error('the font has no horizontal metrics');
  const unitsPerEm = head.readUInt16BE(18);
  const metrics = hhea.readUInt16BE(34);                  // numberOfHMetrics
  // as stored by WOFF2 the table may be transformed: a flags byte, then the advances with no side bearings between them
  const advance = (glyph) => {
    const g = Math.min(glyph, metrics - 1);               // glyphs past the last entry share its advance
    return transformed.has('hmtx') ? hmtx.readUInt16BE(1 + g * 2) : hmtx.readUInt16BE(g * 4);
  };
  const glyphs = woff2Glyphs(tables);
  return (text) => {
    let em = 0;
    for (const ch of String(text)) {
      const glyph = glyphs.get(ch.codePointAt(0));
      em += glyph === undefined ? missing : advance(glyph) / unitsPerEm;
    }
    return em;
  };
}
