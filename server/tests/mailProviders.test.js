import { describe, it, expect } from 'vitest';
import { createTestDb } from './helpers.js';
import { getMailConfig, mailConfigJson, setMailConfig } from '../src/services/mailConfig.js';
import { sendMail } from '../src/services/mailer.js';
import { MAIL_PROVIDERS, resolveMailProvider } from '../src/services/mailProviders.js';

const MESSAGE = { to: 'x@example.net', subject: 'Hello', text: 'Body' };
const BASE_ENV = { MAIL_FROM: 'rack@example.org', PUBLIC_URL: 'https://rack.example.org/' };

// A fetch that records what it was asked and answers as told.
function fakeFetch({ status = 200, body = '{}' } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  };
  return { calls, impl };
}

async function sendWith(env, fetchOpts) {
  const db = await createTestDb();
  const fetch = fakeFetch(fetchOpts);
  const result = await sendMail(db, MESSAGE, { env: { ...BASE_ENV, ...env }, fetchImpl: fetch.impl });
  return { result, calls: fetch.calls };
}

describe('mail provider from the environment', () => {
  it('is SMTP with no key, the first provider whose variables are all set otherwise', () => {
    expect(resolveMailProvider({}).provider).toBeNull();
    expect(resolveMailProvider({ SENDGRID_API_KEY: 'k' }).provider.id).toBe('sendgrid');
    // Mailgun needs its domain too.
    expect(resolveMailProvider({ MAILGUN_API_KEY: 'k' }).provider).toBeNull();
    expect(resolveMailProvider({ MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.example.org' }).provider.id).toBe('mailgun');
    expect(resolveMailProvider({ RESEND_API_KEY: ' ' }).provider).toBeNull();
  });

  it('MAIL_PROVIDER picks one outright, smtp included, and says what is wrong with it', () => {
    expect(resolveMailProvider({ MAIL_PROVIDER: 'smtp', RESEND_API_KEY: 'k' }).provider).toBeNull();
    expect(resolveMailProvider({ MAIL_PROVIDER: 'Postmark', RESEND_API_KEY: 'k', POSTMARK_SERVER_TOKEN: 't' }).provider.id).toBe('postmark');
    expect(resolveMailProvider({ MAIL_PROVIDER: 'pigeon' }).problem).toMatch(/not one of smtp, resend/);
    expect(resolveMailProvider({ MAIL_PROVIDER: 'brevo' }).problem).toMatch(/BREVO_API_KEY must be set/);
  });

  it('needs no SMTP host, and takes the addresses from MAIL_FROM / PUBLIC_URL', async () => {
    const db = await createTestDb();
    const config = await getMailConfig(db, { env: { ...BASE_ENV, RESEND_API_KEY: 're_x' } });
    expect(config.mail_from).toBe('rack@example.org');
    expect(config.public_url).toBe('https://rack.example.org');
    const json = mailConfigJson(config);
    expect(json.problem).toBeNull();
    expect(json.provider).toEqual({ id: 'resend', label: 'Resend', env: ['RESEND_API_KEY'] });
    // The page shows what the admin typed; the environment is a default, not a value.
    expect(json.mail_from).toBe('');
    expect(json.env_defaults).toEqual({ mail_from: 'rack@example.org', public_url: 'https://rack.example.org' });
    expect(JSON.stringify(json)).not.toContain('re_x');
  });

  it('lets what the admin typed win over the environment', async () => {
    const db = await createTestDb();
    const env = { ...BASE_ENV, RESEND_API_KEY: 'k' };
    await setMailConfig(db, { mail_from: 'typed@example.org' }, { env });
    const config = await getMailConfig(db, { env });
    expect(config.mail_from).toBe('typed@example.org');
    expect(mailConfigJson(config).mail_from).toBe('typed@example.org');
  });

  it('says why an unusable environment address cannot be used', async () => {
    const db = await createTestDb();
    const config = await getMailConfig(db, { env: { RESEND_API_KEY: 'k', MAIL_FROM: 'nope', PUBLIC_URL: 'x' } });
    expect(mailConfigJson(config).problem).toMatch(/MAIL_FROM cannot be used/);
    const unset = await getMailConfig(db, { env: { RESEND_API_KEY: 'k' } });
    expect(mailConfigJson(unset).problem).toMatch(/From address is not set/);
    const smtp = await getMailConfig(db, { env: {} });
    expect(mailConfigJson(smtp).problem).toMatch(/SMTP host is not set.*RESEND_API_KEY/);
  });
});

describe('sending through a provider', () => {
  it('Resend', async () => {
    const { result, calls } = await sendWith({ RESEND_API_KEY: 're_k' });
    expect(result).toEqual({ sent: true, problem: null });
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].init.headers.Authorization).toBe('Bearer re_k');
    expect(JSON.parse(calls[0].init.body)).toEqual({
      from: 'rack@example.org',
      to: ['x@example.net'],
      subject: 'Hello',
      text: 'Body',
    });
  });

  it('SendGrid', async () => {
    const { calls } = await sendWith({ SENDGRID_API_KEY: 'SG.k' }, { status: 202, body: '' });
    expect(calls[0].url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(calls[0].init.headers.Authorization).toBe('Bearer SG.k');
    const body = JSON.parse(calls[0].init.body);
    expect(body.personalizations[0].to).toEqual([{ email: 'x@example.net' }]);
    expect(body.content).toEqual([{ type: 'text/plain', value: 'Body' }]);
  });

  it('Postmark', async () => {
    const { calls } = await sendWith({ POSTMARK_SERVER_TOKEN: 'pm' });
    expect(calls[0].url).toBe('https://api.postmarkapp.com/email');
    expect(calls[0].init.headers['X-Postmark-Server-Token']).toBe('pm');
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ From: 'rack@example.org', To: 'x@example.net', TextBody: 'Body', MessageStream: 'outbound' });
  });

  it('Mailgun, US and EU', async () => {
    const us = await sendWith({ MAILGUN_API_KEY: 'mg', MAILGUN_DOMAIN: 'mg.example.org' });
    expect(us.calls[0].url).toBe('https://api.mailgun.net/v3/mg.example.org/messages');
    expect(us.calls[0].init.headers.Authorization).toBe(`Basic ${Buffer.from('api:mg').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(us.calls[0].init.body))).toEqual({
      from: 'rack@example.org',
      to: 'x@example.net',
      subject: 'Hello',
      text: 'Body',
    });
    const eu = await sendWith({ MAILGUN_API_KEY: 'mg', MAILGUN_DOMAIN: 'mg.example.org', MAILGUN_REGION: 'EU' });
    expect(eu.calls[0].url).toBe('https://api.eu.mailgun.net/v3/mg.example.org/messages');
  });

  it('Brevo', async () => {
    const { calls } = await sendWith({ BREVO_API_KEY: 'xkeysib' }, { status: 201 });
    expect(calls[0].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(calls[0].init.headers['api-key']).toBe('xkeysib');
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ sender: { email: 'rack@example.org' }, textContent: 'Body' });
  });

  it('MailerSend', async () => {
    const { calls } = await sendWith({ MAILERSEND_API_KEY: 'mlsn' }, { status: 202, body: '' });
    expect(calls[0].url).toBe('https://api.mailersend.com/v1/email');
    expect(calls[0].init.headers.Authorization).toBe('Bearer mlsn');
  });

  it('every provider is covered above', () => {
    expect(MAIL_PROVIDERS.map((p) => p.id)).toEqual(['resend', 'sendgrid', 'postmark', 'mailgun', 'brevo', 'mailersend']);
  });

  it('a refusal comes back as the problem, with the provider\'s words and not the key', async () => {
    const { result } = await sendWith(
      { RESEND_API_KEY: 'secret_key' },
      { status: 403, body: '{"message":"The rack@example.org domain is not verified"}' }
    );
    expect(result.sent).toBe(false);
    expect(result.problem).toMatch(/Resend refused the mail \(HTTP 403\).*not verified/);
    expect(result.problem).not.toContain('secret_key');
  });

  it('is not tried when the environment is not enough to send', async () => {
    const { result, calls } = await sendWith({ RESEND_API_KEY: 'k', MAIL_FROM: '' });
    expect(result.sent).toBe(false);
    expect(result.problem).toMatch(/not set up: the From address/);
    expect(calls).toHaveLength(0);
  });
});
