# eurorack-web

Multi-user web app for managing Eurorack systems: import racks, auto-find and
analyze module manuals with an LLM, build patches with traced signal flow, ask
questions, link a hardware oscilloscope. Vue 3 + Pinia client, Express (ESM)
API, PostgreSQL, dockerized (compose: db / server / nginx).

## Layout

- `server/src/routes/` — one file per API area. The big areas are split into
  sub-routers composed by an `index.js`:
  - `routes/modules/` — core, detail, components, signals (normalizations /
    routes / switches / pairs), expanders, panel, manuals + shared `helpers.js`
  - `routes/patches/` — core, io (import/export), instances, groups, links,
    cables, settings + shared `helpers.js` (incl. the cable-legality rules).
    Making a patch out of a rack or a system — the snapshot every patch
    starts as — is `services/patchCreate.js`, because `POST /api/patches`
    and `POST /api/patches/generate` both begin there
  - `routes/questions/` — core (the list, one question, asking, deleting) and
    review (what may be attached to a scoped question, and confirming it) +
    shared `helpers.js`
  - `routes/racks/` — core, layout, videos (channel scan + import), modules
    (moving between racks, quantities), outputs, build (a rack confirmed for
    RobotoService, below) + shared `helpers.js`
- `routes/audio.js` + `routes/links.js` — the two attachments that are not
  facts about the hardware: a recording of what a module or a patch SOUNDS
  like, and the addresses kept beside a module, patch, rack or system. One
  router each over ALL their owners, because the row and its four operations
  are the same whichever record it hangs off — the owner is named in the
  query to list and in the body to create, and checked against what the user
  actually has.
- `routes/compositions/` — core (the record), storyboard (scenes, elements,
  cells, ordering), mappings (a composition paired with a patch, and the
  bindings under the pair) + shared `helpers.js`. `services/compositions.js`
  holds the vocabulary, the serializers, the loaders and the one function that
  checks a binding against a patch and names it. `docs/compositions.md` is
  the design.
- `routes/performances.js` — a PERFORMANCE is a video of someone playing
  their system, shown to EVERY account the moment it is shared (the one place
  the private-until-shared rule runs the other way), with the modules used
  and, if the author chooses, one of their patches readable through it, and
  comments underneath. Marked `public`, it is also read without a session —
  the record and its patch take `optionalAuth` — while commenting always
  takes an account. `services/performances.js` holds the permissions and
  shapes; `docs/performances.md` is the design. The embedded player is the
  one frame the client shell's CSP allows (`frame-src` in `nginx/csp.conf`,
  built by `client/src/youtubeEmbed.js`).
- `routes/systems.js` — systems: collections of racks patched together as
  one instrument. A rack joins/leaves via `PUT /api/racks/:id/system`; the
  system's own routes arrange the racks on a floor plan. AN ADMIN HANDS A
  SYSTEM TO ANOTHER USER WHOLE: `POST /api/systems/:id/transfer` (admin only,
  any owner's system, body `{ user_id }`) → `services/systemTransfer.js`,
  which moves the rows rather than copying them — the system, its racks (and
  by FK their modules, rows and exits), every patch of the owner's made from
  the system or one of its racks, and the owner's PRIVATE rows about any of
  that: notes, questions (follow-ups with their root), bench captures and
  clips, recordings, uploaded documents, videos, links, firmware history,
  kept presets, shares, the jobs of
  moved questions and the model's live work on moved patches. A module is a
  shared record, so what is transferred about one is those private rows,
  and they go when the module stands in the system and in NO rack the old
  owner keeps (it is out of their sight the moment the racks change hands).
  A note or question goes when EVERYTHING it is about goes, except that one
  asked OF the system or of one of its racks goes on that alone; one that
  straddles the line stays whole, and a moved question's attachment links to
  records that stayed are cut (the answer pipeline reads attachments by id,
  no owner check). Names are per account, so a mover that collides takes
  `<name> 2` (`freeName`), and a patch's snapshotted `system_name` /
  `rack_name` follow. The Users admin page drives it (`GET
  /api/users/:id/systems` lists what an owner has to hand over).
- `server/src/services/` — domain logic, one concern per file. Serializer
  shapes for module hardware facts live in `services/moduleJson.js`; patch
  ones in `services/patchDetail.js`; rack ones in `services/rackJson.js`;
  panel ones in `services/panelJson.js`. Four concerns are big enough to be a
  small family of files rather than one, each with the named entry point the
  rest of the app imports:
  - the PANEL — `panelShapes.js` (how a component is drawn, and the HP
    guesses), `panelPrompts.js` (what the model is asked), `panelPlacements.js`
    (markers as fractions of the image, and matching them to components),
    `panelSvg.js` (drawing the logical panel), `panelStore.js` (writing the
    rows, and deleting orphaned bytes), `panelTrim.js` (cutting a stored file
    down to the plate) and `panelImage.js` (finding a picture at all, which is
    what the panel job runs). The PIXELS are the same family from the other
    side: `panelBitmap.js` (sharp, loaded on first use), `panelPlate.js`
    (where the plate is in the frame) and `panelSnap.js` (moving a marker onto
    the hardware it names), all re-exported from `panelPixels.js`.
  - the MANUAL ANALYSIS — `manualVocabulary.js` (the types, port kinds and
    break modes every answer is validated against), `manualPrompt.js`,
    `manualNormalize.js` (the pure functions that turn an answer into rows)
    and `manualAnalyzer.js` (the one part that needs a backend and a database).
  - the LLM — `llmModels.js` (providers and models), `llmQuota.js`
    (recognising an exhausted subscription), `llmDocuments.js` (the per-call
    document jail), `llmUsage.js` (what a run cost) and `llmProcess.js` (the
    child process and its allowlisted environment), all re-exported from
    `llm.js`, which holds the two backends themselves.
  - a PATCH AS A FILE — `patchDocumentLimits.js`, `patchExport.js`,
    `patchDocumentParse.js` (bytes to a document, treating every field as
    hostile) and `patchImport.js` (resolving its names against a user's own
    modules), all re-exported from `patchIO.js`.
- `server/src/jobs/` — `worker.js` is the queue ENGINE (claiming, leases,
  retries), with `jobEvents.js` (who hears about a job, and in what shape) and
  `jobPauses.js` (the three reasons work stops: the whole queue, one account,
  one user's budget) beside it; `handlers/` holds the per-job-type logic, one
  file per stage of the pipeline (manuals, panels, videos, questions, exports,
  patches)
  composed by `handlers.js`; `enqueue.js` the queueing helpers. `worker.js`
  re-exports the handlers and the queueing helpers, so callers have one import
  point.
- `client/src/views/` — one view per route. A MODULE and a PATCH are each a
  PAGE PER THING there is to know about them, not one scrolling page: the
  sections live in `client/src/components/moduledetail/` and
  `client/src/components/patchdetail/` (each with a `use*Facts.js` composable
  for the shared derived state, taking `:module`/`:patch` + id props and
  emitting `reload`), and every section is a route of its own.
  `/modules/:id` is the front plate and the summary; `/components`,
  `/values`, `/parameters`, `/normalizations`, `/switches`, `/routes`,
  `/pairs`, `/expanders`, `/bridges`, `/documents`, `/videos`, `/audio`,
  `/links`, `/presets`, `/firmware`, `/scope`, `/notes` and `/questions` are the rest. EVERY COMPONENT TYPE ALSO HAS A PAGE OF ITS OWN — the list of
  all of a module's components is a page you scroll rather than read, while
  "the knobs" is a page you can take in: `/jacks/input`, `/jacks/output`,
  `/jacks/bidirectional` for the things a cable goes in, `/parts/<type>`
  (knob, slider, button, toggle, switch, display, other) for the rest, all of
  them ONE view (`ModuleComponentTypeView.vue`) over a component type. The
  bidirectional page carries one section the others have no use for
  (`moduledetail/MultGroupsSection.vue`): a mult SECTION is its `group_label`,
  so which jacks are copies of each other is a fact about the whole set and is
  edited over the whole set — every label a draft until one Save, with the
  sections they would make shown as they are typed. A switch section's jacks
  are listed there as what they are and left out of the mult sections, and the
  module's switch sections are shown beside the mult ones (read-only, pointing
  at `/switches`) because a switch module's jacks send you to that page and
  'not a mult' is only half an answer. The same difference is what the cable
  pickers say: `jackLabel()` takes the role from `switchRoleOf` and names a
  section's jacks '(switch common)' / '(switch step)' rather than '(mult)'. `/patches/:id` is the picture of the case and the drag that patches a
  cable on it; `/cables`, `/settings`, `/flow`, `/gear`, `/links`, `/audio`,
  `/scope`, `/notes`, `/modules` and `/questions` are the rest
  (`/patches/:id/config`, the one page that used to hold all of those,
  redirects to `/settings`). `/patches/:id/gear` is the patch's own MODULE
  links (the ribbon and bridge cables joining two panels), its buses and the
  gear it invented — it was `/links` until that word came to mean, here as on
  every other record, the addresses kept beside it. Every page reads
  the SAME `GET /api/modules/:id` / `GET /api/patches/:id` and reloads it
  after every write — `useModuleRecord.js` / `usePatchRecord.js` — with ONE
  exception: plugging and unplugging a cable ON THE PICTURE puts the row the
  server just made straight into the payload (`setCables`) instead of reading
  the patch back, because a whole-studio patch is a second of server work and
  two megabytes on the wire and a cable is one row of it. It is safe only
  there — the picture is made of the modules, the cables and the switch
  sections, none of which the server re-derives from a cable, while the cable
  LIST also shows the normalled connections a new cable cancels, so that page
  still re-reads. Every page draws
  `ModuleDetailHeader` / `PatchDetailHeader`, which is what tells the nav
  drawer (`stores/detail.js`) which record's pages to offer at the top of it.
  Arranging a marker needs the plate and the row together, so the mode itself
  is `moduledetail/useArranging.js` and every page that draws a plate has it:
  the module page and the per-type pages draw
  `moduledetail/PanelJacksSection.vue` (the plate, with a scrolling ribbon of
  components beside it, each row a toggle and each marker the same toggle from
  the other side). A per-type page lists ITS type; the module page lists
  EVERY component, because a knob's marker is as wrong as a jack's and the
  front panel page is where a marker is put right. The components page draws
  the plate WHILE ARRANGING because a knob's row is a long way down a long
  table. The components page still
  takes `?arrange=<component id>`.
- PATCHING BY VOICE is an account setting, not a page of a patch: one
  microphone, one footswitch, whatever patch is open. The settings live in
  `voiceSettings.js` (a single reactive, per account, in localStorage and
  never on the server — a deviceId means nothing on another machine) and are
  edited at `/account/voice`; `components/VoicePatchPanel.vue` is the LISTENER
  and is mounted ONCE in App.vue, drawing a bar only while it is switched on
  AND a patch diagram is registered. The patch it acts on is whichever
  diagram registered itself (`voicePatchTarget.js`, claim-counted like
  `stores/detail.js`, with the jack and cable lists handed over as FUNCTIONS
  so a patch nobody talks to never builds them). Switched on with no diagram
  on screen — or the talk key pressed there — it says so in a toast rather
  than looking broken. `/patches/:id/voice` redirects to `/account/voice`.
- The two biggest pictures each keep their template and hand the reasoning to
  composables beside them: `components/patchdiagram/` holds `useDiagramView.js`
  (how big the picture is drawn and which part of it is on screen — the zoom
  and the culled viewport are one composable because each invalidates the
  other), `useMultDirections.js` (what each bidirectional jack IS in this
  patch) and `useCableDrag.js` (the two MOUSE gestures — dragging a cable
  between two jacks, and dragging the picture the way a map is moved; the tap
  gestures a finger patches and unplugs with stay in the view, beside the bars
  that do the asking);
  `components/racks/` holds `usePanelChips.js`, `useRackDrag.js` and
  `useRowMenu.js` for the rack organizer.
- `client/tests/views/` — one test file per view; the payloads they are
  tested against are shared in `client/tests/moduleFixtures.js` and
  `client/tests/patchFixtures.js`.
- Schema: the migrations in `server/migrations/` are the source of truth
  (never `sequelize.sync()`); models in `server/src/db/models.js`, which is
  only the composer — the tables live one domain per file under `db/models/`
  (accounts, modules, racks, patches, notes, scope, attachments, jobs,
  security, compositions, performances, roboto) and the association
  graph, which has to be read whole, is `db/models/associations.js`. Each
  migration is a module exporting `up`/`down` against the helpers in
  `src/db/migrationContext.js`; `src/db/migrate.js` applies, reverts and
  reports on them. `server/migrations/README.md` is the format, and the rules
  (every migration has a working `down`; never edit one that has been
  applied — its `up` source is checksummed in `schema_migrations`).

## Conventions (enforced patterns — keep them)

- Route handlers are wrapped in `asyncHandler(...)` (routes/asyncHandler.js);
  no per-handler try/catch. A handler that must inspect the error keeps its
  own try/catch (see routes/config.js PUT).
- Ownership is middleware, not inline checks: `requireOwnedModule(db)` /
  `requireOwnedPatch(db)` load the record onto `req.module` / `req.patch` and
  404 otherwise. Every `/:id` route that operates on an owned record takes the
  middleware; GET /api/patches/:id is the deliberate exception (shared patches
  are readable via `readableResource`).
- Response shapes go through the serializer modules, never inline object
  literals, so the same entity serializes identically on every endpoint.
- Panel pictures: a panel's markers are stored as fractions of the WHOLE
  image and every renderer maps them through `panel.crop`, so a crop can move
  without rewriting placements. Every view draws a panel into a box `module.hp`
  wide, so a SUPPLIED panel with no stated HP is trimmed on its own terms and
  MEASURED (`boxHp()` in services/panelPixels.js) — the picture sets the
  module's width rather than being stretched to the old one. A stated HP still
  wins and is also the shape the front plate is looked for at. Every panel is
  CUT DOWN TO THE FRONT PLATE as it arrives — an upload or a URL
  (`POST /api/modules/:id/panel`) and the picture the panel job downloads
  alike — by `trimIncomingPanel()` (services/panelImage.js), which cuts bytes
  that are not stored yet and re-bases any markers already worked out on them.
  Cutting resets the crop to full and sets `module_panels.trimmed`, so a
  picture is only ever cut once: cutting twice eats into the hardware.
  `POST /api/modules/:id/panel/trim` does the same to a panel ALREADY stored
  (`trimPanelImage()`, which also re-bases the stored markers), for panels
  from before the cut-on-arrival rule or ones an install without sharp let
  through; the system view's "Trim All Panels" button drives it for a whole
  studio at once through the `trim_panels` job (no LLM involved). A picture
  that cannot be cut (no sharp, an animated format) is still stored whole with
  its crop recorded, so anything drawing a panel as a plain `<img>` must
  offset it with `panelCropStyle()` (client/src/panelLayout.js), or a
  photograph's backdrop is drawn as panel.
- A panel marker with NO component behind it is drawn on the plate, is in
  none of the lists, and — because the untyped fallback colour is the same
  violet an output jack is drawn in — reads as an output jack that has gone
  missing. They came from placement names the analysis echoed whole out of the
  prompt's `- PITCH A (knob)` list: `matchComponent()` in
  services/panelImage.js now reads the type off the name, which is also the
  only way to tell a knob from the jack of the same name apart. The ones
  already stored are put right by `POST /api/modules/:id/panel/relink`
  (`relinkPanelPlacements()`, offered on the module page only while there are
  any): a marker naming a component with no marker becomes that component's
  marker, one naming a component that already has its own is the duplicate it
  looks like and goes.
- Panel pictures are also served at a handful of fixed widths: `?w=<px>` on
  `GET /api/panels/:hash.:ext` renders a WEBP copy once, keeps it in
  `panels/thumbs/`, and serves it under the same immutable policy
  (`services/panelThumbs.js`). Every renderer asks for the size it is about to
  draw — `panelImageUrl()`/`panelThumbUrl()` in `client/src/panelLayout.js`,
  never a bare `panel.url` — because a stored panel is the multi-megabyte file
  the manufacturer published and a patch draws forty of them at once. In the
  compose deployment the BYTES ARE SENT BY NGINX: the route checks the
  session and the hash and picks the variant, then answers with an
  `X-Accel-Redirect` under `/_panels/` (`PANELS_ACCEL_PREFIX`), an `internal`
  location over the panels volume mounted read-only into the nginx
  container. Without the prefix (the Vite dev proxy) the route streams them.
- A MENU PARAMETER is a setting a module keeps behind an encoder and a screen
  rather than under a control of its own. The component inventory plus
  `component_values` covers a filter whose LP/BP/HP switch you can see; it
  does not cover Pamela's Pro Workout, whose eight outputs' clock divisions,
  waveforms and levels are all chosen by turning ONE encoder through a menu —
  a dozen settings belonging to a single jack, and jacks are not settable at
  all. So `module_parameters` (+ `module_parameter_options`, migration 036)
  is its own hardware fact: each row hangs off the component it configures
  (usually an output jack) or off nothing at all when it belongs to the whole
  module, and carries the list of settings to pick from. A patch records one
  through the SAME `patch_settings` table — `parameter_id`/`parameter_name`
  beside the component, so a knob still carries exactly one value while a jack
  carries as many as its menu has entries — which is what puts menu settings
  into the patch document every question is asked with, and through
  export/import by name. `services/moduleParameters.js` holds the loader and
  the `find_parameters` job's model pass, which is a PURE FILL like
  `componentDescriber.js`: it adds parameters that are not recorded and fills
  an EMPTY option list, and rewrites nothing. Every menu is therefore also
  managed BY HAND on `/modules/:id/parameters` — a parameter and each of the
  settings it offers are added, corrected in place and removed there, options
  included, because an option carries its POSITION in the menu and deleting
  and re-typing one puts a setting the manual prints third at the bottom of
  the list. A menu names each of its entries once: one parameter name per
  component and one value per parameter (409 either way), enforced on an EDIT
  as much as on a create — a rename onto a neighbour makes the same duplicate
  a second create would.
- A DUAL module is two panels of one product joined by a link cable rather
  than by patch cables (Omnitone 7Path's ethernet pair). Neither side is a
  host — that is what makes it not an expander — and BOTH SIDES MAY BE THE
  SAME MODULE RECORD, which is how a dual racked once with quantity 2 pairs
  its own two instances. `module_bridges` (+ the optional
  `module_bridge_jacks` label map, migration 033) declares it on the hardware;
  `services/moduleBridges.js` materializes it into every patch as the
  `patch_module_links` kind 'bridge' the tracers already understand, at patch
  creation and whenever an instance is added. Jack N pairs with jack N BY NAME
  unless the map says otherwise. The wire runs ONE way: the end a cable is
  patched into is the input and the matching jack on the opposite panel is the
  output, which `cableProblem()` enforces (bridged jacks are otherwise exempt
  from the mult rules — they are paired, not copies).
- The picture is MOVED the way a map is: pressing anywhere on the diagram
  that is not a jack and dragging scrolls the box under the pointer (`startPan`
  in PatchDiagram.vue), because a studio is far wider than any screen and the
  scroll bar is a long way from the panel being patched. A cable drag has
  already claimed the gesture by the time the wrap sees it, so patching wins —
  and a dragged cable held near an edge of the box scrolls the picture that
  way (`edgeScroll` in useCableDrag.js, a rAF loop, faster the nearer the
  edge), because the jack it is headed for is usually off screen and the hand
  is on the drag.
  A cable is also what you alt-click to unplug, so its stroke is widened by
  the zoom below 1:1 (`--cable-width`) rather than thinning to a hairline
  nothing can hit.
- A FINGER HAS NO ALT KEY, NO RIGHT BUTTON AND NO DRAG. The picture scrolls
  under a touch — that is the gesture `startPan` and `startCable` both hand
  straight back to the browser — so every gesture the diagram is patched with
  has a TAP that does the same thing, and a phone is where that is the only
  one there is. A cable is patched in two taps: tap the output marker, press
  'Patch from here' in the jack bar, then tap the input (`patchFrom` in
  PatchDiagram.vue) — with as much scrolling in between as it takes, because
  a studio's two jacks are rarely on screen together, which is the same
  reason the drag was never enough. While one is held, every marker and every
  cable the picture is not asking about is DIMMED, so what is left lit is
  where the cable may land. A cable is unplugged by tapping it: that picks it
  out and names both its ends in a bar under the picture, and alt- or
  right-click still does it in one. A drawn cable is seven pixels wide and a
  fingertip is nearer forty, so each one also has an invisible stroke three
  times its width to be tapped at (`.cable-hit`) — and that handle sits UNDER
  the markers while the cable itself goes deaf (`pointer-events: none` on
  `.cable.unpluggable`), because a cable's two ends lie exactly on the two
  jacks it joins and a mult's second cable has to be startable from the
  output the first one is already in: the middle of a cable is the cable, its
  ends are the jacks. A JACK IS DRAWN OVER THE CABLES PLUGGED INTO IT and
  wins every press they share, which takes both halves: the cables, their
  plugs and the draft cable are drawn BEFORE the markers, and the handle is
  TRIMMED CLEAR of the jack at each end (`cableHitPath()` in panelLayout.js,
  cut back by `cableGap` — the marker, its ring and the handle's own round
  cap), because a fat stroke that ran all the way to a jack answered 'cable'
  for the ring of picture around a marker that looked like 'jack'. A cable
  with less length than the gap asks for keeps its middle fifth, so there is
  always something to aim at.
- ONLY WHAT IS ON SCREEN IS BUILT. A studio is two hundred panels and six
  thousand markers, and the picture is far wider than any screen: the diagram
  renders the panels whose box intersects the scroll viewport (plus a margin),
  their markers, and the cables whose curve passes through it — `measureViewport`
  in PatchDiagram.vue, `cableBounds()` in panelLayout.js. Everything keeps its
  place in the coordinate space, so scrollbars, hit tests and the drag gesture
  are untouched; a viewport that measures nothing (a test renderer with no
  layout) means 'draw everything'. The same rule holds off-screen work
  elsewhere on the page: a collapsed `<details>` is only HIDDEN by the browser,
  so every section that starts closed builds its body the first time it is
  opened (`client/src/lazyPanel.js`; a test that reaches inside one calls
  `openPanels()` from tests/setup.js first). The rack organizer's rows are the
  same rule by hand (`openedRows` in RacksView.vue — a collapsed row's panel
  pictures were downloaded for nothing; tests call `openRackRows()`). The patch payload is held in a
  `shallowRef`, never a deep one — nothing on either page writes into it, and
  deep reactivity doubles every render and triples the memory.
- The patch diagram draws the case, not a poster of it: every panel is as
  wide as the module's HP says it is (`panelWidth()` in panelLayout.js — the
  same measure the rack organizer and a row's capacity use, so a row is drawn
  exactly as wide as its rails; only a module with NO stated HP is measured
  off the shape of its picture, and only that one is held to a fixed maximum
  width), panels sit flush
  against each other and rows sit straight on top of each other (`PANEL_GAP`
  / `ROW_GAP` are 0), a PHYSICAL rack row is never folded in two (it scrolls —
  `wrap` is off whenever rack rows drive the layout), and module names are off
  by default because there is nowhere to put them. The picture zooms instead
  (the SVG's CSS width; the coordinate space never changes, so every hit test
  follows), and can take the whole display ('Full screen', which refits). A
  marker keeps its size ON SCREEN at every zoom (the radius is divided by the
  zoom), and WHICH KINDS of thing are drawn is the key's business rather than
  the zoom's: the picture opens on the three jack types (`shownTypes` in
  PatchDiagram.vue) because a knob is a bead in a curtain of them and the
  jacks are what a cable goes in, and every other type on it is one press of
  the key away. Panel
  pictures are re-fetched at a new size only once a zoom gesture SETTLES.
  Every module in the rack is drawn by default: the picture is of the case.
  The picture OPENS no smaller than `FIT_MIN_ZOOM` (a whole studio fitted to
  the page is 15%, where nothing can be read or patched) — it scrolls instead;
  'Fit' still fits. Below `MARKER_ZOOM` no markers are drawn at all.
  A jack the picture does not place is OUT OF FRAME and is not drawn
  — nothing hangs below a panel, which is what kept the rows apart; cables
  that end at one are counted in the "not drawn" line instead.
- A patch payload is served WITHOUT PROSE (`describe: false` in
  routes/patches/core.js): what each control does is a megabyte of description
  on a whole-studio patch and none of the patch pages shows it. The LLM-facing
  readers (services/ask.js) and the scope keep the default.
- Every kind of thing on a panel — the ten COMPONENT_TYPES — has ONE colour,
  and every picture of a panel uses it: the module page's front plate, the
  rack organizer's rows and the patch diagram. `client/src/componentTypes.js`
  holds the list (mirroring `services/manualAnalyzer.js`, which is what the
  server validates against), the labels and the colours; `ComponentLegend.vue`
  draws the key under each picture, listing only the types on it — and under a
  PANEL or a PATCH DIAGRAM each entry is also the filter, because a panel of a
  hundred markers is a curtain of them and a studio is six thousand. What an
  EMPTY selection means is the one thing that differs, and it is the legend's
  `emptyShowsAll`: under a panel nothing pressed shows the WHOLE panel, so an
  entry shows that type ALONE (`shownTypes` in ModulePanel.vue); under the
  diagram the pressed entries ARE the picture, so an entry adds its own type
  or takes it away and none pressed is the bare case. Either way several may
  be on at once and pressing one again takes only that one off. The key always
  lists every type on the picture, filtered off or not, or there would be no
  way to ask for one back. The colour goes on the marker itself (a `fill`/`stroke` attribute, because it is data),
  so no stylesheet may set either or it would win over the type. Each panel
  placement carries the `type` of the component behind it (`panelJson()` in
  services/panelImage.js), so a renderer colours a marker without loading the
  module. A placement with no component behind it has no type and falls back
  to the module page's marker scheme, which is now what supplies CONTRAST (the
  halo) rather than the marker colour.
- Every component type is the same kind of thing to the module page: each has
  its own section — present even when the analysis found none of them, since
  the section is also where one is added by hand — and every component can be
  arranged on the panel, renamed, retyped and removed. There is no read-only
  type. Arranging a component whose marker is OUT OF FRAME (its stored
  position falls outside the panel's crop) first moves it to the middle of the
  plate: arranging is how a marker is put right, so it has to start somewhere
  it can be taken hold of.
- A ROUTING SWITCH is not a mult, and every picture of one has to know the
  difference: a mult COPIES its input to all its siblings, a switch SELECTS
  one of its steps. So the patch payload names its switch sections
  (`switches` — the common jack and its steps, resolved onto instances, from
  `topology.switches`), and the diagram points a section by the SECTION,
  reading BOTH ENDS OF EVERY CABLE: signal ARRIVING at the common (or LEAVING
  a step) runs common → steps, signal LEAVING the common (or arriving at a
  step) runs steps → common, a section driven at both ends or at neither
  stays bidirectional (`multDirections` in PatchDiagram.vue, which excludes
  switch jacks from the mult rule exactly as `services/patchFlow.js` does).
  Reading only the arriving end is the bug that left a common patched ONWARD
  — the many-to-one half of what a switch is for — with its steps still drawn
  as undecided. A plain mult jack a cable LEAVES is an output for the same
  reason; its siblings stay bidirectional, because a mult takes its input at
  exactly one of them and nothing yet says which. The cable pickers say the
  same thing in their hints (`switchRoleOf` in usePatchFacts.js).
- WHICH JACKS ARE COPIES OF EACH OTHER IS NOT ALWAYS A FACT ABOUT THE MODULE.
  A Doepfer A-182-1 puts each of its eight jacks on one of two internal buses
  with a three-position toggle beside it, so no `group_label` could hold the
  answer — it changes with the toggle. `component_mult_groups` (migration 038)
  records one row per (jack, position): the control, the position, and the
  group that position puts the jack on (a NULL label is a real answer — off
  the buses). Same shape as the conditional routes and normalizations of
  migration 008, and read the same way: `buildPatchTopology` resolves every
  instance's sections against the patch's recorded settings and hands out
  `mults` — the sections, onto instances, switch-section and bridged jacks
  already excluded — and everything downstream reads THOSE rather than
  grouping by label itself: `patchFlow.js` for the copy edges, the patch
  payload for the picture, `PatchDiagram.vue` for which way a mult's jacks
  point. A jack whose toggle the patch has not recorded stands in EVERY bus it
  might be on, so a copy from it is exclusive (`condition.state === 'unset'`,
  drawn as a possibility) and `cableProblem()` refuses nothing on the strength
  of it — the mult rules bite on membership the patch is certain of. A jack
  with no rows keeps its `group_label`, which is what every ordinary mult
  still is. The rows are edited on `/jacks/bidirectional`.
- A patch is made of the connections a person can reach, so a connector that
  is not a patch point never appears in one. `isPatchPoint()` (defined in
  `panelLayout.js`, re-exported by `usePatchFacts.js` so the diagram and the
  cable pickers share one rule) filters those out by `port_kind`: an EXPANSION
  HEADER (`'ribbon'` — the connector an expander's ribbon cable plugs into,
  behind the panel), a USB socket (`'usb'` — mini, micro or C; it faces a
  computer or a charger, never another jack in the case) and a memory card
  slot (`'memory_card'` — you put a card in it, you do not patch it). They are
  still components of the module and still shown on the module page.
- HOW MUCH HP A CASE HAS is the rows' rails against the modules standing in
  them, not the module list: `services/rackHp.js` (`hpSummary`, `combineHp`,
  `rackHpTotals`) answers `hp` on every rack (`capacity_hp`, `placed_hp`,
  `free_hp` — negative when over-full — `inventory_hp`, `unplaced_hp`,
  `unknown_hp` copies with no HP stated) and on every system as its racks
  added up. A rack nobody organized has no rows and so no capacity; only its
  inventory says how big it is. `components/racks/HpGauge.vue` draws it on the
  Racks and Systems tables, the organizer (built live from the rows being
  edited) and the floor plan.
- Arrangements are saved by REPLACEMENT — `PUT /api/racks/:id/layout` and
  `snapshotRackLayout()` both delete every row of the rack/patch and write the
  ones they were sent. Two of those running at once is a corruption, not a
  lost update: each deletes the rows it can see and then inserts its own
  (neither delete sees the other's insert under READ COMMITTED) and the record
  ends up holding BOTH sets. Every such write takes its rack/patch row
  (`lock: transaction.LOCK.UPDATE`) first, `rack_rows` has a unique
  `(rack_id, position)` (migration 032), and the organizer keeps only one save
  in the air — a save asked for while one is running is made when it lands.
- A GENERATED PATCH IS A PATCH THE MODEL PLUGGED, NOT A PATCH THE MODEL
  INVENTED. `POST /api/patches/generate` takes what `POST /api/patches`
  takes plus `max_cables` (1..200, 12 by default) and an optional `prompt`
  (the brief, 2000 chars at most), makes the patch EMPTY at once — so a taken
  name is a 409 now, and the row is on the list marked `generating` while
  the work runs — and queues a `generate_patch` job (`handlers/patches.js` →
  `services/patchGenerator.js`, one of the `LLM_JOB_TYPES`).
  `POST /api/patches/:id/generate` queues the SAME job over a patch that
  exists (one live job per patch, 409 otherwise): `max_cables` is then the
  total the patch may hold, cables already there count, and a patch already
  at it gets only the settings review below. The model gets an INVENTORY
  (`patchInventoryDocument()`: every instance with its jacks, controls and
  menu settings by id, the cables and settings already there, the normalled
  connections) and answers with cables and settings naming those ids.
  NOTHING IT SAYS IS TRUSTED: every cable is resolved onto the patch and put
  through the same `cableProblem()` a hand-plugged cable meets, in the order
  the model ranked them, and the first `max_cables` legal ones are written —
  the rest are counted as refused in the job's progress; a setting has to
  name a control of the instance (never a jack) and, where positions are
  recorded, one of them. A PATCH IS NOT MADE IN ONE ANSWER: the job is
  ROUNDS (`MAX_CABLE_ROUNDS`), each written as it lands. A round after the
  first (`REFINE_TEMPLATE`) shows the model what was kept — by cable id, so
  it may `unplug` a cable IT plugged in this job, never the user's — what was
  refused and why, and the budget left, and only follows a round that had
  refusals with budget to spend; a model that used its allowance, chose
  fewer, or answers `done` is finished. A SETTINGS REVIEW always follows
  (`SETTINGS_TEMPLATE`): the patch as it now stands, traced — the same
  `patchTextDocument()` a question reads — beside the inventory, and the
  model goes through every module the patch uses dialing in what it depends
  on, because a patch is more than its connections. The model's account of
  the patch becomes its description when the user gave none, and each
  cable's note is the model's reason for it. `generating` is not a column:
  it is whether a live `generate_patch` job of the owner's names the patch
  (`generatingPatchIds()`), read by the list and the record; the patches
  page and every patch page re-read themselves on `jobs.finished` only while
  a row says so. `patchdetail/GenerateMoreSection.vue` (on `/cables` and
  `/settings`) is where a patch is taken further. Both generate routes also
  take the MODULES TO USE — `module_ids` (module records; every instance of
  each) and, on a patch that exists, `patch_module_ids` (instances) — with
  `only_modules` saying whether those are the only ones allowed. The job
  payload carries the resolved `patch_module_ids` and the flag; under `only`
  the inventory offers nothing else but the OUTPUT instances (below), and a
  cable or setting on any other instance is refused like an illegal cable.
- COLLABORATION MODE IS THE SAME MODEL AT THE OTHER PACE: one cable each.
  Switched on for a patch (`PUT /api/patches/:id/collaboration`, body
  `{ enabled, prompt? }` — the brief, 2000 chars at most, kept across a
  switch-off), and recorded ON THE PATCH ROW (`patches.collaborating` /
  `collaboration_prompt`, migration 050, served as `collaboration`) because a
  cable plugged on the picture, on the cable list or by voice is a move
  whichever page it came from. While it is on, `POST /api/patches/:id/cables`
  queues a `patch_turn` job (`services/patchTurn.js`, one of the
  `LLM_JOB_TYPES`) naming the cable it answers, and says so in its answer
  (`turn`, and `generating` for whether the model is now at work) so the
  diagram page can fold that into the payload and re-read itself when the
  turn lands, as it does for the generator. A turn is the generator's
  machinery over a budget of ONE — the same inventory, the same
  `judgeCables()` over the same `cableProblem()` — asked for a few cables in
  order of preference with the first legal one plugged, plus the setting or
  two that cable needs to be heard, and nothing else touched: no settings
  review, no rewritten description. A round whose every cable was refused
  earns one more with the refusals in front of it; a turn that still finds no
  legal cable fails for good rather than retrying, since the patch is what has
  no move. The user's move is answered once: a cable plugged while a turn is
  PENDING joins the patch that turn will read, one plugged while a turn is
  RUNNING (which read the patch before it landed) queues another, and while a
  `generate_patch` job is live nothing is queued at all — the two job types
  share `generatingPatchIds()`, so one of either per patch. A handler's return
  value, when it is a string, is the message of the job's `completed` event,
  which is the toast: a turn's says what it plugged and why. The bar is
  `patchdetail/CollaborateBar.vue` on the diagram page, which also shows the
  model's last move on this patch read off the jobs store's feed (entries
  carry `patchId` for that), and the header badge reads "the model's turn"
  instead of "generating" while the mode is on.
- WHERE SOUND LEAVES THE SYSTEM is a fact about the studio, not the module
  (module records are shared; the same Outs feeds a monitor in one room and
  sits spare in another). AN OUTPUT IS A MODULE: the Outs, the mixer, the
  interface's inputs — with the jacks of it in use as an optional list under
  it, none meaning the module as a whole (migration 049). It is recorded on
  the SYSTEM (migration 048) — `system_outputs` + `system_output_jacks`, one
  row per module
  naming the rack it stands in (the same module may be racked in two cases of
  a system), edited on the systems page (`/api/systems/:id/outputs`: POST a
  module with optional `component_ids`, PUT the jacks all at once, DELETE) —
  because a studio of several cases has ONE set of exits. A rack standing
  alone keeps its own (`rack_outputs` + `rack_output_jacks`,
  `/api/racks/:id/outputs`; the per-jack `component_id` of both owner tables
  is RETIRED, always NULL and in no model, because pg-mem cannot drop a
  column that carries a foreign key); a rack in a system shows those read-only and refuses edits
  (409), since its patches build towards the system's. Joining a system
  carries the rack's exits into it, leaving takes that rack's rows out of the
  system's. The writing is `services/studioOutputs.js`, the shapes
  `rackOutputsJson` / `systemOutputsJson`, and both pages draw ONE editor,
  `components/racks/OutputsEditor.vue` (`kind`). A patch takes its OWN COPY
  at creation (`patch_outputs`, written by `snapshotPatch()` from the
  system's list for a system patch and the rack's for a rack patch, onto
  every instance of the marked module in that rack — a row per jack, or ONE
  row with `component_id` and `component_name` both NULL for the module as a
  whole),
  soft references with the jack's name beside them like a cable's ends,
  cloned, exported and imported by name, and edited on the patch's gear page
  (`patchdetail/OutputsSection.vue`, `/api/patches/:id/outputs`), where gear
  declared inside the patch can be an exit too. The payload serves them as
  `outputs`, each with `live` (the jack still exists) and `reached` — whether
  the traced flow arrives at it, or anywhere on the instance for a whole
  module (`reachedJacks()` over `flow` in `services/patchDetail.js`, whose
  `<instance>:*` keys are that). The flow page says so, the cables page's
  loose-ends list leaves an output holder out, and `patchTextDocument()`
  tells the model where the sound was meant to come out. The generator
  (`sinkJacks()`) builds towards the live ones — a whole module standing for
  every input jack it has — or, when none is marked,
  the input jacks of the gear declared inside the patch, flagged as assumed
  — names them in every prompt, and after the cable rounds checks the traced
  flow against them: a patch reaching none gets ONE more round about exactly
  that (`REFINE_TEMPLATE`'s `unreached`), budget allowing, and the job's
  progress says whether audio reaches an output either way.
- A patch NAME is one per account (unique `(user_id, name)`, migration 035;
  the rule and its helpers are `services/patchNames.js`). Only live patches
  count — a patch is really deleted, so its name comes free with it — and it
  is per account, not global: two users may each have an 'Evening drone'.
  A name the USER typed and cannot have is refused (409, the name in the
  message); one the APP made up for them — a clone's `(copy)`, the name an
  imported file carries — takes the next free `<name> 2`, `<name> 3` instead.
- AN ACCOUNT HAS AN EMAIL ADDRESS, AND IT MAY BE LOCKED (`docs/accounts.md`).
  `users.email` (migration 052) is where a password reset is sent and, later,
  where a registration is confirmed before the admin approves it. NOT NULL
  and ONE ACCOUNT PER ADDRESS under a plain unique index, which only holds
  because `normalizeEmail()` (auth.js) lowercases and trims every address
  before it is stored or looked up (pg-mem has no functional indexes, so
  there is no `lower(email)` index to lean on). The accounts from before the
  column carry `<username>@unset.invalid` — the reserved domain nothing is
  sent to — which `emailProblem()` refuses, so it is a placeholder nobody can
  keep and the account page asks for a real one. An address is a CLAIM until
  the link mailed to it is followed (`email_verified_at`,
  `services/emailVerification.js`: the token is stored HASHED with the
  address it proves and an expiry, redeemed with no session at
  `POST /api/auth/verify-email` from `/verify-email`), and ANY change of
  address — the user's own (`PUT /api/auth/email`, which takes the current
  password and shares the credentials rate limiter) or the admin's
  (`PUT /api/users/:id/email`) — unconfirms it and mails a new link. The
  change is recorded whether or not the mail went; the answer carries
  `verification: { sent, problem }` and the page says which. Every auth
  response describes the user through `sessionUserJson()`. MAIL goes out
  through `services/mailer.js` over the settings in
  `services/mailConfig.js` — a declared list of SMTP settings plus
  `public_url` (links in a mail are never built from a Host header), kept in
  `app_config` with the password encrypted at rest and never served back,
  edited at `/admin/mail`, with the transport (nodemailer) as the seam
  `createApp(db, { mailImpl })` replaces in tests. Where SMTP is blocked
  (Railway below Pro) ONE environment variable — an email provider's API key
  (`services/mailProviders.js`: Resend, SendGrid, Postmark, Mailgun, Brevo,
  MailerSend; `MAIL_PROVIDER` picks when several are set) — sends over HTTPS
  instead, with `MAIL_FROM` / `PUBLIC_URL` filling the admin page's addresses
  when they are blank (shown as placeholders, never written to the table). LOCKING
  (`services/accountLock.js`, migration 053): five wrong passwords in a row
  lock the account they were tried against, the admin locks and unlocks by
  hand (`PUT /api/users/:id/lock`), and only the admin unlocks either kind.
  A lock deletes every session and revokes every device token, and
  `getSessionUser()` refuses a locked user besides. `users.last_login_at`
  (migration 054) is set by the same `recordLogin()` a right password calls,
  and by nothing else: a session presented is the same login continuing.
  HOW MANY USERS THE APP HAS IS THE ADMIN'S TO CAP (`services/activeUsers.js`):
  an ACTIVE user logged in within the last two weeks (a never-logged-in
  account counts for its first two weeks), `max_active_users` (`app_config`,
  0 = no ceiling) closes registration at that count — the admin's Create
  user form is the app's whole registration, so `POST /api/users` is what
  answers 409 `registration_closed`, and `GET /api/users/registration` is
  what the Users page reads — and NOBODY IS SHUT OUT: a user back from a
  quiet spell logs in as always and, if that is one active user too many,
  the login route raises the ceiling to the new count
  (`admitReturningUser`).
- A TABLE ROW IS A CARD ON A PHONE. A table is columns beside each other and
  a phone has room for about two of them, so under 768px every `.table-wrap`
  table stops being columns: each row becomes a small bordered block, one line
  per column, with the column's own name in front of the value. The name comes
  from the cell's `data-label`, which every `<td>` under a heading that has
  text must carry — `tests/tableLabels.test.js` fails the build otherwise,
  because a missing one is invisible on a desk and obvious on a train. Cells
  that speak for themselves take no label: one under an empty heading (the
  tick that picks a row, the bar of buttons that acts on it) and one that
  spans the row. The columns pinned to an edge for a sideways scroll
  (`.module-actions-cell` and friends) are unpinned there — nothing scrolls
  sideways any more, and pinning the buttons over the module NAME was what
  made that list unreadable on a phone in the first place. Above that width a
  table still scrolls, and says so: `.table-wrap` carries a shadow at whichever
  edge still has columns behind it.
- A SYNTH IS A THING YOU LISTEN TO, and until migration 043 nothing here held
  the sound. A RECORDING hangs off exactly one module or one patch
  (`audio_recordings`), arrives three ways — an uploaded file, a take recorded
  in the browser (`MediaRecorder`, webm/opus), or one asked of the linked
  oscilloscope's audio interface (`record_audio`, docs/oscilloscope-protocol.md)
  — and is stored content-addressed at `CAPTURES_DIR/audio/<sha256>.<format>`
  with the FORMAT DECIDED BY THE BYTES (`sniffAudioFormat`), never by what the
  file was called. NO BACKEND CAN LISTEN TO A WAV, which is the whole design of
  `services/audio.js`: every recording is measured once with ffmpeg (duration,
  sample rate, channel count, peak and RMS dBFS) and drawn once as a PNG of its
  waveform above its spectrogram, and THOSE are what an attached recording
  sends to the model — the same bargain an oscilloscope capture strikes, where
  the image is looked at and every reading is also written out in words. Every
  measurement is best-effort: an install without ffmpeg still stores, plays and
  attaches recordings, with each number null and no picture, and the answer
  document says so rather than implying the model heard anything.
- A COMPOSITION IS THE PIECE, NOT THE PATCH THAT PLAYS IT (migration 046,
  `docs/compositions.md`). It is storyboarded as a GRID: scenes across in
  playing order, elements (the parts — a voice, a rhythm, a modulation, an
  effect, a texture, a control you ride) down the side, and in each cell what
  that part does in that scene (enter | hold | change | exit, with a note
  saying how); a cell that does not exist is a part that is not playing then.
  The storyboard NAMES NO HARDWARE, so it can be written before the patch
  exists and outlives the case being rebuilt. MAPPING it onto a patch is
  where the hardware comes in, and the pair is a record of its own
  (`composition_patches` — a piece can be played on more than one patch, and
  each way of playing it has notes); under the pair each element is bound to
  ONE of an instance, one control or jack of an instance, a bus or a cable
  (`composition_mappings`, a CHECK for the one-of), as many bindings as the
  part needs. The targets are SOFT references with `target_label` snapshotted
  beside them, like a cable's ends: a binding whose target left the patch is
  kept, served with `live: false` (resolved at read time in
  `loadRealization`), and struck through on the page rather than dropped.
  Reordering scenes or elements is a REPLACEMENT of every position under the
  composition's row lock (`PUT .../order`, the whole list, each id once). The
  vocabulary in `services/compositions.js` is mirrored by
  `client/src/compositionVocabulary.js`; the server validates. Pages:
  `/compositions`, `/compositions/:id` (the storyboard, everything edited in
  place), `/compositions/:id/patches/:patchId` (the bindings, the notes and
  the PERFORMANCE SHEET — the grid with each part headed by what plays it
  here) and `/patches/:id/compositions` (the same pairs from the patch's
  side, in its nav drawer).
- FIRMWARE IS A HISTORY, NOT A COLUMN (`module_firmware`, migration 056,
  `services/moduleFirmware.js`, `routes/modules/firmware.js`). Which version
  a module runs is a fact about the USER'S module — the module record is
  shared — so each row is private to its user, like a note. Recording an
  update ADDS a row (version, the day it went on, a note) and rewrites
  nothing; the newest by `installed_at` is the current version and the rest
  are what it ran before. `GET /api/modules/:id` serves the history as
  `firmware`, newest first; the header badges the current one, the page is
  `/modules/:id/firmware`, and `answerQuestion()` tells the model which
  version each module in scope is on.
- A LINK IS AN ADDRESS, NOT A DOCUMENT. `resource_links` hangs one off exactly
  one module, patch, rack or system (a CHECK, not a habit), private to the user
  the way a note or an uploaded document is — a module record is shared by
  everyone who racked it, the thread you found is yours. Only `http` and
  `https` are stored (`normalizeUrl`), because every other scheme a browser
  follows at a link is a script, a document pretending to be an address, or a
  path on the reader's own machine; a bare host is read as `https`. NOTHING
  FETCHES A LINK: no request leaves the server when one is saved, so a link is
  never a way to make the server knock on an address somebody chose for it.
  Every rendered link carries `target="_blank" rel="noopener noreferrer"`.
- A DOCUMENT CAN BE OPENED ONCE WITHOUT A LOGIN. "Copy link" beside a document
  on the module's documents page asks `POST /api/manuals/:hash/link` for a
  one-time address (`document_links`, migration 057,
  `services/documentLinks.js`): 256 random bits stored only as a hash, good
  for ten minutes, spent by DELETING the row, so of two racing requests one is
  served. `GET /api/manuals/once/:token` is registered before that router's
  `requireAuth` — the address is the credential — and re-checks that whoever
  made it may still read the document and is not locked. HEAD does not spend
  it, and it is served `no-store`. The server answers a PATH and the client
  puts its own origin on it, never the Host header. `client/src/clipboard.js`
  is how anything is copied: the clipboard API is absent on plain HTTP and
  Safari refuses a copy begun after a wait.
- A RACK IS BUILT ON THE USER'S OWN COMPUTER (`docs/roboto-builds.md`,
  migration 058, `services/robotoBuilds.js`). RobotoService, a program over
  there, links itself through the oscilloscope's device grant with the scope
  `roboto-builds` and only ever ASKS (`routes/robotoDevice.js`, device token
  and never a session): nothing here connects to it. A batch is a SNAPSHOT the
  user confirmed (`routes/racks/build.js`), followed, cancelled and retried
  through `routes/roboto.js`. Only a rack's OWNER builds it, with the shared
  manuals and their OWN uploads — a rack or document shared with them is
  theirs to read, not to pass on — and ownership is checked again at every
  handover. `withdrawRackBatches()` is called wherever a rack leaves its owner
  (deleted, or its system transferred). The program's routes must stay safe to
  repeat, and their paths and JSON are a protocol a released program speaks.
  WHAT IT BUILDS IS A PRESET, AND A MODULE'S PAGE KEEPS THEM (migration 059,
  `services/modulePresets.js`, `routes/modules/presets.js`,
  `/modules/:id/presets`). Building one from there is an ordinary batch of
  that module alone (`buildManifest`'s `onlyModuleIds`), so the program learns
  nothing new. ASKING for the presets it built is a `roboto_preset_requests`
  row the program finds under `presetRequests` in its work, answers one file
  at a time and closes; a program too old to read the key lets it expire.
  A kept preset (`module_presets`) is private per user like firmware, its
  file in the row (the list never reads that column), one row per
  (user, module, sha256) so a repeat is the same row, served only as a
  download, and deleted here without touching the library it came from.
  `/presets` (main menu, `routes/presets.js`) is ALL of them with the module
  each belongs to — re-filed with `PUT /api/presets/:id { module_id }` — and
  where presets are SENT to a linked computer: a `roboto_preset_deliveries`
  row each (migration 060), found under `presetDeliveries`, fetched, and
  closed with a receipt once it is in the RobotoRack library there.
  `/presets/:id` is ONE preset and its NOTES (`preset_notes`, migration 061):
  rows with no owner of their own, so they are the preset's owner's, go with
  it through a transfer, and are deleted with it — by hand in
  `destroyPreset()`, which is the only way a preset is deleted.
- A SETTING EVERY USER SEES is still written on the admin's page.
  `app_config` is the admin's (`/api/config`, `services/config.js`), and the
  one or two keys the app draws for everyone — the Discord invite in the
  footer — are named in `PUBLIC_CONFIG_KEYS` and served, those alone, by
  `GET /api/site` to any signed-in user (a password change still owed
  included, since the footer is on that page too). `stores/site.js` reads it
  when someone signs in and forgets it when they sign out; the config page
  hands what it just saved to the same store, so its own footer changes at
  once. The invite is held to the resource-link rule (http(s) only, a bare
  host read as https) and is never fetched by the server.
- Failures are said twice: inline where the work is, and as a toast over the
  page (`client/src/toast.js` + `components/ToastStack.vue`, mounted once in
  `App.vue`, styled in `style.css`). `api.js` raises the red one itself for
  every failed request — pass `{ quiet: true }` for a call whose failure is
  not news (a secondary fetch the caller shrugs off; 401 is always silent) —
  and the jobs store raises one when a job ends, green for completed and red
  for failed. A refusal decided in the client (the organizer's HP capacity
  check) calls `toast.error` alongside setting its own message. Repeats of the
  same line count up on the toast already on screen rather than stacking.
- CSRF protection is browser-origin verification, in one place
  (`server/src/csrf.js`), never per route: the session cookie authenticates
  the BROWSER, not the page that made it ask, so every unsafe-method `/api`
  request a browser labels as another site's (`Sec-Fetch-Site`, else
  `Origin` vs `Host`) is refused before any router sees it — login included,
  which is why it is not a token scheme (login CSRF has no session to bind a
  token to). A request with neither header is not a browser (curl, supertest,
  a linked device) and passes: those clients present credentials explicitly,
  so there is nothing to forge. The cookie-authenticated WebSocket handshake
  (`/api/ws`) runs the same check (`upgradeOriginProblem`); the device socket
  is exempt on purpose (bearer token, no ambient credential). A legitimate
  cross-origin caller is named in `CSRF_TRUSTED_ORIGINS` (full origins,
  comma-separated; malformed entries fail the boot). Only the Origin's host
  is compared — TLS ends at nginx, so the scheme is unknowable — and the
  Vite dev proxy must NOT set `changeOrigin`, or every dev request would
  look cross-origin.
- CONTENT SECURITY POLICY is set one place per LAYER, like the cache policy
  below it, because nginx serves the pages and Express never sees them: the
  CLIENT SHELL's policy is `nginx/csp.conf` (a `map`, at the http level, added
  per location by `nginx/csp-headers.conf` — `add_header` does not inherit into
  a location that sets one of its own, and cache.conf gives both `/assets/` and
  `index.html` theirs), and every `/api` response carries `API_POLICY` from
  `server/src/csp.js`, which permits nothing at all. The routes that stream
  stored bytes (panels, manuals) override it with `STORED_FILE_POLICY`, which
  adds inline STYLE and nothing else: a drawn panel is an SVG with a `<style>`
  block. The shell's policy names no `unsafe-inline` anywhere — the build emits
  no inline script and Vue applies `:style` through the CSSOM, which CSP does
  not govern — and names the WebSocket outright (`ws://$http_host`), because
  browsers have never agreed that `'self'` covers `ws://` on a plain-HTTP page.
  What a browser REFUSES is posted to `/api/csp-reports`, which takes no
  session (the login page is where a policy first bites, and a browser sends a
  report with no Origin and no Sec-Fetch-Site, so the CSRF check waves it
  through). READING them is the admin's alone, at `/admin/csp-reports`. One row
  per distinct violation with a count, never a row per report
  (`services/cspReports.js` fingerprints them), and a ceiling on how many
  distinct ones are stored: it is a write anyone on the internet can make.
  `server/tests/csp.test.js` reads the nginx file and holds it to its
  invariants, since no test can run nginx.
- THE IMAGES RUN OUTSIDE COMPOSE TOO. `.github/workflows/publish.yml` pushes
  both to GHCR (amd64 + arm64), and `docs/railway.md` deploys them on Railway,
  where a service has ONE root-owned volume and none is shared. So nginx's
  upstream, resolver, trusted real-IP networks and forwarded scheme come from
  env through `nginx/proxy.conf.template` (defaults in `nginx/Dockerfile` are
  the compose ones; the upstream is re-resolved at run time), and
  `server/scripts/railway-start.sh` lays `/data` out as root with the image's
  ownership, creates the admin, and drops to `node` under tini. A new data
  directory or a new proxy assumption has to be added in both places.
- Cache policy is set in one place per layer, never ad hoc in a handler:
  `app.js` stamps every `/api` response `private, no-cache` (`no-store` on
  the credential routes), and the routes that stream content-addressed bytes
  (panels, captures, manuals) override that with `private, max-age=31536000,
  immutable`. The built client's policy lives in `nginx/cache.conf`, which
  BOTH vhosts include — `nginx/nginx.conf` and `nginx/tls.conf.template`.
- WHAT THE BROWSER DOES NOT NEED YET, IT DOES NOT FETCH OR BUILD. Four rules,
  each of them a measured regression that came back:
  - Every view is its OWN CHUNK (`const X = () => import(...)` in router.js;
    LoginView is the one static import). Importing them all made one 567 kB
    file that everybody downloaded to look at their module list; split it is
    138 kB. The voice listener is lazy for the same reason — App.vue fetches
    `VoicePatchPanel.vue` only once voice patching is switched on, which is
    why `voiceSettings.js` imports nothing but `vue`.
  - A picture is asked for at the size it is DRAWN, never at a fixed one
    (`panelThumbUrl`/`panelImageUrl` take the drawn width and the screen's
    density), and every `<img>` that might be off screen carries
    `loading="lazy" decoding="async"`.
  - A list the whole session shares is read once and INVALIDATED where it
    changes, not re-read per page: `refreshRackModules()` in
    `useModuleRecord.js` is called by Modules, Import and Racks. Both module
    and patch payloads are `shallowRef`s.
  - A page that re-reads itself when background work lands watches
    `jobs.finished` (jobs that ENDED), never `jobs.feed.length`: an import is
    hundreds of progress lines and none of them changes what a page shows.
  - The JOB LIST is one page of the queue's history, not all of it. Nothing
    deletes a job row on its own — every import, analysis, panel fetch and
    video leaves one — so `GET /api/jobs` takes `limit` (100 by default, 500
    at most) and `before`, and answers `{ jobs, total, has_more, next_before }`.
    Paged BY ID rather than by offset because the queue is being added to
    while it is read: a job queued between two pages would push an offset
    window down and repeat a row, and OFFSET 10000 counts past everything
    newer where `id < before` walks straight there on `(user_id, id)`. The
    store holds the newest page and appends with `loadMore()`; a bulk stop or
    delete re-reads it rather than filtering the rows on screen, because the
    rows that went may have been keeping older ones off the page. The PATCH
    LIST pages the same way (`GET /api/patches` answers
    `{ patches, total, has_more, next_before }`): PatchesView holds the newest
    page and appends, and the Ask page's patch picker asks for the biggest
    page there is (500) rather than the whole library.
- WORK IS DONE ONCE A FRAME, NOT ONCE AN EVENT. Pointer and scroll events
  arrive far faster than the screen redraws, and in this app one of them
  redraws hundreds of panels or filters six thousand markers: the organizer's
  drag (`aimSoon` in RacksView.vue — leading edge, so a gesture starting has
  no lag) and the diagram's scroll (`onScroll` in PatchDiagram.vue) are both
  rAF-throttled. The diagram's viewport is also SNAPPED OUT to a grid
  (`VIEWPORT_STEP`) and only written when it has really moved, so a scroll of
  three pixels does not invalidate every culled list. A test that drives
  either has to let a frame pass (`frame()` in tests/views/racks.test.js).
  Anything a template calls per item per render is memoized instead
  (`panelMarkers`' WeakMap).
- THE HOUSE FACES ARE SERVED, NOT HOPED FOR. Inter, JetBrains Mono and EB
  Garamond are shipped as latin/latin-ext variable woff2 from
  `client/src/assets/fonts/`, declared in the `@font-face` block at the top of
  `style.css`. Naming a font the reader has not installed does not fall back
  to a sensible sans: it falls back to whatever fontconfig answers for the
  generic, and a machine told to prefer colour emoji there answers with Noto
  Color Emoji — which carries the DIGITS 0-9 (the keycap bases) and no
  letters. Letters then come from one face and numbers from another, drawn
  wide and grey: "248T" laid out as "2 4 8 T". Every family in
  `--font-sans` / `--font-mono` / `--font-serif` must be one we serve.
- No prettier config on purpose — running prettier rewrites to double quotes
  against the house style. Format by hand. `npm run lint` (ESLint flat config)
  must stay clean in both `server/` and `client/`.
- `jsconfig.json` has `checkJs: false`; opt files into type checking with a
  leading `// @ts-check` comment.

## Commands

- Server tests: `cd server && npx vitest run` (Vitest + Supertest + pg-mem)
- Client tests: `cd client && npx vitest run` (Vitest + Vue Test Utils + jsdom)
- Lint: `npm run lint` in `server/` and `client/`
- Dev DB migrations: `cd server && npm run migrate` (also `npm run
  migrate:status`, `npm run migrate:down`, `node scripts/migrate.js down --to
  <id>`)

## Test gotchas (learned the hard way)

- pg-mem stands in for PostgreSQL in server tests. It auto-commits every
  statement (ROLLBACK is a silent no-op — atomicity cannot be asserted), has
  no text search (tests/helpers.js shims to_tsvector & friends), and SILENTLY
  DROPS ROWS when an `OR` predicate is ANDed with anything else — that is why
  several queries fetch flat pages and filter in JS instead of using `Op.or`,
  and why visibility SQL is written as `COALESCE(d.user_id, $2) = $2`.
- Avoid `INSERT ... SELECT WHERE NOT EXISTS`, correlated `EXISTS`, functional
  indexes, jsonb params, and parenthesized belongsToMany joins (use
  through-model hasMany→belongsTo include chains) — pg-mem chokes on all.
- Client tests need jsdom, not happy-dom (DOMPurify breaks under happy-dom).
- LLM backends (`services/llm.js`) shell out to `claude -p` / `codex exec`
  CLIs; tests inject a fake `run`. Worker tests stub `renderImpl` so headless
  chrome never launches.
- The server Docker image must keep `poppler-utils` (pdftotext), `chromium`
  (product-page rendering), `ffmpeg` (video frame sampling) and `yt-dlp`
  (YouTube downloads) installed — plus `deno` (yt-dlp's JS challenge solver;
  without it YouTube offers only storyboards) and the bgutil PO-token plugin
  zip, whose version is pinned to the `potprovider` compose sidecar.

## Big-picture flow

Everything slow is a DB-backed job (`jobs` table): import → find_manual (per
module) → analyze_manual → panel_image + find_parameters; extract_manual runs
alongside; questions run scope_question → user review (where manuals, notes, previous
answers, captures, RECORDINGS and patches are attached) → answer_question (a
question asked from a module's page skips scope_question — see below); attached
YouTube videos run download_video (yt-dlp + ffmpeg frames/transcript, no
LLM) → analyze_video (techniques summary onto `module_videos`, then the
work files are deleted); a rack-scoped channel scan (`services/youtube.js`)
matches a channel's uploads to the rack's module names and imports the
picked ones through that same per-video pipeline — via the YouTube Data API
when app_config `youtube_api_key` is set, else a titles-only yt-dlp flat
listing; a module-scoped tutorial search on the module detail page does the
like with a YouTube search (search.list, else yt-dlp ytsearch). Progress
streams over a WebSocket at `/api/ws` (per-user event bus). Every job runs on
the job owner's own LLM account (`user_llm_accounts`); quota exhaustion pauses
that account (or the whole queue for unowned work), budgets make queued work
wait rather than fail. Patch tables snapshot module names with SOFT integer
refs (no FK) so patches keep rendering after modules move, re-analyze, or
disappear; live rows are joined opportunistically at read time.

ASKING ABOUT ONE RECORD is a page of that record, not a mode of the Ask page:
`/modules/:id/questions` and `/patches/:id/questions` list the questions
already asked about it (`GET /api/questions?module_id=` / `?patch_id=`, which
read the scope links and the patch attachments) and are where the next one is
asked. Both draw the SAME `components/QuestionsPanel.vue` — one list of one
kind of record, only the word and the query key differ. Asking there sends
`module_ids`/`patch_ids` with the prompt, so the record is in the question's
scope before anything else looks at it: a question asked from a module's page
is about that module even when the wording never names it ("why is this so
quiet?"). A RACK and a SYSTEM are the same one level up: the "Questions"
button on a row of `/racks` or `/systems` opens the same panel (`kind`
'rack' / 'system', `GET /api/questions?rack_id=` / `?system_id=`), and asking
there sends `rack_ids` / `system_ids` — EVERY module of the rack (of every
rack in the system) is written into the question's module scope as it is
created, the rack or system is recorded beside them (`question_racks` /
`question_systems`, migration 051), and there is no scoping pass either. The
Ask page offers the same as a picker. A question about one module of a case
is that module's, not the rack's: the rack's list is what was asked ABOUT
the rack. NOTHING HAS TO BE ATTACHED to get an answer: the review step, the
answer route and `answerQuestion()` all accept a question with only its
modules in scope, and the prompt then says no documents are attached and asks
for an answer from what the model knows of the modules named — which is what
"what is this case missing?" asked of a whole rack is.

AN ANSWERED QUESTION IS A THREAD BEGUN. The question page takes the next
question under the answer (`POST /api/questions/:id/followups`, body
`{ prompt }`): a FOLLOW-UP is a `questions` row of its own with `parent_id`
naming the ROOT of its thread (migration 052 — every follow-up points at the
first question, never at the one before it, and goes with the root when it is
deleted; the DELETE route removes them by hand as well, because pg-mem does
not cascade a table onto itself). It carries the thread's scope and
attachments — the root's link rows copied onto it, so `answerQuestion()`
reads it exactly as it reads any question — and is created `pending` with
its `answer_question` job at once: no scoping pass and no review step,
because the thread already settled what the conversation is about. What it
adds is the CONVERSATION SO FAR: `conversationDocument()` in `services/ask.js`
writes the root and every answered follow-up asked before it as one
question-and-answer document, attached as `conversation.md`, and the prompt
says the question is a follow-up to be answered in the light of it (a failed
turn said nothing and is left out). Attaching a previous answer attaches the
same document — the whole thread, since the later turns are where the
detail ended up — which is also why only ROOTS are offered and accepted as
`answer_ids`, and why `GET /api/questions` (and the per-record lists) show
roots only: a thread is read whole off its root, served as `thread` on
`GET /api/questions/:id` to its owner and to a share's reader alike, and a
follow-up's own id sends the page to the root's. One follow-up at a time per
thread (409 while one is `pending`/`answering`) since each is answered against
the thread as it then stands; the root must be `answered` first. The page is
`components/QuestionThread.vue` (the turns, drawn on the question page and on
the shared one) plus the box on `QuestionDetailView.vue`, which is the
owner's alone.

THE OSCILLOSCOPE IS A PAGE OF A PATCH AND A PAGE OF A MODULE, because most
scope work is BENCH work: one module on the rails, a cable into the
interface, "what does this output actually look like". `/patches/:id/scope`
has a topology to reason about — `services/scopeMapping.js` derives what each
pane is watching from the patch, stores it in `patch_scope_channels`, and a
capture is filed under a note on the patch. `/modules/:id/scope` has nothing
to derive: the page names each pane with one of the MODULE'S OWN jacks
(`POST /api/scope/modules/:id/captures` and `.../clips` take
`channels: [{ index, component_id?, signal_type? }]`, refusing a jack that is
not on that module), and nothing is stored between takes but the takes
themselves — `GET /api/scope/modules/:id` answers with the naming of the last
one, which is what the page starts from, because a bench session is one cable
that stays where it is. A bench capture hangs off the module
(`captures.module_id`, migration 042) with its note linked through
`note_modules` rather than `note_patches`; a bench clip is an ordinary
`scope_clips` row with no patch behind it, so it appears on the module's
Videos page beside the ones recorded while patching. `captureLinks()` counts
a bench capture's own module as one of the modules it is about, so it can be
attached to a question scoped to that module.

A CLIP IS RECORDED IN A MODE, NOT PLAYED IN ONE. The scope draws the channels
it is asked for either as a strip each or with every trace on ONE grid — its
own overlay mode, which is how a gate is read against the envelope it opens
rather than beside it — and which one it was is baked into the video the
moment it is encoded. So `display_mode` ('panes' by default, or 'overlay') is
part of the `record` request both clip routes send, and is stored on the row
(`scope_clips.display_mode`, migration 045) as the device says it DREW it,
falling back to what was asked for when it says nothing: the row describes the
file, the same rule the container sniff follows. Overlaying is its own device
capability, so a scope that lists its capabilities without `overlay` is
refused (409) rather than left to record panes for a request that asked for
one grid, and the pages take the option away for it. An overlaid clip's
channels are TRACES, not panes — there is no pane 1 and pane 2 to number, so
the clip lists them as such.

A MODULE'S PAGE NAMES ITS OWN SCOPE, SO NOTHING SCOPES IT. There is nothing
for a model to work out — the module is the scope, and which of its jacks,
knobs and switches the question is about is a thing the asker knows and the
scoping pass could only guess at. So the components are TICKED BESIDE THE BOX
the question is typed in (`component_ids` on `POST /api/questions`, validated
as components of the modules named), and the question is created 'scoped' with
both sets of links written and NO scope_question job at all: no LLM call, no
polling, straight into the review step with the picks already ticked. A
question that also names a PATCH still gets the scoping pass — a patch reaches
modules beyond the page it was asked from — as does one from the general Ask
page, which is still there for a question about the whole system; there
`scopeQuestion()` keeps the links it finds already written rather than
replacing them with what the model picked.

A **system** is a collection of racks patched together as one instrument
(migration 028). Racks stay the unit of inventory and physical row layout;
`racks.system_id` (+ `system_x`/`system_y`/`system_position`) says which
racks stand together and where. A patch built from a system snapshots EVERY
rack in it at once — that is what makes a cable from a jack in one rack to a
jack in another legal, with no change to the cable rules — and each
`patch_modules` row carries the `rack_id`/`rack_name` it came from, soft like
everything else in a patch, so `rack_layout` matches each placement to an
instance OF THE SAME RACK and the patch outlives the system. The FLOOR PLAN is the arrangement, and a patch of a
system DRAWS IT: each rack's floor coordinates are frozen into the snapshot
(`patch_rack_rows.rack_x`/`rack_y`, migration 034, plus the reading order in
`rack_position`), and `floorBlocks()` in client/src/panelLayout.js lays the
studio out from them — racks whose tops are level form a band in left-to-right
order, each band below the deepest rack of the one above. A plan may legally
hold OVERLAPPING racks (the no-overlap rule only bites on the rack being
dragged), so a rack that would land on its neighbour comes to rest flush
beside it instead of on top of it, and a case is drawn as wide as its own
panels are rather than as wide as its rails in HP. `racks.system_position`
only records the order the last floor-plan save happened to send. Racks on a
system's floor plan may not overlap: the footprint geometry and the rule live
in `services/racks.js`, the layout route enforces it, and the plan slides a
dropped rack clear rather than refusing the drop. `systems.floor_width` /
`floor_height` (migration 029) say how much floor there is to arrange on.

Modules are organised in exactly ONE place — the rack (`rack_rows` /
`rack_row_modules`, the Organize rack page). A patch takes its own COPY of
that arrangement when it is created (`patch_rack_rows` /
`patch_rack_row_modules`, migration 030, `services/patchLayout.js`) and draws
from the copy ever after, so rebuilding a case does not rearrange the patches
already made from it. Cloning copies the patch's frozen arrangement rather
than taking a fresh look at the studio, and
`POST /api/patches/:id/rack-layout/resync` is the only thing that refreshes
it.
