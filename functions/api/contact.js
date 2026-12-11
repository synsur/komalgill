// Cloudflare Pages Function — POST /api/contact
// Supports both JSON fetch requests and zero-JS HTML form POST (application/x-www-form-urlencoded).
// Environment variables (set in Cloudflare Pages → Settings → Environment variables):
//   RESEND_API_KEY  — Resend API key for outbound delivery
//   CONTACT_TO      — Destination email (defaults to komal@revhance.com)
//   CONTACT_FROM    — Verified sender (e.g. "komalgill.ca <contact@komalgill.ca>")

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const MAX_BYTES = 64 * 1024;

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

  // Same-origin only. Browsers attach Origin on POST requests, including plain HTML form posts.
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return respondJson(403, { ok: false, error: 'Cross-origin requests are not accepted.' });
  }

  const contentType = String(request.headers.get('content-type') || '');
  const isFormPost = /application\/x-www-form-urlencoded/i.test(contentType);
  const fail = (status, error) =>
    isFormPost ? redirectTo(request, '#contact-error') : respondJson(status, { ok: false, error });

  if (Number(request.headers.get('content-length')) > MAX_BYTES) {
    return fail(413, 'Message is too long.');
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return fail(400, 'Could not read request body.');
  }

  if (rawText.length > MAX_BYTES) {
    return fail(413, 'Message is too long.');
  }

  let body = {};
  if (isFormPost) {
    body = Object.fromEntries(new URLSearchParams(rawText));
  } else {
    try {
      body = JSON.parse(rawText || '{}') || {};
    } catch {
      return respondJson(400, { ok: false, error: 'Invalid JSON payload.' });
    }
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    body = {};
  }

  const name = String(body.name || '').trim();
  const contact = String(body.contact || '').trim();
  const message = String(body.message || '').trim();
  const honeypot = String(body.kg_hp || '').trim();
  const elapsed = Number(body.form_elapsed_s);

  // Silent drop only for bot signals a real person won't trigger: hidden field or impossibly fast submit.
  const isBot =
    honeypot.length > 0 || (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 2.5);
  if (isBot) {
    return isFormPost ? redirectTo(request, '#contact-sent') : respondJson(200, { ok: true });
  }

  if (!name || !contact || message.length < 4) {
    return fail(400, 'Please include your name, reply email, and a short message.');
  }

  // Limits a real person can hit return a visible error instead of a silent fake success.
  const combined = `${name} ${contact} ${message}`;
  const linkCount = (combined.match(/https?:\/\//gi) || []).length;
  if (combined.length > 8000 || linkCount > 3 || /\[url=|\[link=|<a\s+href=/i.test(combined)) {
    return fail(
      400,
      'Please keep the note under 8,000 characters and three links, or email komal@revhance.com directly.'
    );
  }

  const apiKey = env && env.RESEND_API_KEY;
  const toEmail = (env && env.CONTACT_TO) || 'komal@revhance.com';
  const fromEmail = (env && env.CONTACT_FROM) || 'komalgill.ca <contact@komalgill.ca>';

  if (!apiKey) {
    return fail(
      503,
      'Direct email delivery is not configured yet. Please email komal@revhance.com directly.'
    );
  }

  const safeName = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 80);
  const subject = `[komalgill.ca] Note from ${safeName}`;
  const textBody = [
    `Name: ${name}`,
    `Reply contact: ${contact}`,
    '',
    message,
    '',
    '---',
    'Sent via https://komalgill.ca/#contact',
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
      return fail(502, 'Could not deliver note right now. Please email komal@revhance.com directly.');
    }

    return isFormPost ? redirectTo(request, '#contact-sent') : respondJson(200, { ok: true });
  } catch {
    return fail(502, 'Could not deliver note right now. Please email komal@revhance.com directly.');
  }
}
