// A small, safe Markdown renderer for the notes. Node built-ins only.
// Blocks: headings, paragraphs, bullet and numbered lists, block quotes, fenced code, rules.
// Inline: code, strong, emphasis, links, <autolinks>. Raw HTML is escaped, never passed through.

export const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const unesc = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

export const stripTags = (html) => unesc(String(html).replace(/<[^>]*>/g, ''));

export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const SAFE_URL = /^(https?:\/\/|mailto:|\/(?!\/)|#)/i;

export function inline(src) {
  const held = [];
  const hold = (html) => { held.push(html); return `\u0000${held.length - 1}\u0000`; };
  let s = String(src);
  // code spans first: nothing inside them is markup
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (m, ticks, code) => hold(`<code>${esc(code.trim())}</code>`));
  s = s.replace(/<(https?:\/\/[^\s<>]+)>/g, (m, url) => hold(`<a href="${esc(url)}">${esc(url)}</a>`));
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+&quot;(.*?)&quot;)?\)/g, (m, text, url, title) => {
    const href = unesc(url);
    if (!SAFE_URL.test(href)) return m;
    return hold(`<a href="${esc(href)}"${title ? ` title="${title}"` : ''}>`) + text + hold('</a>');
  });
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/\b__(?=\S)([\s\S]*?\S)__\b/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1<em>$2</em>').replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?![_\w])/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => held[+i]);
}

const FENCE = /^(`{3,}|~{3,})\s*[\w+-]*\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}(\*{3,}|-{3,}|_{3,})\s*$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const NUMBER = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

export function render(markdown, state = { ids: new Set() }) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const startsBlock = (l) => FENCE.test(l) || HEADING.test(l) || RULE.test(l) || BULLET.test(l) || NUMBER.test(l) || QUOTE.test(l);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = FENCE.exec(line))) {
      const fence = m[1];
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence)) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
    } else if ((m = HEADING.exec(line))) {
      // the page title is the only h1: headings in a note start one level down
      const tag = 'h' + Math.min(6, Math.max(2, m[1].length));
      const html = inline(m[2]);
      let id = slugify(stripTags(html)) || 'section';
      for (let k = 2; state.ids.has(id); k++) id = id.replace(/-\d+$/, '') + '-' + k;
      state.ids.add(id);
      out.push(`<${tag} id="${id}">${html}</${tag}>`);
      i++;
    } else if (RULE.test(line)) {
      out.push('<hr>');
      i++;
    } else if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && (m = QUOTE.exec(lines[i]))) { body.push(m[1]); i++; }
      out.push(`<blockquote>${render(body.join('\n'), state)}</blockquote>`);
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const pattern = BULLET.test(line) ? BULLET : NUMBER;
      const tag = pattern === BULLET ? 'ul' : 'ol';
      const items = [];
      while (i < lines.length) {
        if ((m = pattern.exec(lines[i]))) { items.push(m[1]); i++; }
        else if (lines[i].trim() && items.length && /^\s+\S/.test(lines[i])) { items[items.length - 1] += ' ' + lines[i].trim(); i++; }
        else if (!lines[i].trim() && i + 1 < lines.length && pattern.test(lines[i + 1])) i++;      // a loose list
        else break;
      }
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
    } else {
      const body = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) body.push(lines[i++].trim());
      out.push(`<p>${inline(body.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

// "---\nkey: value\n---\nbody" → { meta, body }
export function frontMatter(source) {
  const text = String(source).replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const meta = {};
  if (!m) return { meta, body: text };
  for (const line of m[1].split('\n')) {
    const cut = line.indexOf(':');
    if (cut < 1 || /^\s*#/.test(line)) continue;
    let value = line.slice(cut + 1).trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    meta[line.slice(0, cut).trim()] = value;
  }
  return { meta, body: text.slice(m[0].length) };
}
