# Eurorack Assistant

[![Sponsor Aleph Void](https://img.shields.io/badge/Sponsor-Aleph%20Void-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/aleph-void)

[![CI](https://github.com/aleph-void/eurorack-assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/aleph-void/eurorack-assistant/actions/workflows/ci.yml)
[![CodeQL](https://github.com/aleph-void/eurorack-assistant/actions/workflows/codeql.yml/badge.svg)](https://github.com/aleph-void/eurorack-assistant/actions/workflows/codeql.yml)
[![codecov](https://codecov.io/gh/aleph-void/eurorack-assistant/branch/main/graph/badge.svg)](https://codecov.io/gh/aleph-void/eurorack-assistant)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/aleph-void/eurorack-assistant/badge)](https://scorecard.dev/viewer/?uri=github.com/aleph-void/eurorack-assistant)

An open-source web application for asking LLMs questions about **your** eurorack
modular synthesizer system. Import your module list, and the app automatically
finds each module's user manual, analyzes it into a structured description
(summary, jacks with voltage ranges and polarity, buttons, toggles, …), and then
answers your questions using the actual manuals as context.

It is the web version of the [eurorack-processor](https://github.com/nstarke/eurorack-processor)
scripts: manual research, download, analysis, and question answering are ports
of `find_manuals.py`, `process_manuals.py`, and `ask.py`.

![The modules page, listing an imported rack with each module's manual and analysis status](images/modules.png)

## Features

- **Multi-user**: an admin account (created at setup with a one-time random
  password) can create regular user accounts. Each user has their own system
  (module mappings, quantities, questions); the module records themselves —
  manuals and analyses — are shared, so a module researched once benefits every
  user who has it. Users can also attach additional private PDF documents to
  their own module instances.
- **Import** your modules three ways: newline-delimited free text
  (`Make Noise Maths` or `Make Noise,Maths`), a README.csv-style CSV, or a
  ModularGrid rack URL (module names only — everything the app records about a
  module is taken from its manual or its manufacturer's product page). A list
  may state each module's panel width: a CSV with a header row can carry an
  `hp` column, and a width written after a name (`Maths 20HP`) is read off it.
  Whatever the list does not say is filled in from the manual when it is
  analyzed.
- **Fully asynchronous pipeline** with live progress over a WebSocket:
  1. `import` job — parses the list and creates module records
  2. `find_manual` job (per module) — LLM web research finds the official
     manual PDF, downloads and validates it (archive.org fallback)
  3. `analyze_manual` job (per module) — the LLM reads the manual and returns a
     structured summary plus every component (input/output jacks with voltage
     ranges and unipolar/bipolar polarity, knobs, buttons, toggles, switches, …)
     stored with a `type` field
  4. `panel_image` job (per module) — finds the module's front plate and puts
     every analyzed component on it (see below)
  5. `extract_manual` job (per document) — poppler's `pdftotext` reads the PDF
     and the structure heuristics in `services/manualText.js` turn it back
     into markdown (headings, lists, paragraphs; running headers and page
     numbers dropped), stored for reading and full-text search (see below). No
     model runs unless the PDF turns out to be a scan with no text layer at
     all, so it costs nothing for almost every document — it is queued
     alongside the analysis rather than behind it.

  Gaps in all of that can be filled from the modules page ("Fill in missing
  details"): every module with no manual, no analyzed components, no panel
  picture, no HP width or no extracted text is queued for the one step that
  would supply it, and
  the modules that already have everything are left alone — redoing a complete
  analysis costs a model run per module and overwrites corrections made by
  hand. Re-discovering the manuals is an off-by-default option, for a module
  whose analysis is missing because the document found for it was the wrong
  one. "Rebuild every panel" is the same escape hatch for the panels: it sends
  every analyzed module back through `panel_image` even if it already has one,
  which is what to reach for when how panels are built has changed (nothing
  about a module itself ever says its markers were placed by older code). A
  panel picture you uploaded survives it — the job keeps the image and only
  works out its markers again.

  One module whose component inventory came out wrong can be redone from its
  own page ("Re-analyze components"): a `reanalyze_components` job fetches the
  module's product page from Perfect Circuit, Detroit Modular and Midwest
  Modular (each tends to tour the panel jack by jack), saves every page it
  finds as a shared document, and re-runs the analysis with those pages
  attached beside the manual. The button is disabled — and the API refuses —
  while any of those retailer pages already exists among the module's
  documents, since fetching them fresh is the point of the action.

  Each attempt of a job gets a time limit of 45 minutes, widened by the
  attempt count (45, then 90, then 135) — work that timed out because it is
  genuinely long would otherwise fail identically on every retry.
- **Front panels**: each module gets a picture of its front plate with its
  jacks and controls located on it. The panel image is researched on the web —
  the manufacturer's product page or a retailer's first, and ModularGrid only
  if neither has one, since it is a rack planner whose pictures are contributed
  rather than published. The LLM then marks where each analyzed component sits
  on it. When no usable photograph exists — or the one found turns out not to
  show this module straight on — the LLM reads the panel LAYOUT out of the
  manual instead (how many HP wide, where each control sits) and the server
  draws that as an SVG. Either way every jack ends up with a position, which is
  what makes the patch diagram possible.

  Where a photograph is used, what the model says about it is then **measured
  against the pixels** (`services/panelPixels.js`), because a model reading a
  photograph is reliable about which control it is looking at and only roughly
  right about where it is — measured over the first panels captured here, every
  marker landed about 2% of the panel's height low, dragged towards the
  silkscreened name printed under its control. So: the front plate is found by
  trimming the photograph's backdrop rather than by asking; the model is shown
  that crop rather than a module 4% of the way across a press shot; and every
  round component it places is finally snapped onto the most convincing
  circular feature near it, with whatever the snapped markers moved by carried
  into the LEDs and toggles too flat to snap. That took the error on those
  panels from 2.8–3.1mm RMS to 0.35–0.75mm. All of it degrades quietly: an
  image that cannot be decoded just keeps what the model said.

  Three rules keep "the most convincing feature near it" from being a licence
  to grab the wrong thing, each of them there because it was needed:

  - **A piece of hardware has one thing in its middle.** A jack's hole is
    black, a knob's cap dark; lettering and a maker's logo are ink and bare
    plate alternating, which averages out darker than the plate and reads as a
    dark round thing on contrast alone. Scoring the *unevenness* of the middle
    as well as the surround separates the two completely — on the 2hp 3:1 every
    jack scores 106 or better and the knob 87, while the "OUT" silkscreen, the
    "2hp" logo and both mounting slots fall under the floor entirely.
  - **The search reaches past the neighbouring control, and travel costs
    score.** A model that has lost count rather than drifted puts a marker a
    whole component away, further than any window tight enough to exclude the
    neighbour. So the window is wide and the nearest plausible hardware wins
    unless something further off is markedly more convincing.
  - **No two markers may claim the same hole**, since a panel has one marker
    per hole. The weaker claim is made to look again at what is left.

  What could not be snapped is corrected by **interpolating between the
  hardware above and below it** rather than by one median shift for the whole
  panel, so an error that grows as the model works down the panel is followed
  instead of averaged away.

  When it still lands wrong, **drag the marker onto the hardware it names** on
  the module page; it saves where you drop it. Resting on a marker says which
  control it is and what the manual says it does. A hand-placed marker lasts
  until the panel is rebuilt (a new upload, a re-analysis, "rebuild every
  panel"), which is also what puts markers back when re-analysis renumbers
  every component.

  One thing the panel job deliberately does **not** treat as an answer: a
  provider that is not answering. Plenty of modules genuinely have no findable
  photograph, and the drawn panel is the right result for those — but an
  expired login or an exhausted quota fails every call in the job identically,
  and read as "found nothing" it would replace every photographed panel in a
  rack with a column of circles and delete the photographs as orphans. So the
  job counts how many of its model calls came back readable, and if none did it
  fails instead, leaving the panel the module already has exactly where it is.

  You can also **supply your own panel picture** from the module page, either
  by uploading a PNG, JPEG, GIF or WebP file or by entering a direct image URL.
  A user-supplied panel replaces whatever the module had and is
  never replaced by research afterwards: the `panel_image` job is queued to
  locate this module's components on your picture instead, which is also what
  puts the markers back after a re-analysis. Remove it and the module goes back
  to a researched or drawn panel. Like the manual, the panel belongs to the
  shared module record, so everyone with that module racked sees it.
- **One-time document links**: "Copy link" beside any document on a module's
  documents page copies an address that opens the PDF without logging in —
  once, and only within ten minutes.
- **Searchable manuals**: every manual is also kept as text. The
  `extract_manual` job reads the PDF with `pdftotext` and rebuilds it as a
  markdown document — headings, lists and paragraphs recovered from line
  layout, words rejoined across line breaks, the header and page number
  repeated on every page dropped — stored in `manual_documents` behind a
  postgres GIN full-text index. No model runs, which is what makes it
  affordable to do for every document the app holds.

  Some manuals are scans, though: page images with no text layer, which no
  amount of structure recovery can read. Those (and any PDF poppler refuses
  outright) fall back to asking the LLM provider to transcribe the pages —
  the one thing the deterministic path cannot do at any price. It is a
  fallback and not the method: it fires only where `pdftotext` came back
  empty, and `manual_documents.source` records which of the two produced the
  text (`pdftotext` or `llm`). `extract_manual` therefore takes a model
  override of its own in the admin config, so the transcription can be pointed
  at a cheap model.

  The **Search manuals** page searches all of it at once: bare words, `"quoted
  phrases"` and `-exclusions`, ranked, each hit showing the matched words in
  context and linking to the module it belongs to. What you can search is
  exactly what you can read: the shared manuals of every module, plus the
  documents *you* uploaded — an upload is searchable and readable by its owner
  alone, never by other users.

  Attaching a document starts with the file: the name field fills itself in
  from the file's own name, and nothing is uploaded until you press Upload, so
  that name can be replaced first.

  Each document can also be **read as a page** rather than opened as a PDF
  (rendered from the markdown, with the source and a `.md` download a click
  away) — linked from the module page's Documents table and from every search
  hit.
- **Patch diagram**: a patch is drawn as the modules it uses, panel beside
  panel, with a coloured cable curving between the jacks each patch cable
  joins. Only the modules the patch actually touches are drawn (a patch
  snapshots the whole rack), optional cables are dashed, and a jack the panel
  could not place is shown in a strip under it rather than guessed onto the
  picture.
- **Ask questions**: the LLM first decides which of your modules — and which
  specific components — the question applies to, then you review that scope
  before the answer is generated: add or remove modules and components, and
  choose what to attach (each module's manual is preselected but can be
  deselected, plus your uploaded documents, previous answers, notes tied
  to the selected modules/components, oscilloscope captures, and your patches).
  Questions, answers, the reviewed scope, and the attachments are all stored
  and linked in the database.
- **Ask about a module**: a question asked on a module's own questions page
  needs none of that guesswork — the module is the scope, and you tick which
  of its jacks, knobs and switches the question is about right beside the box
  you type it in. No scoping pass runs at all: the question goes straight to
  the review step with your picks already selected.
- **Manuals go to the model as text, not as PDFs**: an attached manual is sent
  as the markdown the extraction already produced from it, which costs a
  fraction of what reading the PDF does — a model reading a PDF renders its
  pages to find out what is on them. Only a manual with no extracted text (a
  scan nothing could read) is still sent as the PDF, and the answer says so in
  the job log.
- **LLM runs on each user's own account**: model calls go through the Claude
  Code CLI (`claude -p`) or Codex CLI (`codex exec`), and every user connects
  their own provider account under Account → LLM provider — an in-app
  authorization flow for Claude (or a pasted `claude setup-token` token), a
  pasted `codex login` auth.json for Codex, or a plain API key for either.
  Each user also picks their own provider, default model, and per-job-type
  model overrides; blank falls back to the site default the admin configured
  (worker count and token budgets stay admin-only). Jobs will not run for a user with no
  connected account, and stored tokens are encrypted at rest with a key kept
  outside the database.
- **Patches**: record a patch against a snapshot of a rack — the cables, how
  every control is dialed in, what each instance is doing in this patch
  ("LXR #2 — ghost layer") and which bus or layer it belongs to. The snapshot
  keeps rendering after modules move racks, get re-analyzed or leave a rack.
  The manufacturer and module name an instance is snapshotted under can be
  corrected in place — useful for a piece of off-rack gear named in a hurry —
  as long as neither is left empty.
- **Fast patch entry**: every end of a cable is found by typing — arrow keys
  move through the matches, Enter takes one and moves to the next field —
  or the whole cable on one line (`maths eor > optomix ch1 in`), resolved as
  you type and never guessed when the words match more than one jack. Inputs
  that already have a cable in them are shown as such instead of being offered
  and refused; a cable can be reused as the starting point for a variant or
  turned around where both jacks allow it; "chain" mode starts the next cable
  where the last one landed; and a whole patch can be duplicated as the
  starting point for its next version.
- **Patch by voice**: say the cable instead of typing it — "connect make noise
  maths out one to 2hp div clock in" — and a tone tells you whether it went in,
  so your hands and your eyes stay on the case. Recognition runs either through
  the browser or through Whisper on your own machine; the microphone opens on a
  held key, a patch-mode session, a wake word, a key phrase Whisper listens for
  on your own machine ("create connection between…" / "disconnect connection
  between…"), or a MIDI footswitch; the microphone and the speaker the cues come
  out of are yours to choose, per browser and per account. Both ends
  are matched against this patch's jacks with the names speech reliably gets
  wrong already accounted for ("mats" → Maths, "two h p" → 2hp), and anything
  it is not sure of is asked about rather than guessed. See
  [docs/voice-patching.md](docs/voice-patching.md).
- **Patches as files**: a patch exports as a `.patch.json` file and imports
  back — into this account, or into somebody else's install. The file is
  written in names rather than ids (manufacturer and model for an instance,
  the jack's label for a cable end), so importing resolves it against the
  modules the importing user actually has; anything they do not have arrives
  by name and the import says which, rather than dropping it. Buses, labels,
  off-rack gear with its declared connection points, and expander/bridge links
  all survive the round trip.
- **Generated patches**: name a rack or a whole system, say how many cables
  you are willing to plug and — optionally — what the patch should be ("a
  slow evolving drone", "techno kick and acid line"), and a `generate_patch`
  job has the model wire one up. It reads every module in the snapshot (its
  jacks, controls, menu settings and normalled connections) and answers with
  cables; every cable it proposes then goes through the same legality rules
  as one you plug by hand, in the order the model ranked them, and the first
  ones within the budget are kept. A patch is not made in one answer: when a
  cable is refused the model is shown what landed, what was refused and why,
  and how much budget is left, and goes another round (re-routing, or taking
  back a cable it plugged) until the patch is complete. A patch is also more
  than its connections, so the job ends with a settings review over the
  patch as it stands, traced — the model goes through every module the patch
  uses and dials in the controls and menu settings it depends on (a VCA that
  must be open, a clock division, a waveform, a modulation depth). Each cable
  carries the model's note on what it is for, and the model's account of the
  patch becomes the description. The patch exists (marked "generating") from
  the moment you ask, so a name that is taken is refused immediately rather
  than an hour into the queue — and any patch, generated or hand-made, can be
  taken further from its cables or settings page with a new brief and a new
  budget; at a budget the patch already meets, only the settings are
  reviewed. A set of modules can be named too: ones the patch must make use
  of, or with "only these" the only ones it may use at all.
- **Where sound leaves**: a rack's outputs — the jacks that feed the
  speakers, the interface, the mixer on the desk — are marked on the racks
  page, and every new patch of the rack takes its own copy (edited on the
  patch's gear page, where gear declared inside the patch can be an exit
  too). The generator designs backwards from them and, if a traced patch
  reaches none, spends a round on exactly that; the flow page says whether a
  patch reaches one, the loose-ends list stops calling an output a dead end,
  and a question about a silent patch is told where the sound was meant to
  come out. Under "only these modules" the outputs stay available, so the
  patch can still be heard.
- **What to patch next**: every cable in your other patches is reduced to
  (module, jack) → (module, jack), counted, and offered here when both ends
  are free — a rack is patched in habits. Modules that receive signal and send
  none are listed as loose ends.
- **Signal flow**: patches are traced, not just listed. The analysis records
  each module's internal signal paths, normalled connections, routing switch
  sections, mult groups and stereo pairs, and the patch view follows every
  signal from its source through cables, mult copies, defaults, switches and
  module internals to everywhere it ends up — flagging splits, merges,
  feedback loops and paths that are only one of several alternatives. Only the
  modules the patch actually uses are traced — and the same goes for the
  normalled connections it lists: a patch snapshots the whole rack, but a
  module nothing is plugged into (and whose controls the patch does not dial
  in) is not part of the patch.
- **Ask about a patch**: a question can name one of your patches — from the
  Ask page or the "Ask about this patch" link on the patch itself. The patch is
  attached to the question as a document of its cables, control settings, the
  normalled connections it leaves intact or cancels and the signal flow they
  add up to, and the modules it uses are put in scope with their manuals.
- **Hardware that doesn't fit one panel**: connections that are not 3.5mm
  patch points (MIDI DIN/TRS, USB, S/PDIF, mics, ethernet) are typed as such
  and only patch into their own kind; expander panels joined by ribbon cable
  are declared on the module so signal traces across the pair; bridged pairs
  carry signals between two points of a system; and off-rack gear (a DAW, a
  MIDI interface, the PA) and modules the rack does not hold take part in a
  patch with connection points declared inside it.
- **Paths that depend on a setting**: a switch that chooses which signal is
  normalled to an input, or turns an output from a channel pass-through into a
  mix, is recorded with the control position it needs. Alternatives are shown
  as a selection rather than as signals summing, and recording the switch's
  position in a patch resolves the flow.
- **Private notes**: attach notes to modules, to specific components and to
  patches; a note can be reused across any number of them and is private to
  you until you share it.
- **Recordings**: what the rack actually sounds like, attached to a module (the
  bench take of one output) or to a patch (what the patch does). Three ways in:
  upload a file, record straight from the browser's audio input, or ask the
  connected oscilloscope to record what its interface is hearing. Every
  recording is measured with ffmpeg as it arrives — duration, sample rate,
  channel count, peak and RMS level in dBFS — and drawn once as its waveform
  above its spectrogram. That picture and those numbers are what a recording
  sends to the LLM when you attach one to a question: no model can listen to a
  wav, so the answer is given the measurement rather than a claim of having
  heard it.
- **Links**: the rest of the story lives elsewhere — the forum thread about the
  firmware, the maker's page, the video of the patch you are rebuilding, the
  build thread for the case. A link can be kept beside a module, a patch, a
  rack or a system, titled, annotated and ordered by hand. Links are private to
  you, `http`/`https` only, and nothing on the server ever fetches one.
- **Sharing**: a note, a patch, a question and its answer, a whole rack, or a
  document you uploaded can be shown to one other user, to several, or to
  everyone (including users added later). Sharing grants reading and nothing
  else — the owner stays the only one who can change or delete what they made,
  and clearing the recipient list takes it back. The Share button sits on each
  record and says who can currently see it; the **Shared** page lists both
  what other people have given you and what you have given out. A shared
  document also appears on the module page of whoever received it, credited to
  whoever sent it, and joins their manual search.
- **Oscilloscope integration**: an oscilloscope application (such as
  [CVOsc](https://github.com/aleph-void/CVOsc.com)) links itself to your
  account with an OAuth 2.0 device code you approve in the browser, then holds
  a WebSocket open. With a scope connected, a patch maps its channels to the
  jacks of the audio interface in it — an ES-9's inputs are matched and named
  after whatever the patch cables into them — and you can ask the scope for a
  waveform image and the tuner reading taken with it. Captures are filed under
  the patch's notes and can be attached to a question, so the LLM sees the
  measurement alongside the manuals. A device that supports `record_audio` can
  also be asked to record the sound itself, which lands as a recording on the
  patch or the module that asked. See
  [docs/oscilloscope-protocol.md](docs/oscilloscope-protocol.md).
- **Rack builds**: turn a rack into software modules for VCV Rack. You choose the
  modules and manuals and confirm; RobotoService, a program on your own computer
  linked with the same kind of device code, fetches the batch over HTTPS, builds
  it with your own AI provider and reports back, so the browser can be closed.
  A module's own page builds a preset for that module alone, asks the linked
  computer for the presets it has built for it, and keeps them: downloaded as
  the file RobotoRack imports, or deleted. *RobotoRack presets* in the menu
  lists them all with the module each belongs to, and sends presets to a linked
  computer's RobotoRack library.
  See [docs/roboto-builds.md](docs/roboto-builds.md).
- **Job privacy**: background jobs (and their live progress) are visible only
  to the user who triggered them (admins see all jobs). Shared module state
  still benefits everyone.
- **Token budgets**: both provider CLIs report what each run spent, and every
  run is recorded against the user whose job caused it — including the runs of
  an attempt that went on to fail, because those tokens were spent too. An
  admin can set an allowance per user over a rolling window (Configuration page
  for the default, Users page for one person's), and the Users page shows what
  everyone has spent. A user who reaches their allowance is told so when they
  ask for new work; work they had already queued stays in the queue and runs as
  the window rolls forward, rather than failing. Admins are exempt — the app
  that raises a budget has to still work when one runs out. The unit is tokens
  rather than money: only one of the two CLIs reports a cost, and on a
  subscription login that cost is a list-price comparison rather than a bill.
  Nothing is limited until an admin sets a budget.
- **One directory per model run**: every file an agent is allowed to read is
  copied into a directory made for that one call, and that directory is all it
  is given. Manuals and captures are stored content-addressed in one flat
  directory each, so pointing an agent at a file where it lives would hand it
  every other file beside it — including documents other users uploaded
  privately. See Security notes.
- **Out of tokens pauses that user's account**: when a provider CLI reports
  the subscription is exhausted, the account that hit the wall is paused
  rather than every job behind it burning three attempts on the same wall —
  and only that user's jobs wait, because every account is now personal. The
  job that hit it goes back on the queue with its attempt refunded, and the
  account resumes by itself at the reset time the provider named (an hour, if
  it named none) or when the user presses Resume Now on the LLM provider
  page.

## Container images and Railway

Every push to `main` publishes the two images the app runs as to GitHub
Container Registry (`.github/workflows/publish.yml`), for linux/amd64 and
linux/arm64:

- `ghcr.io/aleph-void/eurorack-assistant-server` — the API and job worker
- `ghcr.io/aleph-void/eurorack-assistant-nginx` — the built client and the proxy

Tags are `latest`/`main`, `sha-<short>`, and `1.2.3`/`1.2`/`1` for a `v1.2.3`
git tag. [docs/railway.md](docs/railway.md) deploys them on Railway as a
one-click template.

## Quick start

```sh
./setup.sh
```

The setup script does everything (Ubuntu is the supported target for automatic
installation; on other distros install Docker yourself first):

1. installs `docker.io` + `docker-compose-v2` via apt if missing,
2. installs Node.js 26 from [NodeSource](https://github.com/nodesource/distributions)'s
   apt repository when the host's `node` is missing or older (Ubuntu's own
   `nodejs` package is too old for the CLIs), then the `claude` and `codex`
   CLIs if missing (each user connects their own Claude or Codex account in
   the web UI afterwards),
3. installs the [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
   from AWS's installer if missing, for the daily S3 backup below (not fatal
   when it cannot: the backup job falls back to the `amazon/aws-cli`
   container),
4. generates `.env` (random database password), builds the images, migrates
   the database, and
5. creates the `admin` account — **its random password is printed once during
   setup and stored only as a bcrypt hash**. The admin must set their own
   password at the first login, and
6. installs `/etc/systemd/system/eurorack-assistant.service` (rendered from
   `deploy/eurorack-assistant.service`) and enables it, so the stack comes up at
   boot. The containers' own `restart: unless-stopped` covers crashes and
   reboots only until someone runs `docker compose stop` — after that Docker
   leaves them down across every later boot, and the unit is what makes it
   unconditional. Run `SKIP_BOOT_SERVICE=1 ./setup.sh` to leave the host's
   boot alone; under rootless Docker setup skips it and prints the user-unit
   equivalent instead, since a system unit would drive the wrong daemon.

The app is then at <http://localhost:8080>.

### HTTPS

Pass your domain to the setup script to serve TLS on port 443:

```sh
./setup.sh rack.example.com
```

When no certs exist in `/etc/letsencrypt/live/<fqdn>/` yet, setup requests
them from Let's Encrypt with `certbot certonly --standalone` (installing
certbot on Ubuntu if it is missing). That needs the domain's DNS pointing at
the host and port 80 reachable from the internet, and it agrees to the
Let's Encrypt subscriber agreement for you; set `CERTBOT_EMAIL=you@example.com`
to register the account with an address. If the request fails, setup says why
and stays on plain HTTP — fix the DNS or the port and re-run.

With certs in place, nginx serves <https://fqdn/> on port 443 with port 80
redirecting to it (the FQDN is remembered in `.env`, so later plain
`./setup.sh` runs keep TLS). Certs are mounted read-only from the host and
renewed by certbot's own timer; setup installs renewal hooks under
`/etc/letsencrypt/renewal-hooks/` (`deploy/certbot-renewal-hook.sh`) that
stop nginx for the renewal, since the standalone challenge needs port 80, and
start it again with the new cert. Certs obtained some other way (a DNS
challenge, say) still need a reload after renewal:
`docker compose exec nginx nginx -s reload` as a certbot deploy hook. With
rootless Docker, setup grants `rootlesskit` the `cap_net_bind_service`
capability so it can bind ports 80/443, and skips the renewal hooks (root's
certbot cannot reach your daemon) — stop and start nginx around renewals
yourself.

LLM credentials are per user, connected in the web UI (Account → LLM
provider) — the server no longer mounts or uses a login from the host. Each
user's tokens are AES-256-GCM encrypted in the database with a key generated
into the `llmkeys` volume (`/data/keys/llm-token.key`), and per-user CLI home
directories live in the `llm` volume; a database dump alone cannot use the
stored tokens, so back the key up alongside it if restored accounts should
keep working without re-authorizing.

Useful afterwards:

```sh
docker compose logs -f server   # watch the job worker
./reset-admin-password.sh       # new random admin password (printed once; forces a change at next login)
./backup-db.sh [--files]        # dump the database to /tmp on the host (or pass a path)
./restore-db.sh [--files <zip>] <dump-file>   # replace the database with a dump (stops the app during the restore)
./install-backup.sh <s3-bucket> # a full backup to S3 every day, keeping the newest 10 (see below)
./backup-to-s3.sh               # one full backup to S3 right now
docker compose down             # stop (data persists in volumes)
sudo systemctl status eurorack-assistant   # the boot unit (start/stop/restart drive compose)
```

`backup-db.sh` runs `pg_dump` inside the db container and streams the dump to
a timestamped file in the host's `/tmp` (pg_dump's custom format). The dump
covers the database only — the PDFs, panel pictures and scope captures live
in their own volumes, which `--files` zips to a second file beside the dump
(`...-files.zip`, written by `server/scripts/dump-data.js`). Handing that zip
to `restore-db.sh --files` puts the files back after the database restore;
files in the archive overwrite files on disk, extra files on disk are left
alone (the stores are content-addressed, so an extra file is unreferenced,
never wrong).

### Daily backups to S3

```sh
./install-backup.sh my-backups --now      # bucket name; --now also makes the first backup
```

`install-backup.sh` records the bucket in `.env` and installs a systemd timer
(`eurorack-assistant-backup.timer`, rendered from `deploy/`) that runs
`backup-to-s3.sh` once a day — at 03:17 host time by default, `--at HH:MM`
for another — and keeps the newest 10 backups in the bucket, deleting older
ones after each upload (`--keep N` for another count; `0` keeps everything).
Re-running `./setup.sh` keeps the timer current once a bucket is configured.
`--prefix <folder>` picks the folder in the bucket (default
`eurorack-assistant`); `--region` records `AWS_REGION`.

Each backup is **one object**, `eurorack-backup-<UTC stamp>.tar`, holding
everything a restore needs: `db.dump` (the database), `files.zip` (manuals,
panels, captures and recordings), `llm-token.key` (the key that decrypts the
stored LLM credentials — without it every restored user re-authorizes) and a
`MANIFEST` with the sha256 of each. The `llm` volume is not in it: the server
rebuilds those per-user CLI homes from the database and the key. The dump and
the zip are staged under `/var/tmp` (`BACKUP_TMP` in `.env` for somewhere
with more room) and the tar is streamed straight into the upload, so the host
never holds a second copy. A backup holds the key and every credential the
database stores, so the bucket must be private. To restore from one:

```sh
aws s3 cp s3://my-backups/eurorack-assistant/eurorack-backup-20260101-031700Z.tar .
tar -xf eurorack-backup-20260101-031700Z.tar
./restore-db.sh --files files.zip db.dump
docker compose cp llm-token.key server:/data/keys/llm-token.key && docker compose restart server
```

**Credentials.** The job runs as root through systemd and uses the AWS CLI
when one is on `PATH` (`setup.sh` installs v2), else the `amazon/aws-cli`
container image (so a host with docker still works without it). Give it
access any one of these ways:
an instance role on the host, `sudo aws configure` (root's `~/.aws`), or
`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` lines in `.env` (which the
installer makes `0600`). The identity needs `s3:PutObject`,
`s3:AbortMultipartUpload`, `s3:ListBucket` and `s3:DeleteObject` on the
bucket. `BACKUP_S3_ENDPOINT_URL` in `.env` points the job at an
S3-compatible store that is not AWS; `BACKUP_S3_STORAGE_CLASS` picks a
cheaper class. On a bucket with versioning on, a deleted backup is only a
delete marker — add a lifecycle rule expiring noncurrent versions, or the
old ones never free their space.

Pruning deletes only objects named like the job's own uploads under its
prefix, and only once the listing shows the backup just made; a listing that
cannot be read deletes nothing. Watch it with
`journalctl -u eurorack-assistant-backup.service` and
`systemctl list-timers eurorack-assistant-backup.timer`. Hosts without
systemd get the equivalent cron line printed instead; under rootless Docker
the installer prints the user-timer steps, as `setup.sh` does for the boot
unit.

## Architecture

```
browser ── nginx (:8080) ──┬── static Vue 3 client (built at image build time)
                           └── /api → Express server (:3000)
                                        ├── PostgreSQL (modules, components,
                                        │   questions, answers, jobs, users)
                                        ├── job worker (import / find_manual /
                                        │   analyze_manual / panel_image /
                                        │   extract_manual / scope_question /
                                        │   answer_question)
                                        ├── /api/ws WebSocket (live job progress
                                        │   and oscilloscope presence)
                                        ├── /api/devices/ws WebSocket (connected
                                        │   oscilloscope apps, request/response)
                                        └── claude -p / codex exec (LLM calls)
```

- `server/` — Express (ESM). Routes in `src/routes/`, LLM/domain logic in
  `src/services/`, the queue worker in `src/jobs/worker.js`. Sessions are
  httpOnly cookies backed by a `sessions` table; passwords are bcrypt hashes.
- `client/` — Vue 3 + Pinia + Vue Router (Vite). Live job progress arrives over
  the WebSocket and feeds the Jobs page, the Import page, and the badge on the
  menu button. Navigation uses a stable menu grouped into System (systems, racks, modules,
  import), Music (patches, compositions, performances), Knowledge (manual
  search, notes, questions, sharing), Tools (devices, jobs), Account, and
  Administration (admins only). Desktop section shortcuts sit in the top bar;
  the full menu is available at every screen size. Module and patch sections
  live in a separate, collapsible navigation panel within the page. On every
  module page, the title and rack context come first, followed by grouped
  sections for panel controls, signal behavior, reference, notes and questions,
  and measurement. Questions have one entry in that navigation. Module edits
  and rack membership sit in a labeled disclosure; overview analysis tools and
  panel image tools are grouped with the content they maintain. Active
  destinations stay highlighted on detail routes, and module links preserve
  the current rack. Global destinations are defined in `src/navigation.js`;
  record sections are in `src/components/RecordNavigation.vue`. Styling follows
  the Aleph Void palette in `src/style.css`.
- Database schema is created by the migrations in `server/migrations/`, applied
  automatically at server start (tracked in `schema_migrations`). Each is a
  module with `up`/`down` hooks run by `server/src/db/migrate.js`; see
  `server/migrations/README.md` for the format and `npm run migrate:status` /
  `npm run migrate:down` for the rest of the CLI.

### Data model (main tables)

| table | purpose |
| --- | --- |
| `users` | accounts; `is_admin` flag, `email` (required, one per account, with `email_verified_at` once the mailed link is followed), the lock (`failed_logins`, `locked_at`, `locked_reason`), `last_login_at` (the last successful password login), and `token_budget` — this user's own token allowance per window (NULL takes the configured default, 0 lifts the ceiling for them). `email_verifications` holds the hashed token of the outstanding confirmation. See `docs/accounts.md` |
| `modules` | **shared** module records with `manual_status` / `analysis_status` / `panel_status` — the manual is found, analyzed and drawn once, for everyone |
| `racks` | a user's named racks (unique name per user, `main rack` by default); strictly private to their owner |
| `rack_modules` | maps racks to the modules in them (per-rack quantity); "deleting" a module only unlinks it, and the same module can sit in many racks |
| `manuals` | PDF documents mapped to modules — `user_id NULL` is the shared auto-found manual; rows with a `user_id` are private documents that user attached to their own module instance |
| `manual_documents` | each document's text as markdown (`pdftotext` + the structure heuristics in `services/manualText.js`), with a GIN index on `to_tsvector('english', content)` — one row per `manuals` row, inheriting its visibility: `user_id NULL` is a shared manual's text, a `user_id` is that user's upload and is searchable by them alone |
| `module_components` | typed components (`input_jack`, `output_jack`, `bidirectional_jack`, `knob`, `slider`, `button`, `toggle`, `switch`, `display`, `other`) with `voltage_min`/`voltage_max`/`polarity`, a mult `group_label`, and `port_kind` for connections that are not 3.5mm patch points (`midi_din`, `usb`, `microphone`, …) |
| `module_panels` | the module's front plate: a photograph found on the web (`source` `image`) or the logical panel drawn from its manual (`generated`), stored content-addressed under `PANELS_DIR`, with the box of the image the panel occupies |
| `module_panel_components` | where each analyzed component sits on that panel, as fractions of the image — what the patch diagram draws cables between |
| `component_values` | the valid settings of a control: a `min`/`max` pair, or one `enum` row per discrete position |
| `component_routes` | module-internal signal paths (input jack → output jack) — what carries flow across a module; an output no route feeds is a signal generator |
| `component_normalizations` | default connections that hold until something overrides them, with what breaks them (`break_component_id` + `break_on`, for outputs normalled to outputs) |
| `component_switches` / `component_switch_steps` | routing switch sections: a common jack connected to exactly one step jack at a time |
| `component_pairs` | two jacks carrying the two halves of one signal (stereo L/R) |
| `module_expanders` | a host module and an expander panel joined by a ribbon cable, so routes and normals may cross between them |
| `module_path_hints` | what a manual said that could not be stored yet — a signal path running to another panel, or the name of an expander whose record does not exist or is not linked. Materialized whenever resolution becomes possible (the other panel is analyzed, or the two are linked), and kept afterwards so re-analyzing that panel does not lose the paths again |
| `patches` | a patch against a snapshot of a rack (module/component references are soft, so the snapshot survives changes to the rack) |
| `patch_modules` | one row per module instance in the patch, with its `label`, bus (`group_id`) and an `external` flag for off-rack gear |
| `patch_module_ports` | connection points declared inside the patch, for instances with no analyzed module behind them |
| `patch_cables` | a cable between two jacks, plus `note`, `optional`, `stacked` and `alt_group` |
| `patch_settings` | how a control is dialed in for this patch — and what resolves paths that depend on a switch position |
| `patch_groups` | named buses / layers within a patch |
| `patch_module_links` / `patch_module_link_jacks` | instances wired together without patch cables: `expander` pairs and `bridge` pairs (jack N ↔ jack N) |
| `notes` | per-user private notes |
| `note_modules` / `note_components` / `note_patches` | attach one note to any number of modules / components / patches |
| `shares` | one record (`note`, `patch`, `question`, `rack` or `document`) readable by one other user — or by everyone, when `user_id` is NULL |
| `oauth_clients` | applications allowed to obtain a device token (public clients; `cvosc` and `robotoservice` are seeded) |
| `device_authorizations` | in-flight device-grant codes: the hashed device code, the short user code, and whether the user approved it |
| `device_tokens` | issued device credentials (access + refresh stored as sha256 hashes), revocable from the web UI |
| `roboto_batches` / `roboto_commands` | racks confirmed for building by a linked RobotoService: the manifest as it was confirmed, whether it was fetched and the progress reported; the cancel and retry requests on their way to it |
| `roboto_preset_requests` / `module_presets` | the presets a linked RobotoService built for a module: the request for them on its way to that computer, and the exported files kept here, private to the user |
| `roboto_preset_deliveries` | kept presets on their way to a linked RobotoService, to go into the RobotoRack library there |
| `preset_notes` | the user's notes on a kept preset |
| `patch_scope_channels` | which scope channel watches which jack of which module instance, per patch — derived from the patch, overridable by hand |
| `captures` / `capture_channels` | a waveform image (content-addressed PNG under `CAPTURES_DIR`) and the tuner reading taken with it, per channel |
| `questions` | prompt, answer, status, error |
| `question_modules` | links a question to the modules in scope (LLM-suggested, then user-reviewed) |
| `question_components` | links a question to the specific components it pertains to (LLM-suggested, then user-reviewed) |
| `question_manuals` / `question_answers` / `question_notes` / `question_captures` | the documents the user attached during review: manual PDFs, previous answers, notes, oscilloscope captures |
| `question_patches` | the patches a question is about — the patch rides along as a document of its cables, settings, normalled connections and signal flow, and the modules it uses go into scope |
| `jobs` | the async queue (`import`, `find_manual`, `analyze_manual`, `reanalyze_components`, `panel_image`, `extract_manual`, `scope_question`, `answer_question`) with attempts + errors |
| `llm_usage` | one row per CLI invocation: the tokens it spent (fresh input, cached input, cache writes, output), the model that spent them, and the job and user it is billed to. `cost_usd` is filled in where the provider reports one (claude does, codex does not) |
| `app_config` | admin-set LLM provider/model (globally and per job type via `llm_model_<job_type>`), job worker count (`import_workers`, default 4), the per-user token budget and its window (`token_budget_default`, `token_budget_period`), and the queue pause the worker sets when the provider runs out of tokens (`queue_paused_until`, `queue_paused_reason`); also the mail server settings (`mail_*`, `public_url`, the password encrypted), served only through `/api/config/mail` |

## Development

Server (Node 24+):

```sh
cd server
npm install
npm test          # vitest + supertest + pg-mem (no database needed)
npm start         # needs DATABASE_URL or POSTGRES_* env vars
```

Client (Node 24+):

```sh
cd client
npm install
npm test          # vitest + vue test utils
npm run dev       # dev server on :5173, proxies /api to :3000
```

Tests never call real LLMs or the network — the CLI backends, `fetch`, and the
database are all injected fakes (`pg-mem` in-memory Postgres for the server).

Both suites also run with coverage (`npm run test:coverage`, writing
`coverage/lcov.info`). CI runs lint, tests and coverage for both packages on
Node 24 and 26, builds the client, and builds both Docker images; CodeQL,
dependency review, `npm audit` and an OpenSSF Scorecard run alongside, and
Dependabot keeps npm, GitHub Actions and the base images current. Coverage is
uploaded to Codecov — set the repository secret `CODECOV_TOKEN` (Codecov is
free for public repositories) to turn that on.

## Security notes

- The admin password is generated with `crypto.randomBytes` at setup, printed
  once, and stored only as a bcrypt hash. Same for generated user passwords.
- Accounts with a pending forced password change (the admin after setup or a
  reset, any user after an admin password reset) are locked out of every API
  endpoint except the change-password form until they set their own password.
- Users change their own password (current password required) via the username
  link in the nav; admins can reset any other user's password without it.
- Every account has an email address, confirmed by following a mailed link;
  users change their own (current password required) under the Email link in
  the nav, admins change anyone's from the Users page, and either change has to
  be confirmed again. Mail goes out through the SMTP account set on the admin's
  Mail server page (`/admin/mail`), or through an email provider's API when
  its key is in the server's environment (`RESEND_API_KEY`,
  `SENDGRID_API_KEY`, `POSTMARK_SERVER_TOKEN`, `MAILGUN_API_KEY` +
  `MAILGUN_DOMAIN`, `BREVO_API_KEY`, `MAILERSEND_API_KEY`; see
  `docs/accounts.md`).
- Five wrong passwords in a row lock an account; admins lock and unlock
  accounts from the Users page, and only an admin unlocks one.
- Only admins can create users (always non-admin) and change the LLM config.
- Each user sees only their own module mappings, questions, notes, uploaded
  documents, captures, and jobs (admins see all jobs), plus whatever another
  user has explicitly shared with them.
- A share grants reading only, and only of the record it names. Managing a
  share is the owner's alone: a recipient cannot re-share, edit or delete what
  they were given, and a record somebody else owns and has not shared answers
  404 — the same answer as one that does not exist.
- A model run only ever sees the documents that call is entitled to. Manuals
  and captures are content-addressed into one flat directory each, so granting
  read access where a file lives would grant it to every file beside it —
  another user's private upload included. `stageDocuments` in
  `services/llm.js` copies the permitted files into a directory made for that
  one call, points the CLI at it (`--add-dir` and the working directory for
  `claude`, `--cd` for `codex`), and removes it afterwards. Note that codex's
  read-only sandbox is read-only about *writing*: containing what it can read
  would take a container per job.
- LLM answers are rendered as markdown sanitized with DOMPurify.
- Every page is served under a content security policy (`nginx/csp.conf`):
  scripts and styles come from the app's own files, nothing may frame it, and
  there is no `unsafe-inline` anywhere — so a mistake in the sanitizing above
  still has nothing to run with. Every `/api` response carries a policy of its
  own (`server/src/csp.js`) that permits nothing at all, because a manual or a
  panel picture is a file somebody else supplied and a browser must not treat
  it as a page.
- What a browser refuses is reported to `POST /api/csp-reports`, which takes no
  session — the policy bites hardest on the login page, where nobody has one.
  Reading those reports is an admin's alone (`/admin/csp-reports`), and posting
  one is bounded from every direction: its own rate-limit bucket, a 64 kB body,
  one row per distinct violation with a count rather than a row per report, and
  a ceiling on how many distinct violations are ever stored.
- A linked application never sees a password: it gets a token only after the user
  approves its short code in an already-authenticated browser session. Device
  tokens are stored as sha256 hashes, carry a single scope (`oscilloscope` or
  `roboto-builds`), are
  refreshed with rotation (both halves change on every refresh), and are never
  accepted by the session-authenticated routes. Revoking one in the web UI also
  drops the socket it has open.
- RobotoService is handed only the batches confirmed for that very computer, with
  the manuals chosen for them: shared ones and the user's own uploads, never a
  document or a rack another user shared. Ownership is checked again at every
  handover (`docs/roboto-builds.md`).
