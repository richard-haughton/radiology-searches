// findings-tabs.js — tabs inside the Search Patterns findings window. Plain script, no modules.
// Depends on notes-search.js (finding records, pins, pin/edit buttons), pattern-folders.js (folders and
// which patterns are in them) and patterns.js (selectedPatternId, renderRichContent, the floating menu).
//
// "This step" is always the first tab. After it come the pinned findings, which are always open and can't
// be closed, only unpinned. A pin can be limited to some folders; its tab then shows only while the open
// pattern is in one of them. Last come findings the reader opened, which stay until closed (or a reload).

var FINDING_TAB_STEP = '';          // key of the "This step" tab; every other tab's key is its findingId
var _activeFindingTab = FINDING_TAB_STEP;
var _openedFindingTabs = [];        // [{ findingId, fallback, seen }] — see getFindingTabRecord
var _findingTabsStepKey = null;     // pattern and step the tabs were last drawn for
var _findingTabsSignature = null;   // what the tab strip currently shows, so step changes don't redraw it
var _findingTabPageShown = null;    // what is drawn in the tab page — see drawFindingPage
var _stepFindingView = null;        // { findingId, fallback, seen, listScroll } — a finding opened inside "This step"
var _stepFindingShown = null;       // what is drawn in the This step finding view
var _findingWindows = {};           // findingId -> { win, fallback, seen, drawn } — findings opened in their own window

// ── Which tabs are open ──────────────────────────────────────
function getFindingRecordById(findingId) {
  return _notesSearchRecords.find(function(record) { return record.findingId === findingId; }) || null;
}

// Folders that still exist. If every folder a pin was limited to has been deleted, this is empty and the
// pin shows everywhere again rather than becoming unreachable.
function getPinnedFindingFolderIds(findingId) {
  return (_notesSearchPinFolders[findingId] || []).filter(function(folderId) {
    return Boolean(getPatternFolderById(folderId));
  });
}

function isPinnedFindingShownHere(findingId) {
  if (!(_notesSearchPinFolders[findingId] || []).length) return true;
  if (!_patternFoldersLoaded) return false; // can't tell yet; don't flash it on the wrong pattern
  var folderIds = getPinnedFindingFolderIds(findingId);
  return !folderIds.length || folderIds.some(function(folderId) {
    return patternHasFolder(selectedPatternId, folderId);
  });
}

// Oldest pin first, so pinning another finding never moves the tabs already there.
function getPinnedFindingTabRecords() {
  return getPinnedFindingRecords().reverse().filter(function(record) {
    return isPinnedFindingShownHere(record.findingId);
  });
}

// The library's copy, so edits show up straight away. A finding in a step that isn't in the library (yet)
// uses the copy it was opened with.
function getFindingTabRecord(findingId) {
  var record = getFindingRecordById(findingId);
  if (record) return record;
  var opened = _openedFindingTabs.find(function(tab) { return tab.findingId === findingId; });
  return (opened && opened.fallback) || null;
}

function openFindingTab(record) {
  var findingId = String((record && record.findingId) || '').trim();
  if (!findingId) return;
  if (!_openedFindingTabs.some(function(tab) { return tab.findingId === findingId; })) {
    _openedFindingTabs.push({ findingId: findingId, fallback: record, seen: false });
  }
  activateFindingTab(findingId); // a finding that already has a pinned tab just switches to it
}

// Clicking a finding in "This step" shows it in place of the list, with a Back button. Right-clicking it
// (in the list or the view) opens it in a findings tab or a browser tab/window instead. The list keeps its scroll and search for when the reader goes back.
function openStepFindingView(record) {
  var findingId = String((record && record.findingId) || '').trim();
  if (!findingId) return;
  var list = document.getElementById('pattern-findings-content');
  var listScroll = _stepFindingView ? _stepFindingView.listScroll : (list ? list.scrollTop : 0);
  _stepFindingView = { findingId: findingId, fallback: record, seen: false, listScroll: listScroll };
  _activeFindingTab = FINDING_TAB_STEP;
  refreshFindingTabs();
  var page = document.getElementById('pattern-findings-step-finding');
  if (page) page.scrollTop = 0;
}

function closeStepFindingView() {
  if (!_stepFindingView) return;
  var listScroll = _stepFindingView.listScroll;
  _stepFindingView = null;
  refreshFindingTabs();
  var list = document.getElementById('pattern-findings-content');
  if (list) list.scrollTop = listScroll || 0;
}

function getStepFindingViewRecord() {
  if (!_stepFindingView) return null;
  return getFindingRecordById(_stepFindingView.findingId) || _stepFindingView.fallback || null;
}

function activateFindingTab(findingId) {
  _activeFindingTab = findingId;
  refreshFindingTabs();
}

function closeFindingTab(findingId) {
  var index = _openedFindingTabs.findIndex(function(tab) { return tab.findingId === findingId; });
  if (index < 0) return;
  _openedFindingTabs.splice(index, 1);
  if (_activeFindingTab === findingId) {
    var neighbour = _openedFindingTabs[index] || _openedFindingTabs[index - 1];
    _activeFindingTab = neighbour ? neighbour.findingId : FINDING_TAB_STEP;
  }
  refreshFindingTabs();
}

function closeAllOpenedFindingTabs() {
  var activeIsOpened = _openedFindingTabs.some(function(tab) { return tab.findingId === _activeFindingTab; });
  _openedFindingTabs = [];
  if (activeIsOpened) _activeFindingTab = FINDING_TAB_STEP;
  refreshFindingTabs();
}

// Safe to call often: it runs on every step render and whenever findings, pins or folders change, and
// only redraws what is different.
function refreshFindingTabs() {
  var strip = document.getElementById('pattern-findings-tabs');
  if (!strip) return;
  bindFindingTabsWheel(strip);

  // Moving to another step (or pattern) goes back to "This step", so the new step's findings show.
  // Redraws of the same step (saves, pins, Expand All) leave the tab being read alone.
  var stepKey = selectedPatternId + '::' + currentStepIndex;
  if (_findingTabsStepKey !== stepKey) {
    _findingTabsStepKey = stepKey;
    _activeFindingTab = FINDING_TAB_STEP;
    _stepFindingView = null;
  }

  // Close tabs whose finding has been deleted.
  _openedFindingTabs = _openedFindingTabs.filter(function(tab) {
    if (getFindingRecordById(tab.findingId)) {
      tab.seen = true;
      return true;
    }
    return !(tab.seen && _notesSearchIndexReady);
  });
  if (_stepFindingView && !keepFindingWhileItExists(_stepFindingView)) _stepFindingView = null;

  var pinned = getPinnedFindingTabRecords();
  var pinnedIds = pinned.map(function(record) { return record.findingId; });
  _openedFindingTabs = _openedFindingTabs.filter(function(tab) { return pinnedIds.indexOf(tab.findingId) === -1; });

  var activeIsOpen = _activeFindingTab === FINDING_TAB_STEP
    || pinnedIds.indexOf(_activeFindingTab) !== -1
    || _openedFindingTabs.some(function(tab) { return tab.findingId === _activeFindingTab; });
  if (!activeIsOpen) {
    // Unpinning the finding being read (or limiting it to other folders) must not take it away.
    var activeRecord = getFindingRecordById(_activeFindingTab);
    if (activeRecord) {
      _openedFindingTabs.push({ findingId: _activeFindingTab, fallback: activeRecord, seen: true });
    } else {
      _activeFindingTab = FINDING_TAB_STEP;
    }
  }

  renderFindingTabStrip(strip, pinned);
  renderFindingTabPage();
  refreshFindingWindows();
}

// A finding opened from a step may not be in the library yet. Once it has been seen there, it disappearing
// means it was deleted.
function keepFindingWhileItExists(entry) {
  if (getFindingRecordById(entry.findingId)) {
    entry.seen = true;
    return true;
  }
  return !(entry.seen && _notesSearchIndexReady);
}

// The strip only scrolls sideways, so a vertical wheel over it is turned into sideways scrolling. Sideways
// trackpad scrolls and pinch-zoom (which arrives as ctrl+wheel) are left to the browser.
function handleFindingTabsWheel(e) {
  var strip = e.currentTarget;
  if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  if (strip.scrollWidth <= strip.clientWidth) return;
  e.preventDefault();
  var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? strip.clientWidth : 1); // lines / pages / pixels
  strip.scrollLeft += e.deltaY * unit;
}

function bindFindingTabsWheel(strip) {
  if (strip.dataset.wheelBound) return;
  strip.dataset.wheelBound = 'true';
  strip.addEventListener('wheel', handleFindingTabsWheel, { passive: false });
}

// ── Rendering ────────────────────────────────────────────────
function renderFindingTabStrip(strip, pinned) {
  var tabs = [{ key: FINDING_TAB_STEP, title: 'This step' }];
  pinned.forEach(function(record) {
    tabs.push({ key: record.findingId, title: record.subsectionTitle || 'Finding', red: record.isRedFinding, pinned: true });
  });
  _openedFindingTabs.forEach(function(tab) {
    var record = getFindingTabRecord(tab.findingId);
    tabs.push({ key: tab.findingId, title: record.subsectionTitle || 'Finding', red: record.isRedFinding, closable: true });
  });

  var signature = JSON.stringify([_activeFindingTab, tabs]);
  if (signature === _findingTabsSignature) return;
  _findingTabsSignature = signature;

  var hadFocus = strip.contains(document.activeElement);
  var scrollLeft = strip.scrollLeft;
  strip.innerHTML = '';
  tabs.forEach(function(tab) { strip.appendChild(buildFindingTab(tab)); });
  strip.scrollLeft = scrollLeft;

  var active = strip.querySelector('.finding-tab.is-active');
  if (active) {
    // Scrolls the strip only; scrollIntoView could also move the page.
    var stripRect = strip.getBoundingClientRect();
    var rect = active.getBoundingClientRect();
    if (_activeFindingTab === FINDING_TAB_STEP) {
      strip.scrollLeft = 0;
    } else if (rect.left < stripRect.left) {
      strip.scrollLeft -= stripRect.left - rect.left;
    } else if (rect.right > stripRect.right) {
      // Never past the tab's own start, e.g. while the window is too narrow to fit the whole tab.
      strip.scrollLeft += Math.min(rect.right - stripRect.right, rect.left - stripRect.left);
    }
    if (hadFocus) active.querySelector('.finding-tab-main').focus({ preventScroll: true });
  }
}

function buildFindingTab(tab) {
  var isActive = tab.key === _activeFindingTab;
  var wrap = document.createElement('div');
  wrap.className = 'finding-tab' + (isActive ? ' is-active' : '') + (tab.red ? ' is-red' : '') + (tab.pinned ? ' is-pinned' : '');
  wrap.setAttribute('role', 'presentation');

  var main = document.createElement('button');
  main.type = 'button';
  main.className = 'finding-tab-main';
  main.setAttribute('role', 'tab');
  main.setAttribute('aria-selected', String(isActive));
  main.setAttribute('aria-controls', tab.key === FINDING_TAB_STEP ? 'pattern-findings-step-page' : 'pattern-findings-tab-page');
  main.title = tab.title + (tab.pinned ? ' (pinned; right-click for folders)' : '');
  if (tab.pinned) main.innerHTML = FINDING_PIN_ICON;
  var label = document.createElement('span');
  label.className = 'finding-tab-label';
  label.textContent = tab.title;
  main.appendChild(label);
  main.addEventListener('click', function() { activateFindingTab(tab.key); });
  wrap.appendChild(main);

  if (tab.closable) {
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'finding-tab-close';
    close.textContent = '✕';
    close.title = 'Close tab';
    close.setAttribute('aria-label', 'Close ' + tab.title);
    close.addEventListener('click', function() { closeFindingTab(tab.key); });
    wrap.appendChild(close);
    wrap.addEventListener('mousedown', function(e) {
      if (e.button === 1) e.preventDefault(); // no autoscroll on middle-click
    });
    wrap.addEventListener('auxclick', function(e) {
      if (e.button === 1) closeFindingTab(tab.key);
    });
  }

  if (tab.key !== FINDING_TAB_STEP) {
    wrap.addEventListener('contextmenu', function(e) {
      e.preventDefault();
      openPatternListMenu(e.clientX, e.clientY, function() { return buildFindingTabMenuItems(tab.key); });
    });
  }
  return wrap;
}

function renderFindingTabPage() {
  var stepPage = document.getElementById('pattern-findings-step-page');
  var page = document.getElementById('pattern-findings-tab-page');
  if (!stepPage || !page) return;

  var showStep = _activeFindingTab === FINDING_TAB_STEP;
  stepPage.hidden = !showStep;
  page.hidden = showStep;
  renderStepFindingView();
  syncTimedFullscreenFindingsHeader(); // Expand All only applies to this step's list
  if (showStep) {
    page.innerHTML = '';
    _findingTabPageShown = null;
    return;
  }

  var record = getFindingTabRecord(_activeFindingTab);
  var closable = _openedFindingTabs.some(function(tab) { return tab.findingId === record.findingId; });
  _findingTabPageShown = drawFindingPage(page, record, { inStep: false, closable: closable }, _findingTabPageShown);
}

// The finding opened inside "This step" replaces the search box and list until Back is pressed.
function renderStepFindingView() {
  var page = document.getElementById('pattern-findings-step-finding');
  var list = document.getElementById('pattern-findings-content');
  var search = document.querySelector('#pattern-findings-step-page .pattern-findings-search');
  if (!page || !list) return;

  var record = getStepFindingViewRecord();
  page.hidden = !record;
  list.hidden = Boolean(record);
  if (search) search.hidden = Boolean(record);
  if (!record) {
    page.innerHTML = '';
    _stepFindingShown = null;
    return;
  }
  _stepFindingShown = drawFindingPage(page, record, { inStep: true, closable: false }, _stepFindingShown);
}

// Draws one finding into a page: the tab page, or the view inside "This step". Returns what was drawn;
// passing that back in skips redrawing when nothing changed, which keeps scroll and selection.
function drawFindingPage(page, record, options, shown) {
  var links = record.links || [];
  var canOpenLink = links.length > 0 && !links.some(function(link) { return link.patternId === selectedPatternId; });
  if (shown && shown.record === record && shown.canOpenLink === canOpenLink && shown.closable === options.closable) {
    return shown;
  }

  var scrollTop = shown && shown.record.findingId === record.findingId ? page.scrollTop : 0;
  page.innerHTML = '';
  page.appendChild(buildFindingTabHead(record, canOpenLink, options));
  page.appendChild(buildFindingBody(record, document));
  page.scrollTop = scrollTop;
  return { record: record, canOpenLink: canOpenLink, closable: options.closable };
}

function buildFindingBody(record, doc) {
  var body = doc.createElement('div');
  body.className = 'finding-tab-body step-subsection-content';
  var content = record.isRedFinding ? stripFindingRedTextColor(record.content || []) : normaliseRichContent(record.content || []);
  if (content.length) {
    renderRichContent(body, content);
  } else {
    var empty = doc.createElement('p');
    empty.className = 'step-section-empty';
    empty.textContent = 'No content yet.';
    body.appendChild(empty);
  }
  return body;
}

function buildFindingActionButton(label, className, title, onClick) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-sm ' + className;
  btn.textContent = label;
  if (title) btn.title = title;
  btn.addEventListener('click', onClick);
  return btn;
}

function buildFindingTabHead(record, canOpenLink, options) {
  var title = record.subsectionTitle || 'Finding';
  var closable = options.closable;
  var head = document.createElement('div');
  head.className = 'finding-tab-head' + (record.isRedFinding ? ' is-red' : '') + (closable ? ' is-closable' : '');

  if (options.inStep) {
    var back = document.createElement('button');
    back.type = 'button';
    back.className = 'finding-step-back';
    back.textContent = '← This step’s findings';
    back.title = 'Back to this step’s list of findings';
    back.addEventListener('click', closeStepFindingView);
    head.appendChild(back);
  }

  // Same as the ✕ on the tab. Pinned tabs can't be closed, only unpinned, so they have none.
  if (closable) {
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'finding-tab-page-close';
    close.textContent = '✕';
    close.title = 'Close tab';
    close.setAttribute('aria-label', 'Close ' + title);
    close.addEventListener('click', function() { closeFindingTab(record.findingId); });
    head.appendChild(close);
  }

  var titleEl = document.createElement('h4');
  titleEl.className = 'finding-tab-title';
  titleEl.textContent = title;
  head.appendChild(titleEl);

  var inLibrary = Boolean(getFindingRecordById(record.findingId));
  if (inLibrary) {
    var meta = document.createElement('p');
    meta.className = 'finding-tab-meta';
    meta.textContent = describeFindingLinks(record);
    meta.title = buildFindingLinkDetails(record).join('\n');
    head.appendChild(meta);
  }

  var actions = document.createElement('div');
  actions.className = 'finding-tab-actions';

  // Opens the Edit Finding window. Saving there updates this page.
  var editBtn = buildFindingActionButton('Edit', 'btn-accent', '', function() { openEditFindingModal(record); });
  editBtn.setAttribute('aria-label', 'Edit ' + title);
  actions.appendChild(editBtn);

  if (canOpenLink) {
    actions.appendChild(buildFindingActionButton('Go to its pattern', 'btn-ghost', 'Open the search pattern step this finding belongs to', function() {
      var target = resolveFindingPreviewLink(record);
      if (target) openPatternAtStepFromSearch(target.patternId, target.stepIndex);
      else showToast('That search pattern step could not be found.', true);
    }));
  }

  if (inLibrary) {
    actions.appendChild(buildFindingFolderButton(record.findingId, title));
    actions.appendChild(buildFindingPinButton(record.findingId, title));
  }
  head.appendChild(actions);

  // Right-click the title area to open the finding in a findings tab or a browser tab/window.
  head.addEventListener('contextmenu', function(e) {
    if (e.target.closest('button, a')) return;
    e.preventDefault();
    openPatternListMenu(e.clientX, e.clientY, function() {
      return buildFindingOpenMenuItems(record, { findingsTab: options.inStep });
    });
  });
  return head;
}

// "Open in…" items for a finding's right-click menu. findingsTab adds "Open in Findings Tab".
function buildFindingOpenMenuItems(record, options) {
  var items = [];
  if (options && options.findingsTab) {
    items.push({ label: 'Open in Findings Tab', onSelect: function() {
      if (_stepFindingView && _stepFindingView.findingId === record.findingId) _stepFindingView = null;
      openFindingTab(record);
    } });
  }
  items.push(
    { label: 'Open in Browser Tab', onSelect: function() { openFindingWindow(record, 'tab'); } },
    { label: 'Open in Browser Window', onSelect: function() { openFindingWindow(record, 'window'); } }
  );
  return items;
}

// ── Findings in their own browser tab or window ─────────────
// A plain browser tab or window (how: 'tab' or 'window') showing one finding, styled like the app and kept up to date while this page is
// open: edits show there, light/dark follows the app, and a deleted finding says so.
function openFindingWindow(record, how) {
  var findingId = String((record && record.findingId) || '').trim();
  if (!findingId) return;
  var entry = _findingWindows[findingId];
  if (entry && !entry.win.closed) {
    entry.win.focus();
    return;
  }

  var name = 'finding-' + findingId.replace(/[^\w-]/g, '_');
  var win = how === 'tab' ? window.open('', name) : window.open('', name, 'popup,width=560,height=720');
  if (!win) {
    showToast('The new window was blocked. Allow pop-ups for this site and try again.', true);
    return;
  }

  var doc = win.document;
  doc.open();
  doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Finding</title></head>'
    + '<body class="finding-window"><main class="finding-window-main"></main></body></html>');
  doc.close();
  Array.prototype.forEach.call(document.querySelectorAll('link[rel="stylesheet"]'), function(link) {
    var copy = doc.createElement('link');
    copy.rel = 'stylesheet';
    copy.href = link.href; // already absolute
    doc.head.appendChild(copy);
  });

  _findingWindows[findingId] = { win: win, fallback: record, seen: false, drawn: null };
  bindFindingWindowsTheme();
  refreshFindingWindows();
  win.focus();
}

function refreshFindingWindows() {
  Object.keys(_findingWindows).forEach(function(findingId) {
    var entry = _findingWindows[findingId];
    if (!entry.win || entry.win.closed) {
      delete _findingWindows[findingId];
      return;
    }
    var deleted = !keepFindingWhileItExists(entry);
    var record = deleted ? null : (getFindingRecordById(findingId) || entry.fallback);
    drawFindingWindow(entry, record);
  });
}

function drawFindingWindow(entry, record) {
  var doc = entry.win.document;
  var main = doc.querySelector('.finding-window-main');
  if (!main) return;
  doc.documentElement.classList.toggle('dark', document.documentElement.classList.contains('dark'));
  if (entry.drawn === (record || 'deleted')) return;

  var scroller = doc.scrollingElement || doc.documentElement;
  var scrollTop = entry.drawn ? scroller.scrollTop : 0;
  entry.drawn = record || 'deleted';
  main.innerHTML = '';

  var title = record ? (record.subsectionTitle || 'Finding') : 'Finding deleted';
  doc.title = title;
  var head = doc.createElement('div');
  head.className = 'finding-tab-head' + (record && record.isRedFinding ? ' is-red' : '');
  var titleEl = doc.createElement('h1');
  titleEl.className = 'finding-tab-title';
  titleEl.textContent = title;
  head.appendChild(titleEl);
  if (record && getFindingRecordById(record.findingId)) {
    var meta = doc.createElement('p');
    meta.className = 'finding-tab-meta';
    meta.textContent = describeFindingLinks(record);
    head.appendChild(meta);
  }
  main.appendChild(head);

  if (!record) {
    var gone = doc.createElement('p');
    gone.className = 'step-section-empty';
    gone.textContent = 'This finding has been deleted.';
    main.appendChild(gone);
    return;
  }

  // Rendered here, then copied in: the copy drops the app's image handlers, so images open in a new tab.
  var body = doc.importNode(buildFindingBody(record, document), true);
  Array.prototype.forEach.call(body.querySelectorAll('img'), function(img) {
    img.addEventListener('click', function() { entry.win.open(img.src, '_blank', 'noopener'); });
  });
  main.appendChild(body);
  scroller.scrollTop = scrollTop;
}

var _findingWindowsThemeBound = false;
function bindFindingWindowsTheme() {
  if (_findingWindowsThemeBound || typeof MutationObserver === 'undefined') return;
  _findingWindowsThemeBound = true;
  new MutationObserver(refreshFindingWindows).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

// ── Folders for pinned findings ──────────────────────────────
// Shows which folders a pinned finding's tab appears in, and opens the menu to change them. Used in the
// finding's tab and on its card in the Findings tab (the only way to reach a pin whose folders don't
// include the open pattern). Hidden while the finding isn't pinned.
function buildFindingFolderButton(findingId, title) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'finding-folder-btn';
  btn.dataset.findingId = findingId;
  btn.dataset.findingTitle = title || 'finding';
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg><span></span>';
  applyFindingFolderButtonState(btn);
  btn.addEventListener('click', function(e) {
    e.stopPropagation(); // the document-level click handler would immediately hide the menu again
    var rect = btn.getBoundingClientRect();
    openPatternListMenu(rect.left, rect.bottom + 4, function() { return buildPinnedFindingFolderMenuItems(findingId); });
  });
  return btn;
}

function applyFindingFolderButtonState(btn) {
  var names = getPinnedFindingFolderIds(btn.dataset.findingId).map(function(folderId) {
    return getPatternFolderById(folderId).name;
  });
  btn.hidden = !isFindingPinned(btn.dataset.findingId);
  btn.querySelector('span').textContent = !names.length ? 'All patterns'
    : (names.length === 1 ? names[0] : names.length + ' folders');
  btn.title = names.length
    ? 'This tab shows on patterns in: ' + names.join(', ')
    : 'This tab shows on every pattern. Click to choose folders.';
  btn.setAttribute('aria-label', 'Choose folders for ' + btn.dataset.findingTitle + '. ' + btn.title);
}

function buildPinnedFindingFolderMenuItems(findingId) {
  if (!isFindingPinned(findingId)) return [{ heading: 'Pin this finding to choose folders' }];
  var selected = getPinnedFindingFolderIds(findingId);
  var items = [{ heading: 'Show this tab on' }, {
    label: 'All patterns',
    choice: true,
    checked: !selected.length,
    keepOpen: true,
    onSelect: function() { return savePinnedFindingFolders(findingId, []); }
  }];
  if (_patternFolders.length) items.push({ divider: true }, { heading: 'Only patterns in' });
  _patternFolders.forEach(function(folder) {
    items.push({
      label: folder.name,
      choice: true,
      checked: selected.indexOf(folder.id) !== -1,
      keepOpen: true,
      onSelect: function() {
        var current = getPinnedFindingFolderIds(findingId); // may have changed since the menu was drawn
        return savePinnedFindingFolders(findingId, current.indexOf(folder.id) === -1
          ? current.concat([folder.id])
          : current.filter(function(id) { return id !== folder.id; }));
      }
    });
  });
  items.push({ label: '+ New Folder…', keepOpen: true, onSelect: function() { return createPatternFolder(); } });
  return items;
}

async function savePinnedFindingFolders(findingId, folderIds) {
  if (!_notesSearchUid || !isFindingPinned(findingId)) return;
  try {
    await setPinnedFindingFolders(_notesSearchUid, findingId, folderIds);
  } catch (err) {
    console.error(err);
    showToast('Failed to update the folders for this finding.', true);
  }
}

// Right-click menu on a finding's tab.
function buildFindingTabMenuItems(findingId) {
  var record = getFindingTabRecord(findingId);
  if (!record) return [{ heading: 'This finding is no longer available' }];

  var pinned = isFindingPinned(findingId);
  var opened = _openedFindingTabs.some(function(tab) { return tab.findingId === findingId; });
  var items = [
    { label: 'Edit Finding', onSelect: function() { openEditFindingModal(record); } },
    { divider: true }
  ].concat(buildFindingOpenMenuItems(record), [{ divider: true }]);
  if (getFindingRecordById(findingId)) {
    items.push({
      label: pinned ? 'Unpin Finding' : 'Pin Finding',
      onSelect: function() { return toggleFindingPinned({ findingId: findingId }); }
    });
  }
  if (opened) {
    items.push({ label: 'Close Tab', onSelect: function() { closeFindingTab(findingId); } });
    if (_openedFindingTabs.length > 1) {
      items.push({ label: 'Close All Unpinned Tabs', onSelect: closeAllOpenedFindingTabs });
    }
  }
  if (pinned) items = items.concat([{ divider: true }], buildPinnedFindingFolderMenuItems(findingId));
  while (items.length && items[items.length - 1].divider) items.pop();
  return items;
}

// Called when findings, pins, folders or folder membership change.
function refreshFindingTabsAndFolders() {
  Array.prototype.forEach.call(document.querySelectorAll('.finding-folder-btn'), applyFindingFolderButtonState);
  refreshFindingTabs();
}
