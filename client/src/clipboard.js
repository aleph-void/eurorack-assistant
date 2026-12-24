// Copying text the page does not have yet.
//
// A browser allows a copy only as part of a press, and Safari stops counting
// it as one once the page has waited on the network. ClipboardItem takes a
// PROMISE of the text, so the copy starts inside the press and is filled in
// when the answer lands. Where there is no ClipboardItem, writeText after the
// wait; and where there is no clipboard API at all — it exists only on HTTPS
// and localhost, and plenty of these installs are plain HTTP on a LAN — the
// old selection-and-execCommand copy.
//
// Answers whether the text was copied and never throws: a promise that
// rejects is the caller's to report.

function copyBySelection(text) {
  if (typeof document.execCommand !== 'function') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } finally {
    area.remove();
  }
}

export async function copyText(textPromise) {
  const pending = Promise.resolve(textPromise);
  const clipboard = navigator.clipboard;
  if (clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      const blob = pending.then((text) => new Blob([text], { type: 'text/plain' }));
      // Observed here as well, so a refused write leaves no unhandled rejection.
      blob.catch(() => {});
      await clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    } catch {
      /* refused, or no promises in a ClipboardItem here: try the next way */
    }
  }
  try {
    const text = await pending;
    if (clipboard?.writeText) {
      try {
        await clipboard.writeText(text);
        return true;
      } catch {
        /* refused */
      }
    }
    return copyBySelection(text);
  } catch {
    return false;
  }
}
