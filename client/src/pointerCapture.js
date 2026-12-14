// Pointer capture keeps a drag's moves coming to the element that started it
// when the pointer strays off it. It is a help to a gesture, never a
// condition of one, and the spec lets both calls THROW — NotFoundError when
// the pointer is no longer active (a touch cancelled before the handler ran),
// InvalidStateError when the element has left the document — which inside a
// pointerdown handler would abandon the drag it was meant to help.

export function capturePointer(el, pointerId) {
  try {
    el?.setPointerCapture?.(pointerId);
  } catch {
    // The drag goes on without capture.
  }
}

export function releasePointer(el, pointerId) {
  try {
    el?.releasePointerCapture?.(pointerId);
  } catch {
    // Nothing was captured, so there is nothing to release.
  }
}
