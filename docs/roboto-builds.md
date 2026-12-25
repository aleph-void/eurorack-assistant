# Building a rack with RobotoService

A user can turn a rack into software modules for VCV Rack. The work is done by
RobotoService, a program on the user's own computer, with the user's own AI
provider and at their cost. This server only keeps what was confirmed until that
computer fetches it, and the progress it reports.

RobotoService always calls this server, over HTTPS; nothing ever connects to the
user's computer, and no port is opened on it. The code:

| | |
| --- | --- |
| `server/src/services/robotoBuilds.js` | the manifest, the rules for what may be sent, the shapes |
| `server/src/routes/racks/build.js` | choosing, previewing, confirming, downloading (session) |
| `server/src/routes/roboto.js` | following, cancelling, retrying (session) |
| `server/src/routes/robotoDevice.js` | the program's half (device token) |
| `client/src/components/racks/RackBuildPanel.vue` | the panel behind "Build modules" on the Racks page |
| `server/src/services/modulePresets.js`, `server/src/routes/modules/presets.js` | one module: building a preset, asking for the presets built, keeping them |

Tables: `roboto_batches` and `roboto_commands` (migration 058).

## What is sent

A manifest made for this purpose, not the rack export: the rack's id and name, and
for each module its id, manufacturer, name and quantity, the instructions typed for
the build and the one manual chosen. Notes, questions, answers, recordings, captures
and firmware history are never read.

- Only the OWNER of a rack builds it. A rack somebody shared is there to be read.
- The manuals offered are the shared auto-found ones and the user's own uploads. An
  own upload is never chosen by default, and goes out under a neutral file name. A
  document another user shared is not offered: reading it is what was granted, not
  passing it on to an AI provider.
- A batch holds at most 500 builds and 200 manuals of at most 64 MB. Each manual is
  a request of its own, so their number stays under the API's rate limit.
- The manifest is a snapshot: changing the rack later changes nothing that was
  confirmed. The preview carries a `digest` that the confirmation sends back, and a
  rack that changed in between has to be previewed again (409).

Who owns the rack and its manuals is checked again whenever something is handed over.
A batch nobody fetches expires after 7 days. When a rack is deleted, or its system is
transferred to another user, batches still waiting are cancelled and nothing of them
can be retried; what that computer is already building goes on.

## Linking

`RobotoService pair https://this.server` uses the device grant of
[the oscilloscope protocol](oscilloscope-protocol.md#1-linking-oauth-20-device-grant)
with the client `robotoservice` and the scope `roboto-builds`. The user approves the
code under *Link a device*, and then confirms the account name on the computer
itself. The token opens the routes below and nothing else.

Revoking it under *Devices* ends it, and so does everything that revokes device
tokens: changing or resetting the password, and locking the account. A batch belongs
to the link it was confirmed for. After linking again it has to be confirmed again,
and the batches of a revoked link are deleted with it, a week later.

## The device's routes

All need `Authorization: Bearer <access token>` with that scope, and only reach
batches of that user for that very device. Every one can be repeated safely.

| Route under `/api/roboto/device` | |
| --- | --- |
| `GET /work` | `{ account, deviceId, waiting: [{ submissionId, manifest, attachments }], commands: [{ submissionId, commands }] }` |
| `GET /batches/:submissionId/attachments/:manualId` | The PDF, of the size and SHA-256 announced. Only until the receipt |
| `POST /batches/:submissionId/receipt` | It is stored over there. Answers `{ commands }`: a batch cancelled in the meantime comes with `cancelBatch` |
| `POST /batches/:submissionId/reject` | `{ message }`: it cannot be built there |
| `POST /batches/:submissionId/status` | `{ epoch, revision, state, counts, requests, items, done: [{ requestId, error? }] }`. An older revision of the same epoch is ignored |

Commands are `cancelBatch` and `retryItems` (with `itemIds`). Each has a `requestId`,
is sent until it is reported in `done`, and must be carried out once.

The manuals do not go through the one-time document links
(`POST /api/manuals/:hash/link`). Such a link is spent by the first request and opens
for whoever holds the address; here an answer that got lost has to be asked for again,
and the program has a credential of its own.

## One module, and the presets it built

A module's page *RobotoRack presets* (`/modules/:id/presets`) does three things. The
code is `server/src/services/modulePresets.js`, `server/src/routes/modules/presets.js`
and `client/src/components/moduledetail/PresetsSection.vue`; the tables are
`roboto_preset_requests` and `module_presets` (migration 059).

**Building one.** `POST /api/modules/:id/presets/builds` with `{ device_id,
submission_id, manual_id?, prompt?, rack_id? }` confirms a batch of that module alone.
It is an ordinary batch, made from a rack of the user's the module stands in (the first,
unless `rack_id` names one), so the program fetches it, and its manual, exactly as
above and needs to know nothing new. One manual goes with a build: the shared one
unless another is chosen, an own upload only when it is picked, none with `manual_id:
null` and instructions.

**Asking for what was built.** A preset is one file, the text *Import preset…* in
RobotoRack reads. `POST /api/modules/:id/presets/requests` with `{ device_id }` asks a
linked computer for every preset it built for the module. The request waits until the
program fetches it with its other work, and is dropped after a day. Asking again while
one waits is the same request. Building nothing and asking no provider, it costs
nothing.

**Keeping them.** What arrives is kept per user and module, the file in the row, at
most 200 for a module and 12 MB each. The same file arriving again is the same row.
`GET /api/modules/:id/presets` lists them (with the last requests and builds and the
linked computers), `GET .../presets/:presetId/file` downloads one, and `DELETE
.../presets/:presetId` deletes the copy kept here. The library on the computer that
built it is never touched, and asking again brings a deleted preset back. Presets go
with a system that is transferred, like the other private rows about a module.

### The device's routes for presets

`GET /work` also answers `presetRequests: [{ requestId, module: { moduleId,
manufacturer, model } }]`. `moduleId` is the one the build manifests carry, which is
how the program knows what it built for the module: the presets of its own batches
for this link whose item names that `moduleId`, and nothing else of the library.

| Route under `/api/roboto/device` | |
| --- | --- |
| `POST /preset-requests/:requestId/presets` | `{ name, content, sha256? }`: one preset, `content` being the text of the exported file. 201, or 200 for a file already kept. 409 once the request is closed, the module left the user's racks or 200 are kept; 413 over 12 MB |
| `POST /preset-requests/:requestId/done` | `{ skipped?: [{ name, message }], error? }`: everything was sent. With `error`, the request is shown as failed with that message. None sent and no error means there are none |

### All presets, and sending them back

*RobotoRack presets* in the main menu, beside Modules (`/presets`, `server/src/routes/presets.js`,
`client/src/views/PresetsView.vue`) lists every preset the user keeps with the module
it belongs to. `PUT /api/presets/:id` with `{ module_id }` files one under another
module the user has racked (409 if that module already keeps the same file); `GET
/api/presets/:id/file` and `DELETE /api/presets/:id` are the download and the delete
again. A preset whose module left the racks is still listed.

Each preset has a page of its own (`/presets/:id`, `PresetDetailView.vue`, `GET
/api/presets/:id`) with its NOTES (`preset_notes`, migration 061): `POST
/api/presets/:id/notes` with `{ body }` adds one, `PUT` and `DELETE
.../notes/:noteId` correct and remove it. A note belongs to its preset and so to
whoever the preset belongs to; it is deleted with the preset, stays when the preset
is filed under another module, and is never part of the file that is downloaded or
sent.

`POST /api/presets/send` with `{ device_id, preset_ids }` sends presets to a linked
computer, to be put into the RobotoRack library there, which is where every RobotoRack
module in VCV Rack lists its presets. Each is a delivery (`roboto_preset_deliveries`,
migration 060) that waits until the program fetches it and is dropped after a day;
sending one that still waits is the same delivery, and `POST
/api/presets/deliveries/:id/cancel` withdraws it. Deleting a preset withdraws its
deliveries. A preset that went to another user with a transferred system is not
handed to the old owner's computer.

`GET /work` answers them as `presetDeliveries: [{ deliveryId, name, sha256, bytes,
module: { moduleId, manufacturer, model } }]`.

| Route under `/api/roboto/device` | |
| --- | --- |
| `GET /preset-deliveries/:deliveryId/content` | The file, of the size and SHA-256 announced. Only until the receipt |
| `POST /preset-deliveries/:deliveryId/receipt` | `{ name? }`: it is in the library, under that name (a taken name gets a number there) |
| `POST /preset-deliveries/:deliveryId/reject` | `{ message }`: it could not be imported |

The program imports a delivered file as *Import preset…* would: checked like any
other, replacing nothing.

A program from before these routes does not read `presetRequests` or
`presetDeliveries`; those then
expire unanswered and the page says so. The token and its scope are the same, so
nothing has to be linked again.

## Without linking

*Download instead* gives a zip with the same manifest and manuals: unpack it and run
`RobotoService submit --manifest rack.json`.
