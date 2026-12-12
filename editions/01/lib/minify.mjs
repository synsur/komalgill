// Conservative minifiers for this edition's own CSS and JS. Node built-ins only.
// They remove comments and the whitespace that carries no meaning, and nothing else: no renaming, no
// rewriting. build.mjs parses the JS result before it ships it.

/* ───────── CSS ───────── */

export function minifyCss(src) {
  // split into code and the parts that must be kept byte for byte (strings, /*! notices */)
  const parts = [];
  let code = '';
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      if (src[i + 2] === '!') { parts.push([code, src.slice(i, stop).replace(/\s+/g, ' ')]); code = ''; }
      else code += ' ';
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      parts.push([code, src.slice(i, j + 1)]);
      code = '';
      i = j + 1;
    } else { code += c; i++; }
  }
  parts.push([code, '']);
  const squeeze = (s) => s
    .replace(/\s+/g, ' ')
    .replace(/ ?([{};,>]) ?/g, '$1')
    .replace(/: /g, ':')
    .replace(/;}/g, '}');
  let out = '';
  for (const [codePart, kept] of parts) {
    let s = squeeze(codePart);
    // a kept part stands in for whatever touched it; only a space that separated two words survives
    if (out.endsWith('*/') || !out) s = s.replace(/^ /, '');
    out += s + kept;
  }
  return out.replace(/;}/g, '}').trim() + '\n';
}

/* ───────── JS ───────── */

const PUNCTUATORS = [
  '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**',
];
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
// a line break after these never ends a statement …
const OPEN_AFTER = (tok) => tok !== ')' && tok !== ']' && tok !== '}' && tok !== '++' && tok !== '--';
// … and neither does one before these
const OPEN_BEFORE = new Set([')', ']', '}', ',', ';', ':', '?', '.', '=', '*', '%', '&', '|', '^', '<', '>']);
const WORD = /[A-Za-z0-9_$ -￿]/;

export function minifyJs(src) {
  let out = '';
  let prev = '', prevKind = '';
  let gap = 0;                      // whitespace since the last token: 0 none, 1 spaces, 2 a line break
  const n = src.length;

  const push = (tok, kind) => {
    if (out && gap) {
      const a = out[out.length - 1], b = tok[0];
      let keepLine = gap === 2;
      if (keepLine) {
        const openAfter = prevKind === 'punc' && OPEN_AFTER(prev);
        const openBefore = kind === 'punc' && (OPEN_BEFORE.has(b) || (b === '/' && prevKind !== 'punc'));
        if (openAfter || openBefore) keepLine = false;
      }
      if (keepLine) out += '\n';
      else if (
        (WORD.test(a) && WORD.test(b))
        || (a === '+' && b === '+') || (a === '-' && b === '-')
        || (a === '/' && (b === '/' || b === '*'))
        || (a === '<' && b === '!') || (a === '-' && b === '>')
        || (prevKind === 'num' && b === '.') || (prevKind === 'regex' && kind === 'word')
      ) out += ' ';
    }
    out += tok;
    prev = tok; prevKind = kind; gap = 0;
  };

  const skipString = (i, q) => {
    let j = i + 1;
    while (j < n && src[j] !== q) {
      if (src[j] === '\n') throw new Error('minifyJs: unterminated string');
      j += src[j] === '\\' ? 2 : 1;
    }
    return j + 1;
  };
  const skipTemplate = (i) => {
    let j = i + 1;
    while (j < n && src[j] !== '`') {
      if (src[j] === '\\') j += 2;
      else if (src[j] === '$' && src[j + 1] === '{') j = skipBraces(j + 1);
      else j++;
    }
    return j + 1;
  };
  // from a "{" to just past its match, stepping over strings, templates and comments
  const skipBraces = (i) => {
    let depth = 0, j = i;
    while (j < n) {
      const c = src[j];
      if (c === '{') { depth++; j++; }
      else if (c === '}') { depth--; j++; if (!depth) return j; }
      else if (c === '"' || c === "'") j = skipString(j, c);
      else if (c === '`') j = skipTemplate(j);
      else if (c === '/' && src[j + 1] === '/') { while (j < n && src[j] !== '\n') j++; }
      else if (c === '/' && src[j + 1] === '*') j = src.indexOf('*/', j + 2) + 2;
      else j++;
    }
    throw new Error('minifyJs: unterminated template expression');
  };

  for (let i = 0; i < n;) {
    const c = src[i];
    if (c === '\n' || c === '\r' || c === ' ' || c === ' ') { gap = 2; i++; continue; }
    if (c === ' ' || c === '\t' || c === ' ' || c === '﻿') { if (!gap) gap = 1; i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('minifyJs: unterminated comment');
      const body = src.slice(i, end + 2);
      if (body.includes('\n')) gap = 2; else if (!gap) gap = 1;
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") { const j = skipString(i, c); push(src.slice(i, j), 'str'); i = j; continue; }
    if (c === '`') { const j = skipTemplate(i); push(src.slice(i, j), 'tpl'); i = j; continue; }
    if (c === '/') {
      const regexHere = !out || (prevKind === 'punc' && prev !== ')' && prev !== ']') || (prevKind === 'word' && REGEX_AFTER_WORD.has(prev));
      if (regexHere) {
        let j = i + 1, inClass = false;
        while (j < n && (inClass || src[j] !== '/')) {
          if (src[j] === '\n') throw new Error('minifyJs: unterminated regular expression');
          if (src[j] === '\\') j++;
          else if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          j++;
        }
        j++;
        while (j < n && /[a-z]/i.test(src[j])) j++;
        push(src.slice(i, j), 'regex');
        i = j;
        continue;
      }
    }
    const rest = src.slice(i, i + 64);
    let m;
    if ((m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*(\.[\d_]*)?|\.\d[\d_]*)([eE][+-]?\d+)?)n?/.exec(rest)) && m[0]) {
      push(m[0], 'num'); i += m[0].length; continue;
    }
    if (WORD.test(c)) {
      let j = i + 1;
      while (j < n && WORD.test(src[j])) j++;
      push(src.slice(i, j), 'word'); i = j; continue;
    }
    const p = PUNCTUATORS.find((t) => src.startsWith(t, i)) || c;
    push(p, 'punc');
    i += p.length;
  }
  return out + '\n';
}
