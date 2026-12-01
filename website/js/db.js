// db.js — plain script, no modules. Depends on firebase-config.js (appDb global).

function _userRef(uid)       { return appDb.collection('users').doc(uid); }
function _patternsRef(uid)   { return _userRef(uid).collection('patterns'); }
function _findingsRef(uid)   { return _userRef(uid).collection('findings'); }
function _studyLogRef(uid)   { return _userRef(uid).collection('studyLog'); }
function _reportTemplatesRef(uid) { return _userRef(uid).collection('reportTemplates'); }
function _aiSettingsRef(uid) { return _userRef(uid).collection('settings').doc('ai'); }
function _now()              { return firebase.firestore.FieldValue.serverTimestamp(); }

async function loadAiSettings(uid) {
  var snap = await _aiSettingsRef(uid).get();
  return snap.exists ? (snap.data() || {}) : {};
}

async function saveAiSettings(uid, data) {
  var update = Object.assign({}, data, { updatedAt: _now() });
  await _aiSettingsRef(uid).set(update, { merge: true });
}

async function clearAiApiKey(uid, provider) {
  var field = provider === 'anthropic' ? 'anthropicApiKey' : 'openaiApiKey';
  var update = {};
  update[field] = firebase.firestore.FieldValue.delete();
  update.updatedAt = _now();
  await _aiSettingsRef(uid).set(update, { merge: true });
}

// ── Pattern folders ──────────────────────────────────────────
// One settings doc per user: { folders: [{id, name}], assignments: { patternId: [folderId, ...] } }.
// A pattern can be filed in any number of folders at once. Kept off the pattern docs so filing a pattern
// never rewrites (or re-syncs) the pattern itself, and so a move from one device only touches that one
// assignment key.
function _patternFoldersRef(uid) { return _userRef(uid).collection('settings').doc('patternFolders'); }

function _normalisePatternFolders(data) {
  var folders = [];
  var knownIds = {};
  (Array.isArray(data && data.folders) ? data.folders : []).forEach(function(folder) {
    var id = String((folder && folder.id) || '').trim();
    var name = String((folder && folder.name) || '').trim();
    if (!id || !name || knownIds[id]) return;
    knownIds[id] = true;
    folders.push({ id: id, name: name });
  });

  var assignments = {};
  var rawAssignments = (data && data.assignments && typeof data.assignments === 'object') ? data.assignments : {};
  Object.keys(rawAssignments).forEach(function(patternId) {
    var raw = rawAssignments[patternId];
    var rawList = Array.isArray(raw) ? raw : (raw ? [raw] : []); // a lone string is a pre-multi-folder value
    var seen = {};
    var ids = [];
    rawList.forEach(function(folderId) {
      var id = String(folderId || '').trim();
      if (id && knownIds[id] && !seen[id]) { seen[id] = true; ids.push(id); } // a deleted folder leaves nothing dangling
    });
    if (ids.length) assignments[patternId] = ids;
  });

  return { folders: folders, assignments: assignments };
}

function subscribePatternFolders(uid, callback) {
  return _patternFoldersRef(uid).onSnapshot(function(snap) {
    callback(_normalisePatternFolders(snap.exists ? (snap.data() || {}) : {}));
  }, function(err) { console.error('subscribePatternFolders error:', err); });
}

// changes: { patternId: [folderId, ...] } — an empty array puts the pattern back in "Unfiled".
function _assignmentChangesToUpdate(changes) {
  var assignments = {};
  Object.keys(changes || {}).forEach(function(patternId) {
    var ids = changes[patternId];
    assignments[patternId] = (Array.isArray(ids) && ids.length) ? ids.slice() : firebase.firestore.FieldValue.delete();
  });
  return assignments;
}

function savePatternFolderAssignments(uid, changes) {
  return _patternFoldersRef(uid).set({
    assignments: _assignmentChangesToUpdate(changes),
    updatedAt: _now()
  }, { merge: true });
}

// Saves the folder list, optionally moving patterns in the same write (used to create a folder and file
// a pattern into it, or to delete a folder and release what was inside it).
function savePatternFolders(uid, folders, assignmentChanges) {
  var update = { folders: folders, updatedAt: _now() };
  if (assignmentChanges && Object.keys(assignmentChanges).length) {
    update.assignments = _assignmentChangesToUpdate(assignmentChanges);
  }
  return _patternFoldersRef(uid).set(update, { merge: true });
}

// ── Pinned findings ──────────────────────────────────────────
// One settings doc per user: { pins: { findingId: pinnedAtMillis }, folders: { findingId: [folderId, ...] } }.
// A pin with no folders entry shows on every pattern; one with folders shows only on patterns filed in any
// of them. Kept off the finding docs because those are rebuilt whenever a pattern is saved and replaced by
// a main-dataset resync.
function _pinnedFindingsRef(uid) { return _userRef(uid).collection('settings').doc('pinnedFindings'); }

function _normalisePinnedFindings(data) {
  var rawPins = (data && data.pins && typeof data.pins === 'object') ? data.pins : {};
  var rawFolders = (data && data.folders && typeof data.folders === 'object') ? data.folders : {};
  var pins = {};
  var folders = {};
  Object.keys(rawPins).forEach(function(findingId) {
    var at = Number(rawPins[findingId]);
    if (!findingId || !isFinite(at)) return;
    pins[findingId] = at;

    var ids = (Array.isArray(rawFolders[findingId]) ? rawFolders[findingId] : []).map(function(folderId) {
      return String(folderId || '').trim();
    }).filter(function(folderId, index, list) {
      return folderId && list.indexOf(folderId) === index;
    });
    if (ids.length) folders[findingId] = ids;
  });
  return { pins: pins, folders: folders };
}

function subscribePinnedFindings(uid, callback) {
  return _pinnedFindingsRef(uid).onSnapshot(function(snap) {
    callback(_normalisePinnedFindings(snap.exists ? (snap.data() || {}) : {}));
  }, function(err) { console.error('subscribePinnedFindings error:', err); });
}

// Unpinning also forgets the pin's folders, so pinning it again starts out on every pattern.
function setFindingPinned(uid, findingId, pinned) {
  var update = { pins: {}, updatedAt: _now() };
  update.pins[findingId] = pinned ? Date.now() : firebase.firestore.FieldValue.delete();
  if (!pinned) {
    update.folders = {};
    update.folders[findingId] = firebase.firestore.FieldValue.delete();
  }
  return _pinnedFindingsRef(uid).set(update, { merge: true });
}

// An empty folderIds shows the pin on every pattern.
function setPinnedFindingFolders(uid, findingId, folderIds) {
  var folders = {};
  folders[findingId] = (folderIds && folderIds.length) ? folderIds.slice() : firebase.firestore.FieldValue.delete();
  return _pinnedFindingsRef(uid).set({ folders: folders, updatedAt: _now() }, { merge: true });
}

function stripStepTitleNumbering(title) {
  var raw = String(title || '').trim();
  if (!raw) return '';
  return raw.replace(/^(?:step\s+\d+|\d+)\s*[.)\-:]?\s*/i, '').trim();
}

var STEP_SECTION_KEYS = ['searchPattern', 'dontMissPathology', 'measurements', 'hyperlinks', 'images'];
var FINDINGS_BATCH_SIZE = 400;
var FIRESTORE_WRITE_COOLDOWN_MS = 30000;
var _firestoreWriteBlockedUntil = 0;

function _isFirestoreWriteOverloadError(err) {
  if (!err) return false;
  var code = String(err.code || '').toLowerCase();
  if (code === 'resource-exhausted') return true;
  var msg = String(err.message || err || '').toLowerCase();
  if (msg.indexOf('write stream exhausted') >= 0) return true;
  if (msg.indexOf('queued writes') >= 0) return true;
  if (msg.indexOf('maximum allowed queued writes') >= 0) return true;
  if (msg.indexOf('resource exhausted') >= 0) return true;
  return false;
}

function _makeFirestoreWriteCooldownError(waitMs) {
  var ms = Math.max(0, Number(waitMs) || 0);
  var err = new Error('Firestore write queue is overloaded. Please retry in ' + (Math.ceil(ms / 1000) || 1) + 's.');
  err.code = 'resource-exhausted';
  err.retryAfterMs = ms;
  err.isWriteCooldown = true;
  return err;
}

function _runFirestoreWrite(workFn) {
  var now = Date.now();
  if (_firestoreWriteBlockedUntil > now) {
    return Promise.reject(_makeFirestoreWriteCooldownError(_firestoreWriteBlockedUntil - now));
  }
  return Promise.resolve().then(function() {
    return workFn();
  }).catch(function(err) {
    if (_isFirestoreWriteOverloadError(err)) {
      _firestoreWriteBlockedUntil = Date.now() + FIRESTORE_WRITE_COOLDOWN_MS;
    }
    throw err;
  });
}

function _makeImageId() {
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function _base64ToBlob(base64Data, contentType) {
  var binary = atob(base64Data);
  var bytes = new Uint8Array(binary.length);
  for (var i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: contentType || 'image/jpeg' });
}

// Uploads a compressed base64 image to Cloud Storage and returns a {url, path}
// reference in place of embedding the bytes in the Firestore document.
function uploadImageToStorage(uid, base64Data, format) {
  var safeUid = String(uid || '').trim();
  var safeFormat = String(format || 'jpeg').trim().toLowerCase() || 'jpeg';
  if (!safeUid) return Promise.reject(new Error('Missing user id.'));
  if (!base64Data) return Promise.reject(new Error('Missing image data.'));

  var ext = safeFormat === 'jpeg' ? 'jpg' : safeFormat;
  var path = 'users/' + safeUid + '/images/' + _makeImageId() + '.' + ext;
  var blob = _base64ToBlob(base64Data, 'image/' + safeFormat);
  var ref = appStorage.ref(path);

  return ref.put(blob).then(function() {
    return ref.getDownloadURL();
  }).then(function(url) {
    return { url: url, path: path };
  });
}

function _normaliseFindingName(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _makeFindingId(name) {
  var key = _normaliseFindingName(name);
  if (!key) return '';
  return 'finding_' + key.replace(/\s+/g, '_').slice(0, 120);
}

function _normaliseFindingLink(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    patternId: String(raw.patternId || '').trim(),
    patternName: String(raw.patternName || '').trim(),
    modality: String(raw.modality || '').trim() || 'Other',
    stepId: String(raw.stepId || '').trim(),
    stepTitle: String(raw.stepTitle || '').trim(),
    subsectionId: String(raw.subsectionId || '').trim()
  };
}

function _extractImageDataUrlPayload(raw) {
  var safe = String(raw || '').trim();
  var match = safe.match(/^data:image\/[^;]+;base64,(.+)$/i);
  return match ? String(match[1] || '').trim() : safe;
}

function _normaliseImageFormat(rawFormat, rawData) {
  var format = String(rawFormat || '').trim().toLowerCase();
  if (format) return format;

  var dataUrl = String(rawData || '').trim();
  var match = dataUrl.match(/^data:image\/([^;]+);base64,/i);
  if (match && match[1]) {
    return String(match[1]).trim().toLowerCase();
  }

  return 'png';
}

function _normaliseImageData(rawData) {
  if (typeof rawData === 'string') {
    return _extractImageDataUrlPayload(rawData);
  }

  if (rawData && typeof rawData === 'object') {
    var nested = rawData.data;
    if (typeof nested === 'string') return _extractImageDataUrlPayload(nested);

    nested = rawData.base64;
    if (typeof nested === 'string') return _extractImageDataUrlPayload(nested);

    nested = rawData.image_data;
    if (typeof nested === 'string') return _extractImageDataUrlPayload(nested);

    nested = rawData.dataUrl;
    if (typeof nested === 'string') return _extractImageDataUrlPayload(nested);
  }

  return '';
}

// Optional text styling: size ('small' | 'large' | 'xlarge') applies to the text itself,
// align ('center' | 'right') applies to the line the text sits on. Left/normal are omitted.
var RICH_TEXT_SIZES = ['small', 'large', 'xlarge'];
var RICH_TEXT_ALIGNS = ['center', 'right'];

function withRichTextStyle(out, source) {
  var size = source && source.size;
  var align = source && source.align;
  if (RICH_TEXT_SIZES.indexOf(size) >= 0) out.size = size;
  if (RICH_TEXT_ALIGNS.indexOf(align) >= 0) out.align = align;
  return out;
}

// Storage-backed images carry a url/path reference instead of embedded base64
// bytes. Legacy chunks (still embedded base64) fall back to the old handling.
function _buildImageChunk(chunk) {
  var url = String((chunk && chunk.url) || '').trim();
  if (url) {
    return {
      type: 'image',
      url: url,
      path: String((chunk && chunk.path) || '').trim(),
      format: String((chunk && chunk.format) || '').trim().toLowerCase() || null
    };
  }

  var imageData = chunk && (chunk.data || chunk.image_data);
  return {
    type: 'image',
    format: _normaliseImageFormat(chunk && (chunk.format || chunk.image_format), imageData),
    data: _normaliseImageData(imageData)
  };
}

function _isPlainObject(value) {
  return Boolean(value) && Object.prototype.toString.call(value) === '[object Object]';
}

function _sanitizeFirestoreValue(value, inArray) {
  if (Array.isArray(value)) {
    var nextArray = value.map(function(item) {
      return _sanitizeFirestoreValue(item, true);
    });
    return inArray ? { content: nextArray } : nextArray;
  }

  if (!_isPlainObject(value)) return value;

  var out = {};
  Object.keys(value).forEach(function(key) {
    out[key] = _sanitizeFirestoreValue(value[key], false);
  });
  return out;
}

function _makeFindingLinkKey(link) {
  var safe = _normaliseFindingLink(link);
  if (!safe) return '';
  return [safe.patternId, safe.stepId, safe.subsectionId].join('::');
}

function _isFindingStudyLink(link) {
  var safe = _normaliseFindingLink(link);
  return Boolean(safe && safe.patternId && safe.stepId && safe.subsectionId);
}

function _filterFindingStudyLinks(links) {
  return (links || []).map(_normaliseFindingLink).filter(function(link) {
    return _isFindingStudyLink(link);
  });
}

function _hasFindingStudyLinks(links) {
  return _filterFindingStudyLinks(links).length > 0;
}

function _normaliseContentSignature(chunk) {
  if (!chunk || typeof chunk !== 'object') return '';
  if (chunk.type === 'image') {
    return JSON.stringify({ type: 'image', format: chunk.format || 'png', url: chunk.url || '', data: chunk.data || '' });
  }
  if (chunk.type === 'divider') return JSON.stringify({ type: 'divider' });
  if (chunk.type === 'link') {
    return JSON.stringify({ type: 'link', text: chunk.text || '', url: chunk.url || '' });
  }
  if (chunk.type === 'subsection') {
    return JSON.stringify({
      type: 'subsection',
      title: chunk.title || '',
      content: cloneRichContentForStorage(chunk.content || [])
    });
  }
  if (chunk.type === 'list') {
    return JSON.stringify({
      type: 'list',
      ordered: Boolean(chunk.ordered),
      items: (chunk.items || []).map(function(item) {
        return _normaliseListItemContent(item);
      })
    });
  }
  return JSON.stringify(withRichTextStyle({ type: 'text', text: chunk.text || '', bold: Boolean(chunk.bold), color: chunk.color || null }, chunk));
}

function _mergeRichContentLists(baseContent, incomingContent) {
  var merged = cloneRichContentForStorage(baseContent || []);
  var seen = {};
  merged.forEach(function(chunk) {
    seen[_normaliseContentSignature(chunk)] = 1;
  });

  cloneRichContentForStorage(incomingContent || []).forEach(function(chunk) {
    var signature = _normaliseContentSignature(chunk);
    if (!signature || seen[signature]) return;
    seen[signature] = 1;
    merged.push(chunk);
  });

  return merged;
}

function _mergeFindingLinks(baseLinks, incomingLinks) {
  var merged = [];
  var seen = {};

  function append(link) {
    var safe = _normaliseFindingLink(link);
    var key = _makeFindingLinkKey(safe);
    if (!safe || !key || seen[key]) return;
    seen[key] = 1;
    merged.push(safe);
  }

  (baseLinks || []).forEach(append);
  (incomingLinks || []).forEach(append);

  merged.sort(function(a, b) {
    if (a.patternName !== b.patternName) return a.patternName.localeCompare(b.patternName);
    if (a.stepTitle !== b.stepTitle) return a.stepTitle.localeCompare(b.stepTitle);
    return a.subsectionId.localeCompare(b.subsectionId);
  });

  return merged;
}

function _richContentHasMaterial(content) {
  var chunks = Array.isArray(content) ? content : [];
  for (var i = 0; i < chunks.length; i++) {
    var chunk = chunks[i] || {};
    if (chunk.type === 'text' && String(chunk.text || '').trim()) return true;
    if (chunk.type === 'image' && (String(chunk.data || '').trim() || String(chunk.url || '').trim())) return true;
    if (chunk.type === 'link' && (String(chunk.text || '').trim() || String(chunk.url || '').trim())) return true;
    if (chunk.type === 'subsection' && (String(chunk.title || '').trim() || _richContentHasMaterial(chunk.content || []))) return true;
    if (chunk.type === 'list') {
      var items = Array.isArray(chunk.items) ? chunk.items : [];
      for (var j = 0; j < items.length; j++) {
        var itemContent = _normaliseListItemContent(items[j]);
        if (_richContentHasMaterial(itemContent)) return true;
      }
    }
  }
  return false;
}

function _modalitiesFromFindingLinks(links) {
  var seen = {};
  var modalities = [];
  (links || []).forEach(function(link) {
    var modality = String((link && link.modality) || 'Other').trim() || 'Other';
    if (seen[modality]) return;
    seen[modality] = 1;
    modalities.push(modality);
  });
  modalities.sort();
  return modalities;
}

function _normaliseFindingDoc(doc) {
  var links = _filterFindingStudyLinks(doc && doc.links);
  var rawContent = doc && doc.content;
  var content = [];

  if (Array.isArray(rawContent)) {
    content = cloneRichContentForStorage(rawContent);
  } else if (typeof rawContent === 'string') {
    try {
      var parsedContent = JSON.parse(rawContent);
      if (Array.isArray(parsedContent)) {
        content = cloneRichContentForStorage(parsedContent);
      }
    } catch (err) {
      content = [];
    }
  } else if (rawContent && typeof rawContent === 'object' && Array.isArray(rawContent.content)) {
    content = cloneRichContentForStorage(rawContent.content);
  }

  return {
    name: String((doc && doc.name) || '').trim(),
    nameKey: _normaliseFindingName(doc && doc.nameKey ? doc.nameKey : (doc && doc.name)),
    content: content,
    isRedFinding: Boolean(doc && doc.isRedFinding),
    modalities: _modalitiesFromFindingLinks(links),
    links: links,
    createdAt: doc && doc.createdAt ? doc.createdAt : null,
    updatedAt: doc && doc.updatedAt ? doc.updatedAt : null
  };
}

function _collectFindingIdsFromSteps(steps) {
  var ids = {};
  (steps || []).forEach(function(step) {
    var sections = normaliseStepSections(step && step.sections, step && step.richContent || []);
    (sections.dontMissPathology || []).forEach(function(item) {
      if (!item || item.type !== 'subsection') return;
      var title = String(item.title || '').trim();
      var findingId = String(item.findingId || '').trim() || _makeFindingId(title);
      if (!findingId) return;
      ids[findingId] = 1;
    });
  });
  return Object.keys(ids);
}

function _extractFindingsFromSteps(patternId, patternName, modality, steps) {
  var findingsById = {};

  (steps || []).forEach(function(step, stepIndex) {
    if (!step) return;
    var stepId = String(step.stepId || '').trim() || _makeStepId();
    step.stepId = stepId;
    var stepTitle = stripStepTitleNumbering(step && step.stepTitle) || ('Step ' + (stepIndex + 1));
    var sections = normaliseStepSections(step.sections, step.richContent || []);

    (sections.dontMissPathology || []).forEach(function(item, itemIndex) {
      if (!item || item.type !== 'subsection') return;
      var title = String(item.title || '').trim();
      var findingId = String(item.findingId || '').trim() || _makeFindingId(title);
      if (!findingId) return;
      var subsectionId = String(item.subsectionId || '').trim() || _makeSubsectionId();

      item.findingId = findingId;
      item.subsectionId = subsectionId;
      item.title = title || ('Findings Section ' + (itemIndex + 1));
      var incomingContent = cloneRichContentForStorage(item.content || []);
      var incomingHasContent = _richContentHasMaterial(incomingContent);

      if (!findingsById[findingId]) {
        findingsById[findingId] = {
          id: findingId,
          name: item.title,
          nameKey: _normaliseFindingName(item.title),
          content: incomingContent,
          isRedFinding: Boolean(item.isRedFinding),
          links: []
        };
      } else {
        // Overwrite semantics: latest occurrence in this save payload wins.
        findingsById[findingId].name = item.title;
        findingsById[findingId].nameKey = _normaliseFindingName(item.title);
        if (incomingHasContent || !_richContentHasMaterial(findingsById[findingId].content || [])) {
          findingsById[findingId].content = incomingContent;
        }
        findingsById[findingId].isRedFinding = Boolean(item.isRedFinding);
      }

      findingsById[findingId].links.push({
        patternId: patternId,
        patternName: patternName,
        modality: modality || 'Other',
        stepId: stepId,
        stepTitle: stepTitle,
        subsectionId: subsectionId
      });
    });

    step.sections = sections;
  });

  return findingsById;
}

// Reads finding docs through an in-flight transaction (rather than a plain
// .get()/getAll()) so the transaction can detect concurrent modifications to
// any of them and retry with fresh data instead of overwriting blind.
function _transactionGetFindingsByIds(transaction, uid, ids) {
  var uniqueIds = (ids || []).filter(function(id, index, list) {
    return id && list.indexOf(id) === index;
  });
  if (!uniqueIds.length) return Promise.resolve({});

  return Promise.all(uniqueIds.map(function(id) {
    return transaction.get(_findingsRef(uid).doc(id));
  })).then(function(snapshots) {
    var out = {};
    snapshots.forEach(function(doc, index) {
      if (doc.exists) out[uniqueIds[index]] = _normaliseFindingDoc(doc.data() || {});
    });
    return out;
  });
}

function _loadFindingsByIds(uid, ids) {
  var uniqueIds = (ids || []).filter(function(id, index, list) {
    return id && list.indexOf(id) === index;
  });
  if (!uniqueIds.length) return Promise.resolve({});

  var refs = uniqueIds.map(function(id) {
    return _findingsRef(uid).doc(id);
  });

  if (typeof appDb.getAll === 'function') {
    return appDb.getAll.apply(appDb, refs).then(function() {
      var snapshots = Array.prototype.slice.call(arguments);
      return snapshots.map(function(doc, index) {
        return {
          id: uniqueIds[index],
          exists: doc.exists,
          data: doc.exists ? _normaliseFindingDoc(doc.data() || {}) : null
        };
      });
    }).then(function(entries) {
      var out = {};
      entries.forEach(function(entry) {
        if (entry.exists && entry.data) out[entry.id] = entry.data;
      });
      return out;
    });
  }

  return Promise.all(refs.map(function(ref, index) {
    return ref.get().then(function(doc) {
      return { id: uniqueIds[index], exists: doc.exists, data: doc.exists ? _normaliseFindingDoc(doc.data() || {}) : null };
    });
  })).then(function(entries) {
    var out = {};
    entries.forEach(function(entry) {
      if (entry.exists && entry.data) out[entry.id] = entry.data;
    });
    return out;
  });
}

function _replaceArrayContents(target, next) {
  if (!Array.isArray(target)) return;
  target.length = 0;
  (next || []).forEach(function(item) {
    target.push(item);
  });
}

function _normaliseListItemContent(item) {
  if (Array.isArray(item)) return cloneRichContentForStorage(item);
  if (item && typeof item === 'object' && Array.isArray(item.content)) {
    return cloneRichContentForStorage(item.content);
  }
  return [];
}

function _isFirestoreDocumentSizeError(err) {
  if (!err) return false;
  var msg = String((err && err.message) || err || '').toLowerCase();
  if (msg.indexOf('exceeds the maximum allowed size') >= 0) return true;
  if (msg.indexOf('maximum allowed size of 1,048,576') >= 0) return true;
  if (msg.indexOf('document too large') >= 0) return true;
  return false;
}

function _buildLeanPatternStepsForStorage(steps) {
  var cloned = JSON.parse(JSON.stringify(steps || []));
  return cloned.map(function(step) {
    var nextStep = Object.assign({}, step);
    var sections = cloneStepSectionsForStorage(nextStep.sections, nextStep.richContent || []);
    sections.dontMissPathology = (sections.dontMissPathology || []).map(function(item) {
      if (!item || item.type !== 'subsection') return item;
      return Object.assign({}, item, {
        content: []
      });
    });
    nextStep.sections = sections;
    nextStep.richContent = cloneRichContentForStorage(sections.searchPattern || []);
    return nextStep;
  });
}

// True when the copy of a finding in this save is identical to the copy the pattern document
// already held, i.e. this save did not touch the finding.
function _isFindingUnchangedFromEmbedded(nextFinding, previousEmbedded) {
  if (!nextFinding || !previousEmbedded) return false;
  return String(nextFinding.name || '') === String(previousEmbedded.name || '')
    && Boolean(nextFinding.isRedFinding) === Boolean(previousEmbedded.isRedFinding)
    && JSON.stringify(cloneRichContentForStorage(nextFinding.content || [])) === JSON.stringify(cloneRichContentForStorage(previousEmbedded.content || []));
}

function _buildFindingMutations(patternId, extractedFindings, existingFindings, previousFindingIds, previousEmbeddedFindings) {
  var nextIds = Object.keys(extractedFindings || {});
  var allIds = (previousFindingIds || []).concat(nextIds).filter(function(id, index, list) {
    return id && list.indexOf(id) === index;
  });
  var mutations = [];

  allIds.forEach(function(findingId) {
    var existing = existingFindings[findingId] || null;
    var nextFinding = extractedFindings[findingId] || null;
    var baseLinks = existing ? (existing.links || []).filter(function(link) {
      return String((link && link.patternId) || '') !== String(patternId || '');
    }) : [];

    if (!nextFinding) {
      if (!existing) return;
      mutations.push({
        type: 'set',
        id: findingId,
        data: {
          name: existing.name || '',
          nameKey: existing.nameKey || _normaliseFindingName(existing.name || ''),
          content: JSON.stringify(cloneRichContentForStorage(existing.content || [])),
          isRedFinding: Boolean(existing.isRedFinding),
          modalities: _modalitiesFromFindingLinks(baseLinks),
          links: baseLinks,
          updatedAt: _now(),
          createdAt: existing && existing.createdAt ? existing.createdAt : _now()
        },
        merge: false
      });
      return;
    }

    var mergedLinks = _mergeFindingLinks(baseLinks, nextFinding.links || []);

    // Findings are edited in their own documents, so the copy embedded in a pattern document
    // can be out of date. A save that merely carries that old copy along (same as what the
    // pattern already stored) must not overwrite the finding's newer title, text or red flag.
    if (existing && _isFindingUnchangedFromEmbedded(nextFinding, previousEmbeddedFindings && previousEmbeddedFindings[findingId])) {
      nextFinding = Object.assign({}, nextFinding, {
        name: existing.name || nextFinding.name,
        nameKey: existing.nameKey || nextFinding.nameKey,
        content: existing.content || [],
        isRedFinding: Boolean(existing.isRedFinding)
      });
    }

    var nextContent = cloneRichContentForStorage(nextFinding.content || []);
    if (!_richContentHasMaterial(nextContent) && existing && _richContentHasMaterial(existing.content || [])) {
      nextContent = cloneRichContentForStorage(existing.content || []);
    }
    mutations.push({
      type: 'set',
      id: findingId,
      data: {
        name: nextFinding.name || (existing && existing.name) || '',
        nameKey: nextFinding.nameKey || (existing && existing.nameKey) || _normaliseFindingName(nextFinding.name || ''),
        content: JSON.stringify(nextContent),
        isRedFinding: Boolean(nextFinding.isRedFinding),
        modalities: _modalitiesFromFindingLinks(mergedLinks),
        links: mergedLinks,
        updatedAt: _now(),
        createdAt: existing && existing.createdAt ? existing.createdAt : _now()
      },
      merge: false
    });
  });

  return mutations;
}

function _commitPatternAndFindingMutations(uid, patternRef, patternPayload, findingMutations, isCreate) {
  var ops = (findingMutations || []).slice();
  ops.push({ type: isCreate ? 'createPattern' : 'updatePattern', ref: patternRef, data: patternPayload });

  return _commitFindingOps(uid, ops);
}

// Applies finding set/delete mutations onto an in-flight transaction. Must
// only be called after every transaction.get() for this transaction has
// already resolved (Firestore requires all reads before any writes).
function _applyFindingMutationsToTransaction(transaction, uid, findingMutations) {
  (findingMutations || []).forEach(function(op) {
    if (op.type === 'delete') {
      transaction.delete(_findingsRef(uid).doc(op.id));
      return;
    }
    if (op.type === 'set') {
      transaction.set(_findingsRef(uid).doc(op.id), _sanitizeFirestoreValue(op.data, false), { merge: op.merge !== false });
    }
  });
}

function _commitFindingOps(uid, ops) {
  var queuedOps = (ops || []).slice();

  function commitChunk(index) {
    if (index >= queuedOps.length) return Promise.resolve();
    var slice = queuedOps.slice(index, index + FINDINGS_BATCH_SIZE);
    var batch = appDb.batch();

    slice.forEach(function(op) {
      if (op.type === 'delete') {
        batch.delete(_findingsRef(uid).doc(op.id));
        return;
      }
      if (op.type === 'set') {
        batch.set(_findingsRef(uid).doc(op.id), _sanitizeFirestoreValue(op.data, false), { merge: op.merge !== false });
        return;
      }
      if (op.type === 'createPattern') {
        batch.set(op.ref, _sanitizeFirestoreValue(op.data, false));
        return;
      }
      if (op.type === 'updatePattern') {
        batch.update(op.ref, _sanitizeFirestoreValue(op.data, false));
        return;
      }
      if (op.type === 'deletePattern') {
        batch.delete(op.ref);
      }
    });

    return _runFirestoreWrite(function() { return batch.commit(); }).then(function() {
      return commitChunk(index + FINDINGS_BATCH_SIZE);
    });
  }

  return commitChunk(0);
}

function _deleteFindingDocs(uid, findingIds) {
  var uniqueIds = (findingIds || []).filter(function(id, index, list) {
    return id && list.indexOf(id) === index;
  });
  if (!uniqueIds.length) return Promise.resolve();

  var ops = uniqueIds.map(function(id) {
    return { type: 'delete', id: id };
  });

  return _commitFindingOps(uid, ops);
}

function _hydratePatternsWithFindings(patterns, findingsById) {
  return (patterns || []).map(function(pattern) {
    var nextPattern = Object.assign({}, pattern);
    nextPattern.steps = (pattern.steps || []).map(function(step) {
      var nextStep = Object.assign({}, step);
      var sections = cloneStepSectionsForStorage(step && step.sections, step && step.richContent || []);
      sections.dontMissPathology = (sections.dontMissPathology || []).map(function(item) {
        if (!item || item.type !== 'subsection') return item;
        var findingId = String(item.findingId || '').trim();
        var finding = findingId ? findingsById[findingId] : null;
        if (!finding) return item;
        return Object.assign({}, item, {
          findingId: findingId,
          title: finding.name || item.title,
          isRedFinding: Boolean(finding.isRedFinding),
          content: cloneRichContentForStorage(finding.content || [])
        });
      });
      nextStep.sections = sections;
      nextStep.richContent = cloneRichContentForStorage(sections.searchPattern || nextStep.richContent || []);
      return nextStep;
    });
    return nextPattern;
  });
}

function _makeStepId() {
  return 'step_' + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function _makeSubsectionId() {
  return 'sub_' + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function _normaliseGoalSeconds(rawGoalSeconds, rawGoalMinutes) {
  var fromSeconds = Number(rawGoalSeconds);
  if (Number.isFinite(fromSeconds) && fromSeconds > 0) return Math.round(fromSeconds);

  var fromMinutes = Number(rawGoalMinutes);
  if (Number.isFinite(fromMinutes) && fromMinutes > 0) return Math.round(fromMinutes * 60);

  return null;
}

function _stripLinkedStepData(step) {
  if (!step || typeof step !== 'object') return step;

  var nextStep = Object.assign({}, step);
  nextStep.linkedStepId = '';
  nextStep.linkMeta = null;
  nextStep.sectionLinks = {};

  var sections = normaliseStepSections(nextStep.sections, nextStep.richContent || []);
  sections.dontMissPathology = (sections.dontMissPathology || []).map(function(item) {
    if (!item || item.type !== 'subsection') return item;
    return Object.assign({}, item, {
      linkMeta: null
    });
  });

  nextStep.sections = sections;
  return nextStep;
}

function _stripLinkedStepDataList(steps) {
  return (steps || []).map(_stripLinkedStepData);
}

function _sanitizeStepTitles(steps) {
  (steps || []).forEach(function(step) {
    if (!step || typeof step !== 'object') return;
    step.stepTitle = stripStepTitleNumbering(step.stepTitle || '');
  });
  return steps || [];
}

function _prepareStepsForFirestore(steps) {
  return (steps || []).map(function(step) {
    if (!step || typeof step !== 'object') return step;
    var nextStep = Object.assign({}, step);
    var sections = cloneStepSectionsForStorage(nextStep.sections, nextStep.richContent || []);
    nextStep.sections = sections;
    nextStep.richContent = cloneRichContentForStorage(sections.searchPattern || nextStep.richContent || []);
    return nextStep;
  });
}

function _normaliseLinkMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var mode = raw.mode === 'snapshot' ? 'snapshot' : 'internal';
  var out = {
    mode: mode,
    sourcePatternId: String(raw.sourcePatternId || '').trim(),
    sourcePatternName: String(raw.sourcePatternName || '').trim(),
    sourceStepId: String(raw.sourceStepId || '').trim(),
    sourceStepTitle: String(raw.sourceStepTitle || '').trim(),
    tokenVersion: Number(raw.tokenVersion || 1)
  };

  if (mode === 'snapshot' && raw.snapshot && typeof raw.snapshot === 'object') {
    var snapshotRich = Array.isArray(raw.snapshot.richContent) ? raw.snapshot.richContent : [];
    out.snapshot = {
      stepTitle: String(raw.snapshot.stepTitle || '').trim(),
      stepId: String(raw.snapshot.stepId || '').trim() || _makeStepId(),
      linkedStepId: String(raw.snapshot.linkedStepId || '').trim(),
      richContent: cloneRichContentForStorage(snapshotRich),
      sections: cloneStepSectionsForStorage(raw.snapshot.sections, snapshotRich)
    };
  }

  return out;
}

function _normaliseSectionLinkMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    mode: raw.mode === 'snapshot' ? 'snapshot' : 'internal',
    sourcePatternId: String(raw.sourcePatternId || '').trim(),
    sourcePatternName: String(raw.sourcePatternName || '').trim(),
    sourceStepId: String(raw.sourceStepId || '').trim(),
    sourceStepTitle: String(raw.sourceStepTitle || '').trim(),
    sourceSubsectionId: String(raw.sourceSubsectionId || '').trim(),
    sourceSubsectionTitle: String(raw.sourceSubsectionTitle || '').trim(),
    targetType: String(raw.targetType || '').trim(),
    tokenVersion: Number(raw.tokenVersion || 1)
  };
}

function _normaliseSectionLinks(raw) {
  var out = {};
  if (!raw || typeof raw !== 'object') return out;
  if (raw.searchPattern) {
    var link = _normaliseSectionLinkMeta(raw.searchPattern);
    if (link && link.sourceStepId) out.searchPattern = link;
  }
  return out;
}

function _getStepLinkIds(step) {
  var ids = [];
  var primary = String((step && step.stepId) || '').trim();
  var legacy = String((step && step.linkedStepId) || '').trim();
  if (primary) ids.push(primary);
  if (legacy && ids.indexOf(legacy) === -1) ids.push(legacy);
  return ids;
}

function normaliseSubsectionChunk(chunk) {
  var content = Array.isArray(chunk && chunk.content) ? chunk.content : [];
  return {
    type: 'subsection',
    subsectionId: String((chunk && (chunk.subsectionId || chunk.subsection_id)) || '').trim() || _makeSubsectionId(),
    findingId: String((chunk && (chunk.findingId || chunk.finding_id)) || '').trim(),
    title: (chunk && (chunk.title || chunk.name)) || '',
    isRedFinding: Boolean(chunk && (chunk.isRedFinding || chunk.is_red_finding || chunk.findingRed)),
    linkMeta: _normaliseSectionLinkMeta(chunk && (chunk.linkMeta || chunk.link_meta)),
    content: cloneRichContentForStorage(content)
  };
}

function normaliseStepSections(sections, fallbackRichContent) {
  var source = sections || {};
  var out = {};
  STEP_SECTION_KEYS.forEach(function(key) {
    var raw = source[key];
    if (!Array.isArray(raw)) raw = [];
    out[key] = raw.map(function(chunk) {
      var type = chunk && chunk.type
        ? chunk.type
        : ((chunk && (chunk.image_data || chunk.data)) ? 'image' : ((chunk && chunk.url) ? 'link' : ((chunk && (chunk.title || chunk.name) && Array.isArray(chunk.content)) ? 'subsection' : 'text')));
      if (type === 'image') {
        return _buildImageChunk(chunk);
      }
      if (type === 'divider') {
        return { type: 'divider' };
      }
      if (type === 'link') {
        return {
          type: 'link',
          text: (chunk && (chunk.text || chunk.content || chunk.url)) || '',
          url: (chunk && chunk.url) || ''
        };
      }
      if (type === 'subsection') {
        return normaliseSubsectionChunk(chunk);
      }
      if (type === 'list') {
        return {
          type: 'list',
          ordered: Boolean(chunk && chunk.ordered),
          items: Array.isArray(chunk && chunk.items)
            ? chunk.items.map(function(item) {
                return _normaliseListItemContent(item);
              })
            : []
        };
      }
      return withRichTextStyle({
        type: 'text',
        text: (chunk && (chunk.text || chunk.content)) || '',
        bold: Boolean(chunk && chunk.bold),
        color: (chunk && chunk.color) || null
      }, chunk);
    });
  });

  // Preserve legacy content by using it as the default Search Pattern section.
  if (!out.searchPattern.length && Array.isArray(fallbackRichContent) && fallbackRichContent.length) {
    out.searchPattern = cloneRichContentForStorage(fallbackRichContent);
  }

  return out;
}

function cloneStepSectionsForStorage(sections, fallbackRichContent) {
  var normalised = normaliseStepSections(sections, fallbackRichContent);
  var out = {};
  STEP_SECTION_KEYS.forEach(function(key) {
    out[key] = cloneRichContentForStorage(normalised[key]);
  });
  return out;
}

function _normalisePatternDoc(doc) {
  var rawSteps = doc.steps;
  var rawTemplateUsageCounts = (doc && doc.reportConfig && doc.reportConfig.templateUsageCounts && typeof doc.reportConfig.templateUsageCounts === 'object')
    ? doc.reportConfig.templateUsageCounts
    : {};
  var templateUsageCounts = {};

  Object.keys(rawTemplateUsageCounts).forEach(function(templateId) {
    var safeTemplateId = String(templateId || '').trim();
    var count = Number(rawTemplateUsageCounts[templateId]);
    if (!safeTemplateId || !Number.isFinite(count) || count <= 0) return;
    templateUsageCounts[safeTemplateId] = Math.floor(count);
  });

  // Legacy imports may store steps in alternate fields or JSON strings.
  if (!rawSteps && doc.steps_json) rawSteps = doc.steps_json;
  if (typeof rawSteps === 'string') {
    try { rawSteps = JSON.parse(rawSteps); }
    catch (e) { rawSteps = []; }
  }
  if (!Array.isArray(rawSteps)) rawSteps = [];

  var steps = rawSteps.map(function(step) {
    var rawRich = step.richContent || step.rich_content || [];
    if (typeof rawRich === 'string') {
      try { rawRich = JSON.parse(rawRich); }
      catch (e) { rawRich = []; }
    }
    if (!Array.isArray(rawRich)) rawRich = [];

    var richContent = rawRich.map(function(chunk) {
      var type = chunk && chunk.type
        ? chunk.type
        : ((chunk && (chunk.image_data || chunk.data)) ? 'image' : ((chunk && chunk.url) ? 'link' : ((chunk && (chunk.title || chunk.name) && Array.isArray(chunk.content)) ? 'subsection' : 'text')));
      if (type === 'image') {
        return _buildImageChunk(chunk);
      }
      if (type === 'divider') {
        return { type: 'divider' };
      }
      if (type === 'link') {
        return {
          type: 'link',
          text: (chunk && (chunk.text || chunk.content || chunk.url)) || '',
          url: (chunk && chunk.url) || ''
        };
      }
      if (type === 'subsection') {
        return normaliseSubsectionChunk(chunk);
      }
      if (type === 'list') {
        return {
          type: 'list',
          ordered: Boolean(chunk && chunk.ordered),
          items: Array.isArray(chunk && chunk.items)
            ? chunk.items.map(function(item) {
                return _normaliseListItemContent(item);
              })
            : []
        };
      }
      return withRichTextStyle({
        type: 'text',
        text: (chunk && (chunk.text || chunk.content)) || '',
        bold: Boolean(chunk && chunk.bold),
        color: (chunk && chunk.color) || null
      }, chunk);
    });

    return {
      stepTitle: stripStepTitleNumbering(step && (step.stepTitle || step.step_title)),
      isRedStep: Boolean(step && (step.isRedStep || step.is_red_step || step.stepColorRed)),
      stepId: String((step && (step.stepId || step.step_id)) || '').trim() || _makeStepId(),
      richContent: richContent,
      linkedStepId: (step && (step.linkedStepId || step.linked_step_id)) || '',
      linkMeta: _normaliseLinkMeta(step && (step.linkMeta || step.link_meta)),
      sectionLinks: _normaliseSectionLinks(step && (step.sectionLinks || step.section_links)),
      sections: normaliseStepSections(step && step.sections, richContent),
      goalSeconds: _normaliseGoalSeconds(step && step.goalSeconds, null)
    };
  });

  return {
    reportConfig: (doc && doc.reportConfig && typeof doc.reportConfig === 'object') ? {
      selectedTemplateId: String(doc.reportConfig.selectedTemplateId || '').trim(),
      selectedTemplateName: String(doc.reportConfig.selectedTemplateName || '').trim(),
      sectionOrder: Array.isArray(doc.reportConfig.sectionOrder) ? doc.reportConfig.sectionOrder.slice() : [],
      templateUsageCounts: templateUsageCounts
    } : null,
    name: doc.name || doc.pattern_name || '',
    modality: doc.modality || 'Other',
    steps: steps,
    goalSeconds: _normaliseGoalSeconds(doc.goalSeconds, doc.goalMinutes),
    pathologyGoalSeconds: _normaliseGoalSeconds(doc.pathologyGoalSeconds, doc.pathologyGoalMinutes),
    rvu: _normaliseRvu(doc.rvu),
    rvuStudy: String(doc.rvuStudy || '').trim(),
    updatedAt: doc.updatedAt || null
  };
}

// Pattern default RVU: a non-negative finite number, or null when unset.
function _normaliseRvu(value) {
  if (value === null || value === undefined || value === '') return null;
  var n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// ── Patterns ─────────────────────────────────────────────────
function subscribePatterns(uid, callback) {
  var latestPatterns = [];
  var latestFindings = {};
  var patternsReady = false;
  var findingsReady = false;

  function emit() {
    if (!patternsReady || !findingsReady) return;
    callback(_hydratePatternsWithFindings(latestPatterns, latestFindings));
  }

  var unsubscribePatterns = _patternsRef(uid).orderBy('name').onSnapshot(function(snap) {
    latestPatterns = snap.docs.map(function(d) {
      return Object.assign({ id: d.id }, _normalisePatternDoc(d.data() || {}));
    });
    patternsReady = true;
    emit();
  }, function(err) { console.error('subscribePatterns error:', err); });

  var unsubscribeFindings = subscribeFindings(uid, function(findings) {
    latestFindings = {};
    (findings || []).forEach(function(finding) {
      latestFindings[String((finding && finding.id) || '').trim()] = finding;
    });
    findingsReady = true;
    emit();
  });

  return function() {
    if (typeof unsubscribePatterns === 'function') unsubscribePatterns();
    if (typeof unsubscribeFindings === 'function') unsubscribeFindings();
  };
}

function subscribeFindings(uid, callback) {
  if (!uid) { callback([]); return function() {}; }
  return _findingsRef(uid).orderBy('nameKey').onSnapshot(function(snap) {
    var findings = [];
    snap.docs.forEach(function(d) {
      var finding = _normaliseFindingDoc(d.data() || {});
      findings.push(Object.assign({ id: d.id }, finding));
    });
    callback(findings);
  }, function(err) {
    console.error('subscribeFindings error:', err);
  });
}

function createPattern(uid, data) {
  var goalSeconds = _normaliseGoalSeconds(data.goalSeconds, data.goalMinutes);
  var pathologyGoalSeconds = _normaliseGoalSeconds(data.pathologyGoalSeconds, data.pathologyGoalMinutes);
  var ref = _patternsRef(uid).doc();
  var patternId = ref.id;
  var rawSteps = Array.isArray(data.steps) ? data.steps : [];
  var workingSteps = _stripLinkedStepDataList(JSON.parse(JSON.stringify(rawSteps)));
  _sanitizeStepTitles(workingSteps);
  var extractedFindings = _extractFindingsFromSteps(patternId, data.name, data.modality || 'Other', workingSteps);
  var firestoreSteps = _prepareStepsForFirestore(workingSteps);
  var findingIds = Object.keys(extractedFindings);

  return _runFirestoreWrite(function() {
    return appDb.runTransaction(function(transaction) {
      return _transactionGetFindingsByIds(transaction, uid, findingIds).then(function(existingFindings) {
        var findingMutations = _buildFindingMutations(patternId, extractedFindings, existingFindings, []);
        var payload = {
          name: data.name,
          modality: data.modality || 'Other',
          steps: firestoreSteps,
          reportConfig: data.reportConfig && typeof data.reportConfig === 'object' ? data.reportConfig : null,
          goalSeconds: goalSeconds,
          pathologyGoalSeconds: pathologyGoalSeconds,
          rvu: _normaliseRvu(data.rvu),
          rvuStudy: String(data.rvuStudy || '').trim(),
          updatedAt: _now()
        };
        payload = _sanitizeFirestoreValue(payload, false);

        // Reads are done; safe to write now (Firestore transactions require
        // every transaction.get() before any set/update/delete).
        _applyFindingMutationsToTransaction(transaction, uid, findingMutations);
        transaction.set(ref, payload);
      });
    });
  }).then(function() {
    _replaceArrayContents(rawSteps, firestoreSteps);
    return patternId;
  });
}

function updatePattern(uid, patternId, data) {
  var rawSteps = Array.isArray(data.steps) ? data.steps : [];
  var workingSteps = _stripLinkedStepDataList(JSON.parse(JSON.stringify(rawSteps)));
  _sanitizeStepTitles(workingSteps);
  var patternRef = _patternsRef(uid).doc(patternId);
  var extractedFindings = _extractFindingsFromSteps(patternId, data.name, data.modality || 'Other', workingSteps);
  var firestoreSteps = _prepareStepsForFirestore(workingSteps);

  function buildPayload(stepsForWrite) {
    var payload = {
      name: data.name,
      modality: data.modality || 'Other',
      steps: stepsForWrite,
      reportConfig: data.reportConfig && typeof data.reportConfig === 'object' ? data.reportConfig : null,
      updatedAt: _now()
    };
    if (Object.prototype.hasOwnProperty.call(data, 'goalSeconds') || Object.prototype.hasOwnProperty.call(data, 'goalMinutes')) {
      payload.goalSeconds = _normaliseGoalSeconds(data.goalSeconds, data.goalMinutes);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'pathologyGoalSeconds') || Object.prototype.hasOwnProperty.call(data, 'pathologyGoalMinutes')) {
      payload.pathologyGoalSeconds = _normaliseGoalSeconds(data.pathologyGoalSeconds, data.pathologyGoalMinutes);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'rvu')) {
      payload.rvu = _normaliseRvu(data.rvu);
      payload.rvuStudy = String(data.rvuStudy || '').trim();
    }
    return _sanitizeFirestoreValue(payload, false);
  }

  // Reading the pattern + its shared findings and writing them back happens
  // inside one transaction: if any of those documents change concurrently
  // (another tab, propagateLinkedSteps, a second save) between the read and
  // the commit, Firestore discards this attempt and retries the whole
  // function against a fresh read instead of silently overwriting.
  function runUpdate(stepsForWrite) {
    return _runFirestoreWrite(function() {
      return appDb.runTransaction(function(transaction) {
        return transaction.get(patternRef).then(function(existingDoc) {
          var existingPattern = existingDoc.exists ? _normalisePatternDoc(existingDoc.data() || {}) : { steps: [] };
          var previousFindingIds = _collectFindingIdsFromSteps(existingPattern.steps || []);
          var previousEmbeddedFindings = _extractFindingsFromSteps(patternId, data.name, data.modality || 'Other', JSON.parse(JSON.stringify(existingPattern.steps || [])));
          var nextFindingIds = Object.keys(extractedFindings || {});
          var allFindingIds = previousFindingIds.concat(nextFindingIds).filter(function(id, index, list) {
            return id && list.indexOf(id) === index;
          });

          return _transactionGetFindingsByIds(transaction, uid, allFindingIds).then(function(existingFindings) {
            var findingMutations = _buildFindingMutations(patternId, extractedFindings, existingFindings, previousFindingIds, previousEmbeddedFindings);
            var payload = buildPayload(stepsForWrite);

            _applyFindingMutationsToTransaction(transaction, uid, findingMutations);
            transaction.update(patternRef, payload);
          });
        });
      });
    });
  }

  return runUpdate(firestoreSteps).catch(function(err) {
    if (!_isFirestoreDocumentSizeError(err)) throw err;

    console.warn('Pattern document exceeded size limit; retrying save with lean embedded findings payload for pattern', patternId);
    var leanSteps = _buildLeanPatternStepsForStorage(workingSteps);
    return runUpdate(leanSteps).then(function() {
      firestoreSteps = leanSteps;
    });
  }).then(function() {
    _replaceArrayContents(rawSteps, firestoreSteps);
  });
}

function updatePatternRvu(uid, patternId, rvu, rvuStudy) {
  return _runFirestoreWrite(function() {
    return _patternsRef(uid).doc(patternId).update({
      rvu: _normaliseRvu(rvu),
      rvuStudy: String(rvuStudy || '').trim(),
      updatedAt: _now()
    });
  });
}

function updatePatternGoalSeconds(uid, patternId, goalSeconds) {
  var normalisedGoal = _normaliseGoalSeconds(goalSeconds, null);
  return _runFirestoreWrite(function() {
    return _patternsRef(uid).doc(patternId).update({
      goalSeconds: normalisedGoal,
      updatedAt: _now()
    });
  });
}

function updatePatternGoalTimes(uid, patternId, goalSeconds, pathologyGoalSeconds) {
  var normalisedGoal = _normaliseGoalSeconds(goalSeconds, null);
  var normalisedPathologyGoal = _normaliseGoalSeconds(pathologyGoalSeconds, null);
  return _runFirestoreWrite(function() {
    return _patternsRef(uid).doc(patternId).update({
      goalSeconds: normalisedGoal,
      pathologyGoalSeconds: normalisedPathologyGoal,
      updatedAt: _now()
    });
  });
}

// ── Per-step timing history ─────────────────────────────────────
// Stored as a lightweight subcollection (count + running total, not a growing list) so it never
// contributes to the pattern document's own size — some real patterns already sit near Firestore's
// 1MB document limit from embedded rich content, so this data deliberately lives elsewhere.
function _stepTimingsRef(uid, patternId) {
  return _patternsRef(uid).doc(patternId).collection('stepTimings');
}

function recordStepTiming(uid, patternId, stepId, seconds) {
  var safeSeconds = Math.round(Number(seconds));
  if (!uid || !patternId || !stepId || !Number.isFinite(safeSeconds) || safeSeconds <= 0) {
    return Promise.resolve();
  }
  return _runFirestoreWrite(function() {
    return _stepTimingsRef(uid, patternId).doc(stepId).set({
      count: firebase.firestore.FieldValue.increment(1),
      totalSeconds: firebase.firestore.FieldValue.increment(safeSeconds),
      updatedAt: _now()
    }, { merge: true });
  });
}

async function fetchStepTimings(uid, patternId) {
  if (!uid || !patternId) return {};
  var snap = await _stepTimingsRef(uid, patternId).get();
  var result = {};
  snap.forEach(function(doc) {
    var data = doc.data() || {};
    var count = Number(data.count) || 0;
    var totalSeconds = Number(data.totalSeconds) || 0;
    result[doc.id] = {
      count: count,
      totalSeconds: totalSeconds,
      avgSeconds: count > 0 ? totalSeconds / count : null
    };
  });
  return result;
}

function updatePatternReportConfig(uid, patternId, reportConfig) {
  return _runFirestoreWrite(function() {
    return _patternsRef(uid).doc(patternId).update({
      reportConfig: reportConfig && typeof reportConfig === 'object' ? reportConfig : null,
      updatedAt: _now()
    });
  });
}

function cloneRichContentForStorage(richContent) {
  return (richContent || []).map(function(chunk) {
    if (chunk && chunk.type === 'image') {
      return _buildImageChunk(chunk);
    }
    if (chunk && chunk.type === 'divider') {
      return { type: 'divider' };
    }
    if (chunk && chunk.type === 'link') {
      return {
        type: 'link',
        text: chunk.text || chunk.url || '',
        url: chunk.url || ''
      };
    }
    if (chunk && chunk.type === 'subsection') {
      return normaliseSubsectionChunk(chunk);
    }
    if (chunk && chunk.type === 'list') {
      return {
        type: 'list',
        ordered: Boolean(chunk.ordered),
        items: Array.isArray(chunk.items)
          ? chunk.items.map(function(item) {
              return {
                content: _normaliseListItemContent(item)
              };
            })
          : []
      };
    }
    return withRichTextStyle({
      type: 'text',
      text: (chunk && chunk.text) || '',
      bold: Boolean(chunk && chunk.bold),
      color: (chunk && chunk.color) || null
    }, chunk);
  });
}

function _areStepsEquivalent(a, b) {
  return JSON.stringify(a || []) === JSON.stringify(b || []);
}

function propagateLinkedSteps(uid, sourcePatternId, sourceSteps, allPatterns) {
  var linkedMap = {};
  var sourceStepMap = {};
  var sourceFindingMap = {};

  (sourceSteps || []).forEach(function(step) {
    var linkIds = _getStepLinkIds(step);
    var stepId = String((step && step.stepId) || '').trim() || _makeStepId();

    var sharedData = {
      stepTitle: stripStepTitleNumbering(step && step.stepTitle),
      isRedStep: Boolean(step && step.isRedStep),
      stepId: stepId,
      richContent: cloneRichContentForStorage(step && step.richContent),
      sections: cloneStepSectionsForStorage(step && step.sections, step && step.richContent),
      linkMeta: _normaliseLinkMeta(step && step.linkMeta),
      sectionLinks: _normaliseSectionLinks(step && step.sectionLinks)
    };

    sourceStepMap[stepId] = sharedData;

    var findings = (sharedData.sections && sharedData.sections.dontMissPathology) || [];
    findings.forEach(function(item) {
      if (!item || item.type !== 'subsection') return;
      var subsectionId = String(item.subsectionId || '').trim();
      if (!subsectionId) return;
      sourceFindingMap[subsectionId] = {
        subsectionId: subsectionId,
        title: item.title || '',
        isRedFinding: Boolean(item.isRedFinding),
        content: cloneRichContentForStorage(item.content || []),
        sourceStepId: stepId,
        sourceStepTitle: sharedData.stepTitle || ''
      };
    });

    if (!linkIds.length) return;

    linkIds.forEach(function(linkId) {
      linkedMap[linkId] = sharedData;
    });
  });

  var linkedIds = Object.keys(linkedMap);
  var sourceStepIds = Object.keys(sourceStepMap);
  var sourceFindingIds = Object.keys(sourceFindingMap);
  if (!linkedIds.length && !sourceStepIds.length && !sourceFindingIds.length) return Promise.resolve(0);

  var patternsToUpdate = [];
  (allPatterns || []).forEach(function(pattern) {
    if (!pattern || pattern.id === sourcePatternId) return;

    var steps = pattern.steps || [];
    var changed = false;
    var newSteps = steps.map(function(step) {
      var currentKey = String((step && step.linkedStepId) || '').trim();
      var stepId = String((step && step.stepId) || '').trim();
      var nextStep = Object.assign({}, step, {
        stepId: stepId || _makeStepId(),
        sectionLinks: _normaliseSectionLinks(step && step.sectionLinks)
      });

      if (currentKey && linkedMap[currentKey]) {
        var shared = linkedMap[currentKey];
        nextStep = Object.assign({}, nextStep, {
          stepTitle: shared.stepTitle,
          isRedStep: Boolean(shared.isRedStep),
          stepId: String((nextStep && nextStep.stepId) || '').trim() || shared.stepId || _makeStepId(),
          richContent: cloneRichContentForStorage(shared.richContent),
          linkedStepId: String((step && step.linkedStepId) || '').trim() || currentKey,
          linkMeta: _normaliseLinkMeta(step && step.linkMeta) || shared.linkMeta || null,
          sections: cloneStepSectionsForStorage(shared.sections, shared.richContent)
        });
      }

      var nextSections = cloneStepSectionsForStorage(nextStep.sections, nextStep.richContent || []);
      var nextSectionLinks = _normaliseSectionLinks(nextStep.sectionLinks);

      var searchPatternLink = nextSectionLinks.searchPattern;
      if (searchPatternLink && searchPatternLink.sourceStepId && sourceStepMap[searchPatternLink.sourceStepId]) {
        var sourceStep = sourceStepMap[searchPatternLink.sourceStepId];
        nextSections.searchPattern = cloneRichContentForStorage((sourceStep.sections && sourceStep.sections.searchPattern) || []);
        nextStep.richContent = cloneRichContentForStorage(nextSections.searchPattern);
      }

      var findings = cloneRichContentForStorage(nextSections.dontMissPathology || []);
      findings = findings.map(function(item) {
        if (!item || item.type !== 'subsection') return item;
        var linkMeta = _normaliseSectionLinkMeta(item.linkMeta);
        if (!linkMeta || !linkMeta.sourceSubsectionId || !sourceFindingMap[linkMeta.sourceSubsectionId]) {
          return item;
        }
        var sourceFinding = sourceFindingMap[linkMeta.sourceSubsectionId];
        return Object.assign({}, item, {
          title: sourceFinding.title || item.title,
          isRedFinding: Boolean(sourceFinding.isRedFinding),
          content: cloneRichContentForStorage(sourceFinding.content || []),
          linkMeta: Object.assign({}, linkMeta, {
            sourceStepId: sourceFinding.sourceStepId,
            sourceStepTitle: sourceFinding.sourceStepTitle,
            sourceSubsectionTitle: sourceFinding.title || linkMeta.sourceSubsectionTitle || ''
          })
        });
      });
      nextSections.dontMissPathology = findings;
      nextStep.sections = nextSections;
      nextStep.sectionLinks = nextSectionLinks;

      var sameTitle = (step.stepTitle || '') === nextStep.stepTitle;
      var sameRed = Boolean(step && step.isRedStep) === Boolean(nextStep && nextStep.isRedStep);
      var sameRich = JSON.stringify(step.richContent || []) === JSON.stringify(nextStep.richContent || []);
      var sameSections = JSON.stringify(normaliseStepSections(step.sections, step.richContent || [])) === JSON.stringify(nextStep.sections || {});
      var sameSectionLinks = JSON.stringify(_normaliseSectionLinks(step && step.sectionLinks)) === JSON.stringify(nextStep.sectionLinks || {});
      if (!sameTitle || !sameRed || !sameRich || !sameSections || !sameSectionLinks) changed = true;

      return nextStep;
    });

    if (changed && !_areStepsEquivalent(steps, newSteps)) {
      patternsToUpdate.push({ id: pattern.id, steps: newSteps });
    }
  });

  if (!patternsToUpdate.length) return Promise.resolve(0);

  var CHUNK = 400;
  function commitChunk(i) {
    if (i >= patternsToUpdate.length) return Promise.resolve();
    var chunk = patternsToUpdate.slice(i, i + CHUNK);
    var batch = appDb.batch();
    chunk.forEach(function(item) {
      batch.update(_patternsRef(uid).doc(item.id), {
        steps: item.steps,
        updatedAt: _now()
      });
    });
    return _runFirestoreWrite(function() { return batch.commit(); }).then(function() { return commitChunk(i + CHUNK); });
  }

  return commitChunk(0).then(function() { return patternsToUpdate.length; });
}

function deletePattern(uid, patternId) {
  var patternRef = _patternsRef(uid).doc(patternId);
  return _runFirestoreWrite(function() {
    return appDb.runTransaction(function(transaction) {
      return transaction.get(patternRef).then(function(existingDoc) {
        if (!existingDoc.exists) return;
        var existingPattern = _normalisePatternDoc(existingDoc.data() || {});
        var previousFindingIds = _collectFindingIdsFromSteps(existingPattern.steps || []);

        return _transactionGetFindingsByIds(transaction, uid, previousFindingIds).then(function(existingFindings) {
          var findingMutations = _buildFindingMutations(patternId, {}, existingFindings, previousFindingIds);
          _applyFindingMutationsToTransaction(transaction, uid, findingMutations);
          transaction.delete(patternRef);
        });
      });
    });
  });
}

function deleteFinding(uid, findingId) {
  var safeFindingId = String(findingId || '').trim();
  if (!uid || !safeFindingId) return Promise.resolve(0);

  var findingRef = _findingsRef(uid).doc(safeFindingId);
  return findingRef.get().then(function(findingDoc) {
    if (!findingDoc.exists) return 0;

    var finding = _normaliseFindingDoc(findingDoc.data() || {});
    var linkedPatternIds = (finding.links || []).map(function(link) {
      return String((link && link.patternId) || '').trim();
    }).filter(function(id, index, list) {
      return id && list.indexOf(id) === index;
    });

    function removeFromPattern(index, deletedCount) {
      if (index >= linkedPatternIds.length) return Promise.resolve(deletedCount);
      var patternId = linkedPatternIds[index];
      var patternRef = _patternsRef(uid).doc(patternId);
      return patternRef.get().then(function(patternDoc) {
        if (!patternDoc.exists) return removeFromPattern(index + 1, deletedCount);

        var pattern = _normalisePatternDoc(patternDoc.data() || {});
        var nextSteps = JSON.parse(JSON.stringify(pattern.steps || []));
        var changed = false;

        nextSteps.forEach(function(step) {
          var sections = normaliseStepSections(step && step.sections, step && step.richContent || []);
          var current = sections.dontMissPathology || [];
          var filtered = current.filter(function(item) {
            if (!item || item.type !== 'subsection') return true;
            return String(item.findingId || '').trim() !== safeFindingId;
          });
          if (filtered.length !== current.length) {
            sections.dontMissPathology = filtered;
            step.sections = sections;
            step.richContent = cloneRichContentForStorage(sections.searchPattern || []);
            changed = true;
          }
        });

        if (!changed) return removeFromPattern(index + 1, deletedCount);

        return updatePattern(uid, patternId, {
          name: pattern.name || 'Untitled Pattern',
          modality: pattern.modality || 'Other',
          goalSeconds: pattern.goalSeconds,
          reportConfig: pattern.reportConfig || null,
          steps: nextSteps
        }).then(function() {
          return removeFromPattern(index + 1, deletedCount + 1);
        });
      });
    }

    return removeFromPattern(0, 0).then(function(deletedCount) {
      return findingRef.get().then(function(finalDoc) {
        if (!finalDoc.exists) return deletedCount;
        var finalFinding = _normaliseFindingDoc(finalDoc.data() || {});
        if (_hasFindingStudyLinks(finalFinding.links)) return deletedCount;
        return findingRef.delete().then(function() {
          return deletedCount;
        });
      });
    });
  });
}

function upsertFinding(uid, findingId, data) {
  var safeUid = String(uid || '').trim();
  if (!safeUid) return Promise.reject(new Error('Missing user id.'));

  var safeName = String((data && data.name) || '').trim();
  if (!safeName) return Promise.reject(new Error('Finding title is required.'));

  var requestedId = String(findingId || '').trim();
  var defaultId = _makeFindingId(safeName);

  function buildPayload(existingDoc) {
    var existing = existingDoc && existingDoc.exists ? _normaliseFindingDoc(existingDoc.data() || {}) : null;
    var links = existing ? _filterFindingStudyLinks(existing.links || []) : [];
    var safeContent = cloneRichContentForStorage((data && data.content) || (existing && existing.content) || []);
    var hasRedFlag = Object.prototype.hasOwnProperty.call(data || {}, 'isRedFinding');
    var isRedFinding = hasRedFlag ? Boolean(data && data.isRedFinding) : Boolean(existing && existing.isRedFinding);

    return {
      name: safeName,
      nameKey: _normaliseFindingName(safeName),
      content: JSON.stringify(safeContent),
      isRedFinding: isRedFinding,
      modalities: _modalitiesFromFindingLinks(links),
      links: links,
      updatedAt: _now(),
      createdAt: existing && existing.createdAt ? existing.createdAt : _now()
    };
  }

  if (requestedId) {
    var requestedRef = _findingsRef(safeUid).doc(requestedId);
    return requestedRef.get().then(function(existingDoc) {
      var payload = buildPayload(existingDoc);
      payload = _sanitizeFirestoreValue(payload, false);
      return _runFirestoreWrite(function() {
        return requestedRef.set(payload, { merge: false });
      }).then(function() {
        return requestedId;
      });
    });
  }

  if (!defaultId) {
    var randomRef = _findingsRef(safeUid).doc();
    var randomId = randomRef.id;
    var randomPayload = buildPayload(null);
    randomPayload = _sanitizeFirestoreValue(randomPayload, false);
    return _runFirestoreWrite(function() {
      return randomRef.set(randomPayload, { merge: false });
    }).then(function() {
      return randomId;
    });
  }

  var candidateRef = _findingsRef(safeUid).doc(defaultId);
  return candidateRef.get().then(function(existingDoc) {
    if (!existingDoc.exists) {
      var payload = buildPayload(null);
      payload = _sanitizeFirestoreValue(payload, false);
      return _runFirestoreWrite(function() {
        return candidateRef.set(payload, { merge: false });
      }).then(function() {
        return defaultId;
      });
    }

    var suffixRef = _findingsRef(safeUid).doc();
    var suffixId = defaultId + '__' + suffixRef.id.slice(0, 6);
    var finalRef = _findingsRef(safeUid).doc(suffixId);
    var finalPayload = buildPayload(null);
    finalPayload = _sanitizeFirestoreValue(finalPayload, false);
    return _runFirestoreWrite(function() {
      return finalRef.set(finalPayload, { merge: false });
    }).then(function() {
      return suffixId;
    });
  });
}

// ── Report Templates ─────────────────────────────────────────
function _normaliseReportTemplateDoc(doc) {
  return {
    name: String((doc && doc.name) || '').trim(),
    body: String((doc && doc.body) || ''),
    rulesText: String((doc && doc.rulesText) || ''),
    patternId: String((doc && doc.patternId) || '').trim(),
    createdAt: doc && doc.createdAt ? doc.createdAt : null,
    updatedAt: doc && doc.updatedAt ? doc.updatedAt : null
  };
}

function subscribeReportTemplates(uid, patternId, callback) {
  var scopedPatternId = String(patternId || '').trim();
  if (!scopedPatternId) {
    callback([]);
    return function() {};
  }

  return _reportTemplatesRef(uid)
    .where('patternId', '==', scopedPatternId)
    .onSnapshot(function(snap) {
      var templates = snap.docs.map(function(d) {
        return Object.assign({ id: d.id }, _normaliseReportTemplateDoc(d.data() || {}));
      });
      templates.sort(function(a, b) {
        var aMs = (a && a.updatedAt && typeof a.updatedAt.toMillis === 'function') ? a.updatedAt.toMillis() : 0;
        var bMs = (b && b.updatedAt && typeof b.updatedAt.toMillis === 'function') ? b.updatedAt.toMillis() : 0;
        return bMs - aMs;
      });
      callback(templates);
    }, function(err) {
      console.error('subscribeReportTemplates error:', err);
    });
}

function subscribeAllReportTemplates(uid, callback) {
  if (!uid) { callback([]); return function() {}; }
  return _reportTemplatesRef(uid)
    .onSnapshot(function(snap) {
      var templates = snap.docs.map(function(d) {
        return Object.assign({ id: d.id }, _normaliseReportTemplateDoc(d.data() || {}));
      });
      templates.sort(function(a, b) {
        var aMs = (a && a.updatedAt && typeof a.updatedAt.toMillis === 'function') ? a.updatedAt.toMillis() : 0;
        var bMs = (b && b.updatedAt && typeof b.updatedAt.toMillis === 'function') ? b.updatedAt.toMillis() : 0;
        return bMs - aMs;
      });
      callback(templates);
    }, function(err) {
      console.error('subscribeAllReportTemplates error:', err);
    });
}

function upsertReportTemplate(uid, templateId, data) {
  var payload = {
    name: String(data && data.name || '').trim(),
    body: String(data && data.body || ''),
    rulesText: String(data && data.rulesText || ''),
    patternId: String(data && data.patternId || '').trim(),
    updatedAt: _now()
  };

  if (!payload.patternId) {
    throw new Error('Report template must be saved for a selected pattern.');
  }

  if (templateId) {
    return _runFirestoreWrite(function() {
      return _reportTemplatesRef(uid).doc(templateId).set(payload, { merge: true });
    }).then(function() {
      return templateId;
    });
  }

  payload.createdAt = _now();
  return _runFirestoreWrite(function() {
    return _reportTemplatesRef(uid).add(payload);
  }).then(function(ref) {
    return ref.id;
  });
}

function deleteReportTemplate(uid, templateId) {
  return _runFirestoreWrite(function() {
    return _reportTemplatesRef(uid).doc(templateId).delete();
  });
}

// ── Study Log ─────────────────────────────────────────────────
function subscribeStudyLog(uid, callback) {
  return _studyLogRef(uid).orderBy('timestamp', 'desc').onSnapshot(function(snap) {
    var entries = snap.docs.map(function(d) { return Object.assign({ id: d.id }, d.data()); });
    callback(entries);
  }, function(err) { console.error('subscribeStudyLog error:', err); });
}

// YYYY-MM-DD in the user's local time zone (toISOString would give the UTC date, which rolls over
// to tomorrow in the evening for anyone west of UTC).
function localDateKey(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function addStudyLogEntry(uid, data) {
  var today = localDateKey();
  return _runFirestoreWrite(function() {
    return _studyLogRef(uid).add({
      study: data.study,
      seconds: data.seconds,
      duration: data.duration,
      rvu: (data.rvu !== null && data.rvu !== undefined && data.rvu !== '') ? Number(data.rvu) : null,
      timestamp: _now(),
      date: today
    });
  }).then(function(ref) { return ref.id; });
}

function deleteStudyLogEntry(uid, logId) {
  return _runFirestoreWrite(function() {
    return _studyLogRef(uid).doc(logId).delete();
  });
}

function updateStudyLogEntry(uid, logId, data) {
  var updateData = {
    study: data.study,
    seconds: data.seconds,
    duration: data.duration,
    rvu: (data.rvu !== null && data.rvu !== undefined && data.rvu !== '') ? Number(data.rvu) : null
  };
  return _runFirestoreWrite(function() {
    return _studyLogRef(uid).doc(logId).update(updateData);
  });
}

// updates: [{ id, rvu }] — sets the RVU on many study log entries at once.
function batchUpdateStudyLogRvu(uid, updates) {
  var ref = _studyLogRef(uid);
  var CHUNK = 400;

  function nextChunk(i) {
    if (i >= updates.length) return Promise.resolve();
    var batch = appDb.batch();
    updates.slice(i, i + CHUNK).forEach(function(u) {
      batch.update(ref.doc(u.id), { rvu: _normaliseRvu(u.rvu) });
    });
    return _runFirestoreWrite(function() { return batch.commit(); }).then(function() {
      return nextChunk(i + CHUNK);
    });
  }
  return nextChunk(0);
}

// ── Batch imports ─────────────────────────────────────────────
function batchImportPatterns(uid, patterns, onProgress) {
  var ref = _patternsRef(uid);
  var CHUNK = 400;
  var done = 0;

  function nextChunk(i) {
    if (i >= patterns.length) return Promise.resolve();
    var chunk = patterns.slice(i, i + CHUNK);
    var batch = appDb.batch();
    chunk.forEach(function(p) {
      var docRef = ref.doc();
      batch.set(docRef, {
        name: p.name,
        modality: p.modality || 'Other',
        steps: p.steps || [],
        goalSeconds: _normaliseGoalSeconds(p.goalSeconds, p.goalMinutes),
        pathologyGoalSeconds: _normaliseGoalSeconds(p.pathologyGoalSeconds, p.pathologyGoalMinutes),
        updatedAt: firebase.firestore.Timestamp.now()
      });
    });
    return _runFirestoreWrite(function() { return batch.commit(); }).then(function() {
      done += chunk.length;
      if (onProgress) onProgress(done, patterns.length);
      return nextChunk(i + CHUNK);
    });
  }
  return nextChunk(0);
}

function batchImportStudyLog(uid, rows, onProgress) {
  var ref = _studyLogRef(uid);
  var CHUNK = 400;
  var done = 0;

  function nextChunk(i) {
    if (i >= rows.length) return Promise.resolve();
    var chunk = rows.slice(i, i + CHUNK);
    var batch = appDb.batch();
    chunk.forEach(function(row) {
      var docRef = ref.doc();
      var ts;
      try { ts = firebase.firestore.Timestamp.fromDate(new Date(row.timestamp)); }
      catch (e) { ts = firebase.firestore.Timestamp.now(); }
      batch.set(docRef, {
        study: row.study || '',
        seconds: Number(row.seconds) || 0,
        duration: row.duration || '',
        rvu: (row.rvu !== '' && row.rvu != null) ? Number(row.rvu) : null,
        date: row.date || '',
        timestamp: ts
      });
    });
    return _runFirestoreWrite(function() { return batch.commit(); }).then(function() {
      done += chunk.length;
      if (onProgress) onProgress(done, rows.length);
      return nextChunk(i + CHUNK);
    });
  }
  return nextChunk(0);
}
