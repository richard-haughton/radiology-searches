// ── Auto-scroll while dragging a step ────────────────────────
// Native drag-and-drop blocks normal scrolling, so a step could only be dropped among the steps already
// on screen. While a drag is active, holding the pointer near (or past) the top or bottom of the list
// scrolls it, faster the closer the pointer gets to the edge.
var DRAG_SCROLL_ZONE_PX = 80;
var DRAG_SCROLL_MIN_SPEED = 120; // px per second
var DRAG_SCROLL_MAX_SPEED = 1100;
var DRAG_SCROLL_STALE_MS = 700;  // no dragover for this long: the pointer has left the window

var _dragScroll = null; // { scroller, topCover, pointerY, seenAt, frameAt, remainder, frame }

// topCover: optional sticky element hiding the top of the scroller; the top zone starts below it.
function startDragAutoScroll(scroller, topCover) {
  stopDragAutoScroll();
  if (!scroller) return;
  _dragScroll = {
    scroller: scroller, topCover: topCover || null,
    pointerY: 0, seenAt: 0, frameAt: 0, remainder: 0, frame: 0
  };
}

function stopDragAutoScroll() {
  if (_dragScroll && _dragScroll.frame) cancelAnimationFrame(_dragScroll.frame);
  _dragScroll = null;
}

// Signed speed in px per second; 0 when the pointer is away from both edges.
function getDragScrollSpeed(state) {
  var rect = state.scroller.getBoundingClientRect();
  var top = Math.max(rect.top, 0);
  var bottom = Math.min(rect.bottom, window.innerHeight);
  if (state.topCover) top = Math.max(top, state.topCover.getBoundingClientRect().bottom);

  var zone = Math.min(DRAG_SCROLL_ZONE_PX, (bottom - top) / 4);
  if (zone <= 0) return 0;

  var direction = 0;
  var depth = 0;
  if (state.pointerY < top + zone) {
    direction = -1;
    depth = (top + zone - state.pointerY) / zone;
  } else if (state.pointerY > bottom - zone) {
    direction = 1;
    depth = (state.pointerY - (bottom - zone)) / zone;
  }
  depth = Math.min(1, depth);
  return direction * (DRAG_SCROLL_MIN_SPEED + (DRAG_SCROLL_MAX_SPEED - DRAG_SCROLL_MIN_SPEED) * depth * depth);
}

function runDragScrollFrame(now) {
  var state = _dragScroll;
  if (!state) return;
  state.frame = 0;

  var speed = performance.now() - state.seenAt > DRAG_SCROLL_STALE_MS ? 0 : getDragScrollSpeed(state);
  if (!speed) {
    state.frameAt = 0;
    state.remainder = 0;
    return; // the next dragover starts it again
  }

  var elapsed = state.frameAt ? Math.min(now - state.frameAt, 50) : 16;
  state.frameAt = now;
  // Scroll whole pixels and carry the rest, so slow speeds aren't rounded away.
  var distance = speed * elapsed / 1000 + state.remainder;
  var whole = Math.trunc(distance);
  state.remainder = distance - whole;
  if (whole) state.scroller.scrollTop += whole;

  state.frame = requestAnimationFrame(runDragScrollFrame);
}

// Listening on the document (not the list) keeps it scrolling when the pointer goes past the list's edge.
document.addEventListener('dragover', function(e) {
  if (!_dragScroll) return;
  _dragScroll.pointerY = e.clientY;
  _dragScroll.seenAt = performance.now();
  if (!_dragScroll.frame) _dragScroll.frame = requestAnimationFrame(runDragScrollFrame);
}, true);

// dragend never arrives if the list is redrawn mid-drag, so a drop or the next press also ends it.
['dragend', 'drop', 'mousedown'].forEach(function(type) {
  document.addEventListener(type, stopDragAutoScroll, true);
});
