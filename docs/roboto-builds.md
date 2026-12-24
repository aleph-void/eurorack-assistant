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

## Without linking

*Download instead* gives a zip with the same manifest and manuals: unpack it and run
`RobotoService submit --manifest rack.json`.
