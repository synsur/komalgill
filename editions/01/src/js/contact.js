/* Contact — two enhancements over a form that already works without them: copy the address in one
   click, and send the note without leaving the page. */

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) { /* fall through to the selection */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'sr';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
  ta.remove();
  return ok;
}

export function startContact() {
  const copy = document.getElementById('copy');
  const mail = document.getElementById('email');
  const said = document.getElementById('copy-said');
  if (copy && mail) {
    const label = copy.textContent;
    let timer = 0;
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      const address = mail.getAttribute('data-address') || mail.textContent.trim();
      const ok = await copyText(address);
      if (!ok) {
        // last resort: select it, so one keystroke copies
        const range = document.createRange();
        range.selectNodeContents(mail);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(range);
      }
      copy.textContent = ok ? copy.getAttribute('data-done') || 'Copied' : label;
      copy.classList.toggle('is-done', ok);
      if (said) said.textContent = ok ? 'Email address copied.' : 'Email address selected. Press Control or Command and C to copy it.';
      clearTimeout(timer);
      timer = setTimeout(() => {
        copy.textContent = label;
        copy.classList.remove('is-done');
        if (said) said.textContent = '';
      }, 2200);
    });
  }

  const form = document.getElementById('contact-form');
  const sent = document.getElementById('contact-sent');
  const failed = document.getElementById('contact-error');
  if (!form || !sent || !failed || !window.fetch) return;
  const send = form.querySelector('.send');
  const sendText = send ? send.querySelector('.gl') : null;
  const failText = failed.querySelector('.m-t');
  const failRest = failed.querySelector('.m-d');
  const failDefault = failText ? failText.textContent : '';
  const opened = performance.now();
  let busy = false;

  const show = (el, other) => {
    try {
      if (location.hash === '#contact-sent' || location.hash === '#contact-error') {
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch (err) { /* ignore history restrictions */ }
    other.classList.remove('is-on');
    other.classList.add('is-off');
    el.classList.remove('is-off');
    el.classList.add('is-on');
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(form);
    const body = {
      name: String(data.get('name') || ''),
      contact: String(data.get('contact') || ''),
      message: String(data.get('message') || ''),
      kg_hp: String(data.get('kg_hp') || ''),
      form_elapsed_s: Math.round((performance.now() - opened) / 100) / 10,
    };
    busy = true;
    if (send) send.disabled = true;
    const sendLabel = sendText ? sendText.textContent : '';
    if (sendText) sendText.textContent = send.getAttribute('data-busy') || sendLabel;
    let ok = false, error = '';
    try {
      const res = await fetch(form.getAttribute('action'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      let json = null;
      try { json = await res.json(); } catch (err) { json = null; }
      ok = res.ok && !!json && json.ok === true;
      if (!ok && json && typeof json.error === 'string') error = json.error;
    } catch (err) {
      ok = false;
    }
    busy = false;
    if (send) send.disabled = false;
    if (sendText) sendText.textContent = sendLabel;
    if (ok) {
      form.reset();
      show(sent, failed);
    } else {
      if (failText) failText.textContent = error || failDefault;
      // the server's own messages already say where to write instead
      if (failRest) failRest.hidden = error.indexOf('@') >= 0;
      show(failed, sent);
    }
  });
}
