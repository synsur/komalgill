// Zero-dependency static build script for komalgill.ca (Edition 01 — Meridian Glass)
// Usage: node tools/build.mjs

import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CONTENT_DIR = join(ROOT, 'content');
const NOTES_DIR = join(CONTENT_DIR, 'notes');
const EDITION_DIR = join(ROOT, 'editions', '01');
const DIST = join(ROOT, 'dist');

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#F6F3EC"/><rect x="6.5" y="4.5" width="19" height="23" rx="2" fill="none" stroke="#161513" stroke-width="1.5"/><line x1="11.5" y1="5.5" x2="11.5" y2="26.5" stroke="#161513" stroke-width="1" opacity="0.45"/><line x1="16" y1="5.5" x2="16" y2="26.5" stroke="#161513" stroke-width="1" opacity="0.45"/><line x1="20.5" y1="5.5" x2="20.5" y2="26.5" stroke="#161513" stroke-width="1" opacity="0.45"/><circle cx="16" cy="15" r="4.5" fill="#F6F3EC" stroke="#161513" stroke-width="1.4"/></svg>`;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hash10(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 10);
}

function formatDateHuman(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  if (!y || !m || !d) return isoDate;
  return `${months[m - 1]} ${d}, ${y}`;
}

function formatRfc822(isoDate) {
  const dt = new Date(`${isoDate}T12:00:00-05:00`);
  return Number.isNaN(dt.getTime()) ? new Date().toUTCString() : dt.toUTCString();
}

function parseMarkdownInline(text) {
  let out = esc(text);
  // Inline code
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Links [label](url)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_m, label, url) => {
    const ext = url.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${url}"${ext}>${label}</a>`;
  });
  // Bold **...**
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic *...*
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out;
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let listItems = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push(`<p>${parseMarkdownInline(para.join(' '))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!listItems.length) return;
    blocks.push(`<ul>\n${listItems.map((li) => `  <li>${parseMarkdownInline(li)}</li>`).join('\n')}\n</ul>`);
    listItems = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    if (line.startsWith('## ')) {
      flushPara();
      flushList();
      blocks.push(`<h2>${parseMarkdownInline(line.slice(3).trim())}</h2>`);
      continue;
    }
    if (line.startsWith('- ')) {
      flushPara();
      listItems.push(line.slice(2).trim());
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks.join('\n\n');
}

function parseNoteFile(raw, filename) {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    throw new Error(`Note ${filename} missing YAML frontmatter`);
  }
  const meta = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    meta[key] = val;
  }
  const bodyMd = match[2].trim();
  const wordCount = bodyMd.split(/\s+/).filter(Boolean).length;
  const computedRead = `${Math.max(1, Math.round(wordCount / 200))} min read`;
  return {
    slug: meta.slug || filename.replace(/\.md$/, ''),
    number: meta.number || 'FN',
    title: meta.title || filename,
    date: meta.date || '2026-12-11',
    summary: meta.summary || '',
    readingTime: meta.readingTime || computedRead,
    bodyMd,
    bodyHtml: renderMarkdown(bodyMd),
  };
}

function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function renderHead({
  site,
  title,
  description,
  canonicalPath,
  ogType = 'website',
  cssPath,
  jsPath,
  jsonLd = null,
  noindex = false,
}) {
  const domain = site.domain.replace(/\/$/, '');
  const canonicalUrl = canonicalPath ? `${domain}${canonicalPath}` : null;
  const ogImageUrl = `${domain}/og.png`;
  const robots = noindex
    ? 'noindex, follow'
    : 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="${robots}">
  <meta name="theme-color" content="#F5F2EB">
${canonicalUrl ? `  <link rel="canonical" href="${esc(canonicalUrl)}">\n` : ''}  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="alternate" type="application/rss+xml" title="${esc(site.person.name)} — Field Notes" href="/feed.xml">
  <link rel="preload" href="/assets/fonts/newsreader-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/assets/fonts/archivo-variable.woff2" as="font" type="font/woff2" crossorigin>
  <meta property="og:site_name" content="${esc(site.person.name)}">
  <meta property="og:type" content="${esc(ogType)}">
  <meta property="og:locale" content="en_CA">
${canonicalUrl ? `  <meta property="og:url" content="${esc(canonicalUrl)}">\n` : ''}  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:image" content="${esc(ogImageUrl)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Komal Gill — Founder of Revhance Inc., with sunlit fluted Starphire glass refracting caustics over honed travertine.">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(ogImageUrl)}">
  <link rel="stylesheet" href="${cssPath}">
  <script src="${jsPath}" defer></script>
${jsonLd ? `  <script type="application/ld+json">\n${JSON.stringify(jsonLd, null, 2)}\n  </script>\n` : ''}</head>`;
}

function renderSubpageHeader(site, active = '') {
  return `  <header class="subpage-header">
    <div class="subpage-header-inner">
      <nav class="top-nav" aria-label="Primary">
        <a class="monogram" href="/">${esc(site.person.name)}</a>
        <a class="top-nav-link" href="/#works">Works</a>
        <a class="top-nav-link" href="/notes"${active === 'notes' ? ' aria-current="page"' : ''}>Notes</a>
        <a class="top-nav-link" href="/#contact">Contact</a>
      </nav>
      <div class="datum" aria-label="Location: ${esc(site.person.location.city)}, ${esc(site.person.location.shortCoord)}">
        <span>${esc(site.person.location.city)}</span>
        <span class="datum-sep" aria-hidden="true">&middot;</span>
        <span class="datum-coord">${esc(site.person.location.shortCoord)}</span>
      </div>
    </div>
  </header>`;
}

function renderFooter(site) {
  return `  <footer class="site-footer">
    <div class="footer-inner">
      <span>${esc(site.person.name)} &middot; ${esc(site.person.location.city)}, ${esc(site.person.location.country)}</span>
      <nav class="footer-links" aria-label="Site footer">
        <a href="/notes">Notes</a>
        <a href="/colophon">${esc(site.colophon.footerLabel)}</a>
        <a href="/llms.txt">llms.txt</a>
        <a href="/feed.xml">RSS</a>
        <a href="${esc(site.person.github.url)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="mailto:${esc(site.person.email)}">${esc(site.person.email)}</a>
      </nav>
    </div>
  </footer>`;
}

function buildHomeJsonLd(site) {
  const domain = site.domain.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Person',
        '@id': `${domain}/#person`,
        name: site.person.name,
        url: `${domain}/`,
        jobTitle: site.person.role,
        description: site.person.bio,
        email: `mailto:${site.person.email}`,
        address: {
          '@type': 'PostalAddress',
          addressLocality: site.person.location.city,
          addressRegion: site.person.location.region,
          addressCountry: site.person.location.countryCode,
        },
        founder: { '@id': `${domain}/#org` },
        worksFor: { '@id': `${domain}/#org` },
        sameAs: [site.person.github.url, `${site.studio.url}/`],
      },
      {
        '@type': 'Organization',
        '@id': `${domain}/#org`,
        name: site.studio.name,
        url: `${site.studio.url}/`,
        description: site.studio.summary,
        founder: { '@id': `${domain}/#person` },
        email: `mailto:${site.person.email}`,
      },
      {
        '@type': 'WebSite',
        '@id': `${domain}/#website`,
        name: site.person.name,
        url: `${domain}/`,
        inLanguage: 'en',
        publisher: { '@id': `${domain}/#person` },
      },
      {
        '@type': 'WebPage',
        '@id': `${domain}/#webpage`,
        url: `${domain}/`,
        name: `${site.person.name} — Founder of ${site.studio.name}`,
        description: site.person.bio,
        isPartOf: { '@id': `${domain}/#website` },
        about: { '@id': `${domain}/#person` },
        mainEntity: { '@id': `${domain}/#person` },
        dateModified: site.dateModified,
      },
      {
        '@type': 'ItemList',
        '@id': `${domain}/#works`,
        name: `Selected Software by ${site.person.name}`,
        numberOfItems: site.works.length,
        itemListElement: site.works.map((w, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': w.schemaType || 'SoftwareApplication',
            name: w.name,
            url: w.url,
            operatingSystem: w.operatingSystem,
            applicationCategory: w.applicationCategory,
            description: w.summary,
            author: { '@id': `${domain}/#person` },
            publisher: { '@id': `${domain}/#org` },
          },
        })),
      },
    ],
  };
}

function buildHomeHtml(site, notes, assets) {
  const workCount = String(site.works.length).padStart(2, '0');
  const drawerWorks = site.works
    .map(
      (w, idx) => `          <li class="drawer-work-item" data-index="${idx}">
            <a class="drawer-work-link" href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">
              <span class="drawer-work-num">${esc(w.catalogueNo)}</span>
              <span class="drawer-work-name">${esc(w.name)}</span>
              <span class="drawer-work-meta">${esc(w.medium)}</span>
              <span class="drawer-work-arrow" aria-hidden="true">&#8599;</span>
            </a>
          </li>`
    )
    .join('\n');

  const workRows = site.works
    .map(
      (w) => `        <li class="work-row">
          <span class="work-row-num">${esc(w.catalogueNo)}</span>
          <div class="work-row-identity">
            <a class="work-row-title" href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">${esc(w.name)}</a>
            <span class="work-row-medium">${esc(w.medium)}</span>
          </div>
          <div class="work-row-body">
            <p class="work-row-summary">${esc(w.summary)}</p>
            <p class="work-row-network"><strong>Network:</strong> ${esc(w.needsNetworkFor)}</p>
          </div>
          <a class="work-row-visit" href="${esc(w.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(w.name)} at ${esc(hostLabel(w.url))}">
            <span>${esc(hostLabel(w.url))}</span>
            <span aria-hidden="true">&#8599;</span>
          </a>
        </li>`
    )
    .join('\n');

  const noteRows = notes
    .map(
      (n) => `        <li class="note-row">
          <a class="note-row-link" href="/notes/${esc(n.slug)}">
            <span class="note-row-num">${esc(n.number)}</span>
            <div class="note-row-main">
              <h3>${esc(n.title)}</h3>
              <p>${esc(n.summary)}</p>
            </div>
            <span class="note-row-meta">${esc(n.date)} &middot; ${esc(n.readingTime)}</span>
          </a>
        </li>`
    )
    .join('\n');

  const head = renderHead({
    site,
    title: `${site.person.name} — Founder of ${site.studio.name}`,
    description: site.person.bio,
    canonicalPath: '/',
    ogType: 'profile',
    cssPath: assets.cssPath,
    jsPath: assets.jsPath,
    jsonLd: buildHomeJsonLd(site),
  });

  return `${head}
<body>
  <a class="skip-link" href="#main">Skip to content</a>

  <section class="meridian-hero" id="hero" aria-label="Introduction">
    <canvas class="optical-canvas" id="optical-canvas" aria-hidden="true"></canvas>

    <div class="fallback-scene" aria-hidden="true">
      <div class="fallback-beam"></div>
      <div class="fallback-caustics"></div>
      <div class="fallback-monolith">
        <div class="fallback-flutes"></div>
        <div class="fallback-lens"></div>
      </div>
    </div>

    <div class="gallery-frame">
      <header class="top-rail">
        <nav class="top-nav" aria-label="Primary">
          <a class="monogram" href="/" aria-label="Komal Gill home">KG</a>
          <a class="top-nav-link" href="#works">Works</a>
          <a class="top-nav-link" href="/notes">Notes</a>
          <a class="top-nav-link" href="#contact">Contact</a>
        </nav>
        <div class="datum" aria-label="Location: ${esc(site.person.location.city)}, ${esc(site.person.location.shortCoord)}">
          <span>${esc(site.person.location.city)}</span>
          <span class="datum-sep" aria-hidden="true">&middot;</span>
          <span class="datum-coord">${esc(site.person.location.shortCoord)}</span>
        </div>
      </header>

      <div class="identity-region">
        <div class="identity-block">
          <h1 class="display-name">${esc(site.person.name)}</h1>
          <p class="role-line">
            Founder of
            <a class="inline-studio" href="${esc(site.studio.url)}" target="_blank" rel="noopener noreferrer">${esc(site.studio.name)}</a>
          </p>
          <p class="craft-line">${esc(site.person.craftLine)}</p>
          <p class="pronunciation-cue" aria-label="Pronounced ${esc(site.person.pronunciation.respelling)}">${esc(site.person.pronunciation.ipa)}</p>
        </div>
      </div>

      <div class="bottom-rail">
        <nav class="primary-links" aria-label="Quick links">
          <button
            type="button"
            class="rail-link"
            id="works-trigger"
            aria-haspopup="dialog"
            aria-expanded="false"
            aria-controls="works-drawer"
          >
            <span>Works</span>
            <span class="link-count" aria-label="${site.works.length} software works">${workCount}</span>
          </button>

          <a class="rail-link" href="${esc(site.studio.url)}" target="_blank" rel="noopener noreferrer">
            <span>${esc(site.studio.name)}</span>
            <span class="link-ext" aria-hidden="true">&#8599;</span>
          </a>

          <a class="rail-link" href="${esc(site.person.github.url)}" target="_blank" rel="noopener noreferrer">
            <span>GitHub</span>
            <span class="link-ext" aria-hidden="true">&#8599;</span>
          </a>

          <a class="rail-link" href="mailto:${esc(site.person.email)}">
            <span>${esc(site.person.email)}</span>
          </a>
        </nav>

        <div class="rail-controls">
          <a class="scroll-cue" href="#works">Index &darr;</a>
          <button
            type="button"
            class="motion-toggle"
            id="motion-toggle"
            aria-pressed="false"
            aria-label="Pause daylight motion"
          >
            <span class="motion-dot" aria-hidden="true"></span>
            <span id="motion-label">Daylight</span>
          </button>
        </div>
      </div>
    </div>

    <div class="drawer-backdrop" id="drawer-backdrop" aria-hidden="true"></div>

    <aside
      class="works-drawer"
      id="works-drawer"
      role="dialog"
      aria-modal="true"
      aria-labelledby="works-drawer-title"
      aria-hidden="true"
      inert
    >
      <div class="drawer-header">
        <div class="drawer-heading">
          <h2 class="drawer-title" id="works-drawer-title">Selected Works</h2>
          <span class="drawer-count">${workCount}</span>
        </div>
        <button type="button" class="drawer-close" id="works-close" aria-label="Close works panel">
          <span>Close</span>
          <span class="drawer-key" aria-hidden="true">Esc</span>
        </button>
      </div>
      <p class="drawer-intro">
        Native Apple apps and local-first software built independently at ${esc(site.studio.name)}
      </p>
      <ol class="drawer-works-list">
${drawerWorks}
      </ol>
      <div class="drawer-footer">
        <a href="#works">Full catalogue &darr;</a>
        <a href="${esc(site.studio.url)}" target="_blank" rel="noopener noreferrer">${esc(site.studio.name)} &#8599;</a>
      </div>
    </aside>
  </section>

  <main id="main" class="monograph-shell">
    <section class="band band--first" id="works" aria-labelledby="works-heading">
      <div class="band-head">
        <div>
          <p class="band-kicker">01 &middot; Selected Works</p>
          <h2 class="band-title" id="works-heading">Independent studio &amp; shipped software</h2>
        </div>
        <a class="band-action" href="${esc(site.person.github.url)}" target="_blank" rel="noopener noreferrer">
          github.com/${esc(site.person.github.handle)} &#8599;
        </a>
      </div>

      <div class="studio-plinth">
        <div>
          <p class="studio-plinth-label">Studio &middot; ${esc(site.studio.location)}</p>
          <h3>${esc(site.studio.name)}</h3>
          <p>${esc(site.studio.summary)} Home to the native Apple apps and local-first tools listed below.</p>
        </div>
        <a class="plinth-btn" href="${esc(site.studio.url)}" target="_blank" rel="noopener noreferrer">
          Visit revhance.com &#8599;
        </a>
      </div>

      <ol class="works-ledger">
${workRows}
      </ol>
    </section>

    <section class="band" id="notes" aria-labelledby="notes-heading">
      <div class="band-head">
        <div>
          <p class="band-kicker">02 &middot; Field Notes</p>
          <h2 class="band-title" id="notes-heading">Writing on software &amp; craft</h2>
        </div>
        <a class="band-action" href="/notes">All notes &rarr;</a>
      </div>

      <ol class="notes-list">
${noteRows}
      </ol>
    </section>

    <section class="band" id="contact" aria-labelledby="contact-heading">
      <div class="band-head">
        <div>
          <p class="band-kicker">03 &middot; Direct Contact</p>
          <h2 class="band-title" id="contact-heading">Reach Komal directly</h2>
        </div>
      </div>

      <div class="contact-grid">
        <div>
          <p class="contact-lede">${esc(site.person.contactPrompt)}</p>
          <ul class="contact-channels">
            <li class="contact-channel">
              <span class="channel-label">Email</span>
              <span class="channel-value">
                <a href="mailto:${esc(site.person.email)}">${esc(site.person.email)}</a>
                <button type="button" class="copy-btn" id="copy-email-btn" data-email="${esc(site.person.email)}">Copy</button>
              </span>
            </li>
            <li class="contact-channel">
              <span class="channel-label">GitHub</span>
              <span class="channel-value">
                <a href="${esc(site.person.github.url)}" target="_blank" rel="noopener noreferrer">github.com/${esc(site.person.github.handle)} &#8599;</a>
              </span>
            </li>
            <li class="contact-channel">
              <span class="channel-label">Studio</span>
              <span class="channel-value">
                <a href="${esc(site.studio.url)}" target="_blank" rel="noopener noreferrer">${esc(hostLabel(site.studio.url))} &#8599;</a>
              </span>
            </li>
          </ul>
        </div>

        <form class="contact-form" id="contact-form" method="post" action="/api/contact" novalidate>
          <div class="form-field">
            <label for="contact-name">Your name</label>
            <input id="contact-name" name="name" type="text" autocomplete="name" required>
          </div>
          <div class="form-field">
            <label for="contact-reply">Email or reply contact</label>
            <input id="contact-reply" name="contact" type="email" autocomplete="email" required>
          </div>
          <div class="form-field">
            <label for="contact-message">Message</label>
            <textarea id="contact-message" name="message" required></textarea>
          </div>
          <div class="hp-trap" aria-hidden="true">
            <label for="contact-company">Company URL</label>
            <input id="contact-company" name="company_url" type="text" tabindex="-1" autocomplete="off">
            <input name="form_elapsed_s" type="hidden" value="5">
          </div>
          <div class="form-actions">
            <button type="submit" class="submit-btn" id="contact-submit">Send note</button>
            <p class="form-status" id="contact-status" role="status" aria-live="polite"></p>
          </div>
        </form>
      </div>
    </section>
  </main>

${renderFooter(site)}
</body>
</html>
`;
}

function buildNotesIndexHtml(site, notes, assets) {
  const domain = site.domain.replace(/\/$/, '');
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${domain}/notes#webpage`,
    url: `${domain}/notes`,
    name: `Field Notes — ${site.person.name}`,
    description: `Technical and design essays by ${site.person.name} on local-first software, design craft, and solo studio operations.`,
    isPartOf: { '@id': `${domain}/#website` },
    author: { '@id': `${domain}/#person` },
  };

  const rows = notes
    .map(
      (n) => `        <li class="note-row">
          <a class="note-row-link" href="/notes/${esc(n.slug)}">
            <span class="note-row-num">${esc(n.number)}</span>
            <div class="note-row-main">
              <h2>${esc(n.title)}</h2>
              <p>${esc(n.summary)}</p>
            </div>
            <span class="note-row-meta">${esc(n.date)} &middot; ${esc(n.readingTime)}</span>
          </a>
        </li>`
    )
    .join('\n');

  const head = renderHead({
    site,
    title: `Field Notes — ${site.person.name}`,
    description: `Technical and design essays by ${site.person.name} on local-first software, blank-page design runs, and solo studio operations.`,
    canonicalPath: '/notes',
    cssPath: assets.cssPath,
    jsPath: assets.jsPath,
    jsonLd,
  });

  return `${head}
<body>
  <a class="skip-link" href="#main">Skip to content</a>
${renderSubpageHeader(site, 'notes')}

  <main id="main" class="monograph-shell">
    <section class="band band--first">
      <p class="breadcrumb"><a href="/">Home</a> / Notes</p>
      <div class="band-head">
        <div>
          <h1 class="band-title">Field Notes</h1>
        </div>
        <a class="band-action" href="/feed.xml">RSS Feed</a>
      </div>
      <ol class="notes-list">
${rows}
      </ol>
    </section>
  </main>

${renderFooter(site)}
</body>
</html>
`;
}

function buildNoteArticleHtml(site, note, prevNote, nextNote, assets) {
  const domain = site.domain.replace(/\/$/, '');
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    '@id': `${domain}/notes/${note.slug}#article`,
    url: `${domain}/notes/${note.slug}`,
    headline: note.title,
    description: note.summary,
    datePublished: note.date,
    dateModified: note.date,
    inLanguage: 'en',
    author: {
      '@type': 'Person',
      '@id': `${domain}/#person`,
      name: site.person.name,
      url: `${domain}/`,
    },
    publisher: {
      '@type': 'Person',
      '@id': `${domain}/#person`,
      name: site.person.name,
      url: `${domain}/`,
    },
    mainEntityOfPage: `${domain}/notes/${note.slug}`,
  };

  const head = renderHead({
    site,
    title: `${note.title} — ${site.person.name}`,
    description: note.summary,
    canonicalPath: `/notes/${note.slug}`,
    ogType: 'article',
    cssPath: assets.cssPath,
    jsPath: assets.jsPath,
    jsonLd,
  });

  return `${head}
<body>
  <a class="skip-link" href="#main">Skip to content</a>
${renderSubpageHeader(site, 'notes')}

  <main id="main" class="article-shell">
    <article>
      <p class="breadcrumb"><a href="/">Home</a> / <a href="/notes">Notes</a> / ${esc(note.number)}</p>
      <h1 class="article-title">${esc(note.title)}</h1>
      <div class="article-meta">
        <span>${esc(note.number)}</span>
        <time datetime="${esc(note.date)}">${esc(formatDateHuman(note.date))}</time>
        <span>${esc(note.readingTime)}</span>
        <span>By ${esc(site.person.name)}</span>
      </div>

      <div class="prose">
${note.bodyHtml}
      </div>

      <nav class="article-nav" aria-label="Note navigation">
        ${prevNote ? `<a href="/notes/${esc(prevNote.slug)}">&larr; ${esc(prevNote.title)}</a>` : '<a href="/notes">&larr; All Field Notes</a>'}
        ${nextNote ? `<a href="/notes/${esc(nextNote.slug)}">${esc(nextNote.title)} &rarr;</a>` : '<a href="/#contact">Contact Komal &rarr;</a>'}
      </nav>
    </article>
  </main>

${renderFooter(site)}
</body>
</html>
`;
}

function buildColophonHtml(site, assets) {
  const domain = site.domain.replace(/\/$/, '');
  const host = hostLabel(site.domain);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${domain}/colophon#webpage`,
    url: `${domain}/colophon`,
    name: `Colophon — ${site.person.name}`,
    description: `How ${host} is built, its Editions protocol, authorship, typography, and zero-tracker architecture.`,
    isPartOf: { '@id': `${domain}/#website` },
    author: { '@id': `${domain}/#person` },
    dateModified: site.dateModified,
  };

  const head = renderHead({
    site,
    title: `Colophon — ${site.person.name}`,
    description: `Edition 01 (Meridian Glass), authorship division of labor, typography licenses, and privacy architecture for ${host}.`,
    canonicalPath: '/colophon',
    cssPath: assets.cssPath,
    jsPath: assets.jsPath,
    jsonLd,
  });

  return `${head}
<body>
  <a class="skip-link" href="#main">Skip to content</a>
${renderSubpageHeader(site, 'colophon')}

  <main id="main" class="article-shell">
    <p class="breadcrumb"><a href="/">Home</a> / Colophon</p>
    <h1 class="article-title">Colophon</h1>
    <div class="prose">
      <p>
        <code>${esc(host)}</code> is published as a living monograph backed by one canonical data kernel
        (<code>content/site.json</code> and plain Markdown notes) and self-contained static Editions with zero
        framework dependencies.
      </p>
    </div>

    <dl class="spec-list">
      <div class="spec-row">
        <dt>Current Edition</dt>
        <dd>Edition ${esc(site.colophon.edition)} &mdash; <strong>${esc(site.colophon.editionName)}</strong> (${esc(site.colophon.date)}). Real-time WebGL2 raymarched fluted Starphire glass and coupled Jacobian caustics over honed travertine, degrading cleanly to pure CSS and static HTML.</dd>
      </div>
      <div class="spec-row">
        <dt>Division of labor</dt>
        <dd>${esc(site.colophon.divisionOfLabor)}</dd>
      </div>
      <div class="spec-row">
        <dt>Promotion rule</dt>
        <dd>${esc(site.colophon.promotionRule)}</dd>
      </div>
      <div class="spec-row">
        <dt>Archive &amp; SEO hygiene</dt>
        <dd>${esc(site.colophon.archiveSeoRule)}</dd>
      </div>
      <div class="spec-row">
        <dt>Method disclosure</dt>
        <dd>${esc(site.colophon.methodDisclosure)}</dd>
      </div>
      <div class="spec-row">
        <dt>Typography</dt>
        <dd>
          Self-hosted <strong>Newsreader</strong> (<a href="/assets/fonts/Newsreader-OFL.txt">SIL OFL</a>) and
          <strong>Archivo</strong> (<a href="/assets/fonts/Archivo-OFL.txt">SIL OFL</a>), plus system monospace.
          Zero third-party font CDNs.
        </dd>
      </div>
      <div class="spec-row">
        <dt>Privacy &amp; security</dt>
        <dd>
          Zero analytics, zero cookies, zero third-party network requests. Served under a strict Content Security
          Policy with zero inline scripts or inline styles. Machine-readable summary available at
          <a href="/llms.txt">/llms.txt</a>.
        </dd>
      </div>
    </dl>
  </main>

${renderFooter(site)}
</body>
</html>
`;
}

function build404Html(site, assets) {
  const host = hostLabel(site.domain);
  const head = renderHead({
    site,
    title: `Page not found — ${site.person.name}`,
    description: `The page you requested could not be found on ${host}.`,
    canonicalPath: null,
    cssPath: assets.cssPath,
    jsPath: assets.jsPath,
    noindex: true,
  });

  return `${head}
<body>
  <a class="skip-link" href="#main">Skip to content</a>
${renderSubpageHeader(site)}

  <main id="main" class="article-shell">
    <p class="breadcrumb">404 &middot; Not Found</p>
    <h1 class="article-title">Nothing sits at this address.</h1>
    <div class="prose">
      <p>The page may have moved, or the address may have a typo. Return to the <a href="/">front page</a>, browse <a href="/notes">Field Notes</a>, or write directly to <a href="mailto:${esc(site.person.email)}">${esc(site.person.email)}</a>.</p>
    </div>
  </main>

${renderFooter(site)}
</body>
</html>
`;
}

function buildLlmsTxt(site, notes) {
  const domain = site.domain.replace(/\/$/, '');
  const lines = [
    `# ${site.person.name}`,
    '',
    `> ${site.person.bio}`,
    '',
    `- Canonical URL: ${domain}/`,
    `- Pronunciation: ${site.person.pronunciation.ipa} (${site.person.pronunciation.respelling})`,
    `- Role: ${site.person.role}`,
    `- Location: ${site.person.location.city}, ${site.person.location.country}`,
    `- Studio: ${site.studio.name} (${site.studio.url})`,
    `- GitHub: ${site.person.github.url}`,
    `- Contact: ${site.person.email}`,
    '',
    '## Selected Works',
    '',
    ...site.works.map(
      (w) =>
        `- **${w.name}** (${w.medium}) — ${w.url}\n  ${w.summary} Network requirement: ${w.needsNetworkFor}`
    ),
    '',
    '## Field Notes',
    '',
    ...notes.map(
      (n) => `- [${n.title}](${domain}/notes/${n.slug}) (${n.date}) — ${n.summary}`
    ),
    '',
    '## Key Pages',
    '',
    `- Home: ${domain}/`,
    `- Notes Index: ${domain}/notes`,
    `- Colophon: ${domain}/colophon`,
    `- RSS Feed: ${domain}/feed.xml`,
    '',
  ];
  return lines.join('\n');
}

function buildSitemapXml(site, notes) {
  const domain = site.domain.replace(/\/$/, '');
  const urls = [
    { loc: `${domain}/`, lastmod: site.dateModified },
    { loc: `${domain}/notes`, lastmod: site.dateModified },
    ...notes.map((n) => ({ loc: `${domain}/notes/${n.slug}`, lastmod: n.date })),
    { loc: `${domain}/colophon`, lastmod: site.dateModified },
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${esc(u.loc)}</loc>
    <lastmod>${esc(u.lastmod)}</lastmod>
  </url>`
  )
  .join('\n')}
</urlset>
`;
}

function buildRobotsTxt(site) {
  const domain = site.domain.replace(/\/$/, '');
  return `# Allow all search engines and AI search crawlers (Googlebot, Bingbot,
# OAI-SearchBot, PerplexityBot, Claude-SearchBot, Applebot, etc.)
User-agent: *
Allow: /

Sitemap: ${domain}/sitemap.xml
`;
}

function buildFeedXml(site, notes) {
  const domain = site.domain.replace(/\/$/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(site.person.name)} — Field Notes</title>
    <link>${domain}/notes</link>
    <description>${esc(site.person.bio)}</description>
    <language>en-ca</language>
    <atom:link href="${domain}/feed.xml" rel="self" type="application/rss+xml"/>
${notes
  .map(
    (n) => `    <item>
      <title>${esc(n.title)}</title>
      <link>${domain}/notes/${esc(n.slug)}</link>
      <guid isPermaLink="true">${domain}/notes/${esc(n.slug)}</guid>
      <pubDate>${esc(formatRfc822(n.date))}</pubDate>
      <description>${esc(n.summary)}</description>
    </item>`
  )
  .join('\n')}
  </channel>
</rss>
`;
}

function buildHeadersFile() {
  return `# Prevent Cloudflare Pages preview and production subdomains from duplicate indexing
https://komalgill.pages.dev/*
  X-Robots-Tag: noindex, nofollow

https://:branch.komalgill.pages.dev/*
  X-Robots-Tag: noindex, nofollow

/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'
  Cache-Control: public, max-age=0, must-revalidate

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}

function buildRedirectsFile() {
  return `/editions /colophon 302
`;
}

async function main() {
  const site = JSON.parse(await readFile(join(CONTENT_DIR, 'site.json'), 'utf8'));
  const noteFiles = (await readdir(NOTES_DIR)).filter((f) => f.endsWith('.md')).sort();
  const notes = [];
  for (const f of noteFiles) {
    const raw = await readFile(join(NOTES_DIR, f), 'utf8');
    notes.push(parseNoteFile(raw, f));
  }
  notes.sort((a, b) => a.number.localeCompare(b.number));

  await rm(DIST, { recursive: true, force: true });
  await mkdir(join(DIST, 'assets', 'css'), { recursive: true });
  await mkdir(join(DIST, 'assets', 'js'), { recursive: true });
  await mkdir(join(DIST, 'assets', 'fonts'), { recursive: true });
  await mkdir(join(DIST, 'notes'), { recursive: true });

  // Fingerprint CSS & JS
  const cssBuf = await readFile(join(EDITION_DIR, 'css', 'site.css'));
  const jsBuf = await readFile(join(EDITION_DIR, 'js', 'meridian.js'));
  const cssFile = `site.${hash10(cssBuf)}.css`;
  const jsFile = `meridian.${hash10(jsBuf)}.js`;

  await writeFile(join(DIST, 'assets', 'css', cssFile), cssBuf);
  await writeFile(join(DIST, 'assets', 'js', jsFile), jsBuf);
  await cp(join(EDITION_DIR, 'assets', 'fonts'), join(DIST, 'assets', 'fonts'), { recursive: true });

  const ogSrc = join(EDITION_DIR, 'assets', 'og.png');
  if (existsSync(ogSrc)) {
    await cp(ogSrc, join(DIST, 'og.png'));
  }

  const assets = {
    cssPath: `/assets/css/${cssFile}`,
    jsPath: `/assets/js/${jsFile}`,
  };

  await writeFile(join(DIST, 'icon.svg'), FAVICON_SVG);
  await writeFile(join(DIST, 'index.html'), buildHomeHtml(site, notes, assets));
  await writeFile(join(DIST, 'notes.html'), buildNotesIndexHtml(site, notes, assets));
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    const prev = i > 0 ? notes[i - 1] : null;
    const next = i + 1 < notes.length ? notes[i + 1] : null;
    await writeFile(join(DIST, 'notes', `${note.slug}.html`), buildNoteArticleHtml(site, note, prev, next, assets));
  }
  await writeFile(join(DIST, 'colophon.html'), buildColophonHtml(site, assets));
  await writeFile(join(DIST, '404.html'), build404Html(site, assets));
  await writeFile(join(DIST, 'llms.txt'), buildLlmsTxt(site, notes));
  await writeFile(join(DIST, 'sitemap.xml'), buildSitemapXml(site, notes));
  await writeFile(join(DIST, 'robots.txt'), buildRobotsTxt(site));
  await writeFile(join(DIST, 'feed.xml'), buildFeedXml(site, notes));
  await writeFile(join(DIST, '_headers'), buildHeadersFile());
  await writeFile(join(DIST, '_redirects'), buildRedirectsFile());

  console.log(`Built Edition ${site.colophon.edition} (${site.colophon.editionName}) -> ${DIST}`);
  console.log(`  CSS: ${assets.cssPath} (${cssBuf.length} B)`);
  console.log(`  JS:  ${assets.jsPath} (${jsBuf.length} B)`);
  console.log(`  Pages: /, /notes, ${notes.map((n) => `/notes/${n.slug}`).join(', ')}, /colophon, /404`);
  console.log(`  Meta: /robots.txt, /sitemap.xml, /llms.txt, /feed.xml, /_headers, /_redirects${existsSync(ogSrc) ? ', /og.png' : ' (og.png pending)'}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
