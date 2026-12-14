// Sending mail over a provider's HTTP API instead of SMTP.
//
// A host like Railway closes outbound SMTP below its paid plans, and every
// transactional mail service also answers over HTTPS on 443, which nothing
// blocks. So the deployer sets ONE environment variable — the provider's API
// key — and mail works, with nothing typed on the admin page but (optionally)
// the From address and the public URL, which MAIL_FROM / PUBLIC_URL can also
// carry. The key never touches the database and is never served: it is read
// from the environment at the moment a mail is sent.
//
// Which provider: MAIL_PROVIDER names one outright (`smtp` included, to keep
// the admin page's SMTP account while a key happens to be set); otherwise the
// first provider below whose key is present wins; otherwise SMTP.
//
// Each provider is one `send(message, env, fetchImpl)` that throws with the
// provider's own complaint when the mail is refused. The complaint never
// carries the key: it is the response body the provider sent back.

const TIMEOUT_MS = 15000;
const MAX_ERROR_LENGTH = 300;

async function postOrThrow(fetchImpl, label, url, init) {
  const res = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  if (res.ok) return;
  let body;
  try {
    body = (await res.text()).trim().replace(/\s+/g, ' ');
  } catch {
    body = '';
  }
  if (body.length > MAX_ERROR_LENGTH) body = `${body.slice(0, MAX_ERROR_LENGTH)}…`;
  throw new Error(`${label} refused the mail (HTTP ${res.status})${body ? `: ${body}` : ''}`);
}

function jsonInit(headers, body) {
  return {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

export const MAIL_PROVIDERS = [
  {
    id: 'resend',
    label: 'Resend',
    env: ['RESEND_API_KEY'],
    send: (m, env, fetchImpl) =>
      postOrThrow(
        fetchImpl,
        'Resend',
        'https://api.resend.com/emails',
        jsonInit(
          { Authorization: `Bearer ${env.RESEND_API_KEY}` },
          { from: m.from, to: [m.to], subject: m.subject, text: m.text }
        )
      ),
  },
  {
    id: 'sendgrid',
    label: 'SendGrid',
    env: ['SENDGRID_API_KEY'],
    send: (m, env, fetchImpl) =>
      postOrThrow(
        fetchImpl,
        'SendGrid',
        'https://api.sendgrid.com/v3/mail/send',
        jsonInit(
          { Authorization: `Bearer ${env.SENDGRID_API_KEY}` },
          {
            personalizations: [{ to: [{ email: m.to }] }],
            from: { email: m.from },
            subject: m.subject,
            content: [{ type: 'text/plain', value: m.text }],
          }
        )
      ),
  },
  {
    id: 'postmark',
    label: 'Postmark',
    env: ['POSTMARK_SERVER_TOKEN'],
    send: (m, env, fetchImpl) =>
      postOrThrow(
        fetchImpl,
        'Postmark',
        'https://api.postmarkapp.com/email',
        jsonInit(
          { 'X-Postmark-Server-Token': env.POSTMARK_SERVER_TOKEN },
          {
            From: m.from,
            To: m.to,
            Subject: m.subject,
            TextBody: m.text,
            MessageStream: env.POSTMARK_MESSAGE_STREAM || 'outbound',
          }
        )
      ),
  },
  {
    // Mailgun sends from a DOMAIN, and keeps EU accounts on their own host.
    id: 'mailgun',
    label: 'Mailgun',
    env: ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN'],
    send: (m, env, fetchImpl) => {
      const host = String(env.MAILGUN_REGION || '').toLowerCase() === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
      const form = new URLSearchParams({ from: m.from, to: m.to, subject: m.subject, text: m.text });
      const auth = Buffer.from(`api:${env.MAILGUN_API_KEY}`).toString('base64');
      return postOrThrow(
        fetchImpl,
        'Mailgun',
        `https://${host}/v3/${encodeURIComponent(env.MAILGUN_DOMAIN)}/messages`,
        {
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        }
      );
    },
  },
  {
    id: 'brevo',
    label: 'Brevo',
    env: ['BREVO_API_KEY'],
    send: (m, env, fetchImpl) =>
      postOrThrow(
        fetchImpl,
        'Brevo',
        'https://api.brevo.com/v3/smtp/email',
        jsonInit(
          { 'api-key': env.BREVO_API_KEY },
          { sender: { email: m.from }, to: [{ email: m.to }], subject: m.subject, textContent: m.text }
        )
      ),
  },
  {
    id: 'mailersend',
    label: 'MailerSend',
    env: ['MAILERSEND_API_KEY'],
    send: (m, env, fetchImpl) =>
      postOrThrow(
        fetchImpl,
        'MailerSend',
        'https://api.mailersend.com/v1/email',
        jsonInit(
          { Authorization: `Bearer ${env.MAILERSEND_API_KEY}` },
          { from: { email: m.from }, to: [{ email: m.to }], subject: m.subject, text: m.text }
        )
      ),
  },
];

const hasAll = (provider, env) => provider.env.every((key) => String(env[key] ?? '').trim() !== '');

// Which way mail goes under this environment: a provider record, or null for
// SMTP. `problem` is set when the environment asks for something it cannot
// have (an unknown MAIL_PROVIDER, or a named one whose variables are missing).
export function resolveMailProvider(env = process.env) {
  const named = String(env.MAIL_PROVIDER ?? '').trim().toLowerCase();
  if (named === 'smtp') return { provider: null, problem: null };
  if (named) {
    const provider = MAIL_PROVIDERS.find((p) => p.id === named);
    if (!provider) {
      return {
        provider: null,
        problem: `MAIL_PROVIDER '${named}' is not one of smtp, ${MAIL_PROVIDERS.map((p) => p.id).join(', ')}`,
      };
    }
    if (!hasAll(provider, env)) {
      return { provider, problem: `MAIL_PROVIDER is ${provider.id} but ${provider.env.join(' and ')} must be set` };
    }
    return { provider, problem: null };
  }
  return { provider: MAIL_PROVIDERS.find((p) => hasAll(p, env)) || null, problem: null };
}

// The provider's public description, for the admin page.
export function mailProviderJson(provider) {
  return provider ? { id: provider.id, label: provider.label, env: provider.env } : null;
}
