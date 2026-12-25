import express from 'express';
import cookieParser from 'cookie-parser';
import { csrfProtection } from './csrf.js';
import { cspHeaders, CSP_REPORT_PATH } from './csp.js';
import { createLimiters } from './rateLimit.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { moduleRoutes } from './routes/modules/index.js';
import { systemRoutes } from './routes/systems.js';
import { rackRoutes } from './routes/racks/index.js';
import { manualRoutes } from './routes/manuals.js';
import { importRoutes } from './routes/imports.js';
import { questionRoutes } from './routes/questions/index.js';
import { configRoutes } from './routes/config.js';
import { siteRoutes } from './routes/site.js';
import { llmRoutes } from './routes/llm.js';
import { usageRoutes } from './routes/usage.js';
import { jobRoutes } from './routes/jobs.js';
import { noteRoutes } from './routes/notes.js';
import { exportRoutes } from './routes/exports.js';
import { patchRoutes } from './routes/patches/index.js';
import { compositionRoutes } from './routes/compositions/index.js';
import { oauthRoutes } from './routes/oauth.js';
import { deviceRoutes } from './routes/devices.js';
import { scopeRoutes } from './routes/scope.js';
import { captureRoutes } from './routes/captures.js';
import { clipRoutes } from './routes/clips.js';
import { audioRoutes } from './routes/audio.js';
import { linkRoutes } from './routes/links.js';
import { panelRoutes } from './routes/panels.js';
import { shareRoutes } from './routes/shares.js';
import { performanceRoutes } from './routes/performances.js';
import { cspReportRoutes } from './routes/cspReports.js';
import { presetRoutes } from './routes/presets.js';
import { robotoRoutes } from './routes/roboto.js';
import { robotoDeviceRoutes } from './routes/robotoDevice.js';

export function createApp(
  db,
  {
    manualsDir,
    exportsDir,
    capturesDir,
    panelsDir,
    // The nginx-internal prefix panel files are served under, when nginx
    // sends them itself (routes/panels.js); null streams them from here.
    panelsAccelPrefix = null,
    videosDir,
    rateLimit,
    hub,
    bus = null,
    fetchImpl,
    runImpl,
    csrf,
    // The mail transport (services/mailer.js); tests hand in a recorder.
    mailImpl,
  } = {}
) {
  const app = express();
  // nginx is the only hop in front of the server and it sets X-Forwarded-For.
  // Without this the rate limiters would see every request as coming from the
  // proxy's address and put all users in one bucket — one noisy client would
  // lock out everyone else.
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '40mb' }));
  app.use(cookieParser());

  // Cache policy for the API. Every response here is one user's own state,
  // so no shared cache may keep it and no browser may reuse it without
  // asking — express already puts an ETag on the JSON, which turns that ask
  // into a 304 when nothing changed. Said out loud rather than left to the
  // heuristics: a response with no Cache-Control at all is one a proxy is
  // free to make its own decision about. The routes that stream
  // content-addressed bytes (panels, captures, manuals) override this with
  // their own immutable policy.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-cache');
    next();
  });
  // Sessions, provider tokens and device grants go further: those responses
  // carry credentials and should not reach a disk cache at all. What a linked
  // program fetches with its token is for that program, not for a cache.
  for (const prefix of ['/api/auth', '/api/llm', '/api/oauth', '/api/devices', '/api/roboto/device']) {
    app.use(prefix, (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });
  }

  // Content security policy for the API. Nothing served from here is a page:
  // every response is JSON or a stream of bytes, so the policy is that a
  // browser talked into treating one of them as a document may load nothing
  // and run nothing. The policy the CLIENT SHELL is served under is nginx's
  // (nginx/csp.conf) — see csp.js, which holds both ends of the reasoning.
  app.use('/api', cspHeaders());

  // Registered before the limiters so probes never consume a request budget.
  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // Cross-site request forgery: every state-changing request the browser
  // labels as another site's is refused before any router sees it — the
  // session cookie authenticates the browser, not the page that made it ask.
  // The rules (and the CSRF_TRUSTED_ORIGINS escape hatch) live in csrf.js.
  app.use('/api', csrfProtection(csrf));

  const limiters = createLimiters(rateLimit);
  app.use('/api', limiters.api);
  app.use('/api/auth/login', limiters.credentials);
  app.use('/api/auth/password', limiters.credentials);
  app.use('/api/auth/email', limiters.credentials);
  app.use('/api/auth/verify-email', limiters.credentials);
  // The one write with no session behind it, so it is held to a bucket of
  // its own on top of the shared one.
  app.use(CSP_REPORT_PATH, limiters.reports);

  app.use('/api/auth', authRoutes(db, { mailImpl }));
  app.use('/api/users', userRoutes(db, { mailImpl }));
  // runImpl is the test seam for the keyless yt-dlp listings (module
  // tutorial search, channel scan), like fetchImpl is for outbound HTTP.
  app.use('/api/modules', moduleRoutes(db, { manualsDir, panelsDir, videosDir, fetchImpl, runImpl }));
  app.use('/api/systems', systemRoutes(db));
  app.use('/api/racks', rackRoutes(db, { manualsDir, fetchImpl, runImpl }));
  app.use('/api/manuals', manualRoutes(db, { manualsDir }));
  app.use('/api/panels', panelRoutes(db, { panelsDir, accelPrefix: panelsAccelPrefix }));
  app.use('/api/imports', importRoutes(db));
  app.use('/api/questions', questionRoutes(db));
  app.use('/api/config', configRoutes(db, { mailImpl }));
  // The handful of settings every user sees (the footer's Discord link).
  app.use('/api/site', siteRoutes(db));
  // Per-user LLM provider accounts: who each user's model runs bill to.
  app.use('/api/llm', llmRoutes(db, { fetchImpl }));
  app.use('/api/usage', usageRoutes(db));
  // The bus lets the route tell every connected user the queue is running
  // again; without one, resuming is simply not announced.
  app.use('/api/jobs', jobRoutes(db, { bus }));
  app.use('/api/notes', noteRoutes(db));
  app.use('/api/shares', shareRoutes(db));
  // Where the browser posts what the policy refused, and where an admin
  // reads it. Posting is unauthenticated by necessity; everything else on
  // the route is the admin's.
  app.use(CSP_REPORT_PATH, cspReportRoutes(db));
  app.use('/api/exports', exportRoutes(db, { exportsDir }));
  app.use('/api/patches', patchRoutes(db));
  app.use('/api/compositions', compositionRoutes(db));
  // Oscilloscope integration: /api/oauth is the device's half of the linking
  // flow (unauthenticated by necessity), everything else is the user's.
  app.use('/api/oauth', oauthRoutes(db));
  app.use('/api/devices', deviceRoutes(db, { hub }));
  app.use('/api/scope', scopeRoutes(db, { hub, capturesDir, runImpl }));
  app.use('/api/captures', captureRoutes(db, { capturesDir }));
  app.use('/api/clips', clipRoutes(db, { capturesDir }));
  // Recordings of a module or a patch, and the links kept beside a record.
  app.use('/api/audio', audioRoutes(db, { capturesDir, runImpl }));
  app.use('/api/links', linkRoutes(db));
  // Videos of people playing their systems, shown to every account.
  app.use('/api/performances', performanceRoutes(db));
  // Rack builds: the linked program's half first — its device token is the
  // only thing it accepts — then the user's, behind the session.
  app.use('/api/roboto/device', robotoDeviceRoutes(db, { manualsDir }));
  app.use('/api/roboto', robotoRoutes(db));
  app.use('/api/presets', presetRoutes(db));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
