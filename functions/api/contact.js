// Cloudflare Pages Function — POST /api/contact
// Supports both JSON fetch requests and zero-JS HTML form POST (application/x-www-form-urlencoded).
// Environment variables (set in Cloudflare Pages → Settings → Environment variables):
//   RESEND_API_KEY  — Resend API key for outbound delivery
//   CONTACT_TO      — Destination email (defaults to komal@revhance.com)
//   CONTACT_FROM    — Verified sender (e.g. "komalgill.com <contact@komalgill.com>")

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function respondJson(status, payload, extra = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

function redirectTo(request, hash) {
  const url = new URL(request.url);
  return Response.redirect(`${url.origin}/${hash}`, 303);
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return respondJson(405, { ok: false, error: 'Method not allowed.' }, { Allow: 'POST' });
  }

  const contentType = String(request.headers.get('content-type') || '');
  const isFormPost = /application\/x-www-form-urlencoded|multipart\/form-data/i.test(contentType);

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return respondJson(400, { ok: false, error: 'Could not read request body.' });
  }

  if (rawText.length > 64 * 1024) {
    return respondJson(413, { ok: false, error: 'Message is too long.' });
  }

  let body = {};
  if (/x-www-form-urlencoded/i.test(contentType)) {
    body = Object.fromEntries(new URLSearchParams(rawText));
  } else if (/application\/json/i.test(contentType)) {
    try {
      body = JSON.parse(rawText || '{}') || {};
    } catch {
      return respondJson(400, { ok: false, error: 'Invalid JSON payload.' });
    }
  } else {
    try {
      body = JSON.parse(rawText || '{}') || {};
    } catch {
      body = Object.fromEntries(new URLSearchParams(rawText));
    }
  }

  const name = String(body.name || '').trim();
  const contact = String(body.contact || '').trim();
  const message = String(body.message || '').trim();
  const honeypot = String(body.company_url || '').trim();
  const elapsed = Number(body.form_elapsed_s);

  // Silent drop for obvious bot spam
  const combined = `${name} ${contact} ${message}`;
  const linkCount = (combined.match(/https?:\/\//gi) || []).length;
  const isSpam =
    honeypot.length > 0 ||
    (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 2.5) ||
    combined.length > 8000 ||
    linkCount > 3 ||
    /\[url=|\[link=|<a\s+href=/i.test(combined);

  if (isSpam) {
    return isFormPost ? redirectTo(request, '#contact-sent') : respondJson(200, { ok: true });
  }

  if (!name || !contact || message.length < 4) {
    if (isFormPost) {
      return redirectTo(request, '#contact-error');
    }
    return respondJson(400, {
      ok: false,
      error: 'Please include your name, reply email, and a short message.',
    });
  }

  const apiKey = env && env.RESEND_API_KEY;
  const toEmail = (env && env.CONTACT_TO) || 'komal@revhance.com';
  const fromEmail = (env && env.CONTACT_FROM) || 'komalgill.com <contact@komalgill.com>';

  if (!apiKey) {
    return respondJson(503, {
      ok: false,
      error: 'Direct email delivery is not configured yet. Please email komal@revhance.com directly.',
    });
  }

  const subject = `[komalgill.com] Note from ${name.slice(0, 80)}`;
  const textBody = [
    `Name: ${name}`,
    `Reply contact: ${contact}`,
    '',
    message,
    '',
    '---',
    'Sent via https://komalgill.com/#contact',
  ].join('\n');

  const payload = {
    from: fromEmail,
    to: [toEmail],
    subject,
    text: textBody,
  };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
    payload.reply_to = contact;
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      return respondJson(502, {
        ok: false,
        error: 'Could not deliver note right now. Please email komal@revhance.com directly.',
      });
    }

    return isFormPost ? redirectTo(request, '#contact-sent') : respondJson(200, { ok: true });
  } catch {
    return respondJson(502, {
      ok: false,
      error: 'Could not deliver note right now. Please email komal@revhance.com directly.',
    });
  }
}
