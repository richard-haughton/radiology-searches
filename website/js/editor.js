// editor.js — plain script, no modules. Depends on db.js and app.js globals.

// ── State ────────────────────────────────────────────────────
var editorUid = null;
var editingPatternId = null;
var editorSteps = [];
var activeStepIndex = null;
var _allPatternsRef = [];
var _linkStepIndexByStepId = {};
var _linkStepIndexByLegacyKey = {};
var _linkStepIndexByPattern = {};
var _linkDuplicateCounts = {};
var _stepAiUndoSnapshot = null;
var _activeRichEditor = null;
var _draggingStepIndex = null;
var _contentLinkContext = null;
var CONTENT_LINK_CREATE_NEW_FINDING_VALUE = '__create_new_from_current__';
var activeStepSectionKey = 'dontMissPathology';
var _stepAiTargetType = 'searchPattern';
var _stepAiTargetFindingId = '';
var _stepAiNewFindingTitleDraft = '';
var EDITOR_STEP_SECTION_ORDER = ['searchPattern', 'dontMissPathology'];
var EDITOR_STEP_SECTION_LABELS = {
  dontMissPathology: 'Findings',
  searchPattern: 'Search Pattern'
};
var EDITOR_SUBSECTION_SECTION_KEYS = ['dontMissPathology'];

function makeStepId() {
  if (window.crypto && window.crypto.randomUUID) {
    return 'step_' + window.crypto.randomUUID().replace(/-/g, '');
  }
  return 'step_' + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function makeSubsectionId() {
  if (window.crypto && window.crypto.randomUUID) {
    return 'sub_' + window.crypto.randomUUID().replace(/-/g, '');
  }
  return 'sub_' + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function ensureStepId(step) {
  if (!step) return '';
  var current = String(step.stepId || '').trim();
  if (current) return current;
  step.stepId = makeStepId();
  return step.stepId;
}

function getLegacyStepLinkKey(step) {
  if (!step) return '';
  return String(step.linkedStepId || '').trim();
}

function cloneStepSnapshot(step) {
  var safeStep = step || {};
  var fallback = normaliseRichContent(safeStep.richContent || safeStep.rich_content || []);
  var sections = normaliseStepSectionsForEditor(safeStep.sections, fallback);
  return {
    stepTitle: getDisplayTitleWithoutLeadingNumbering(safeStep.stepTitle || ''),
    isRedStep: Boolean(safeStep.isRedStep || safeStep.is_red_step || safeStep.stepColorRed),
    stepId: String(safeStep.stepId || '').trim() || makeStepId(),
    linkedStepId: String(safeStep.linkedStepId || '').trim(),
    sectionLinks: normaliseSectionLinksMeta(safeStep.sectionLinks),
    richContent: normaliseRichContent(fallback),
    sections: JSON.parse(JSON.stringify(sections))
  };
}

function normaliseSectionLinkMeta(raw) {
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

function normaliseSectionLinksMeta(raw) {
  var out = {};
  if (!raw || typeof raw !== 'object') return out;
  if (raw.searchPattern) {
    var link = normaliseSectionLinkMeta(raw.searchPattern);
    if (link && link.sourceStepId) out.searchPattern = link;
  }
  return out;
}

function rebuildEditorLinkIndex() {
  _linkStepIndexByStepId = {};
  _linkStepIndexByLegacyKey = {};
  _linkStepIndexByPattern = {};
  _linkDuplicateCounts = {};

  (_allPatternsRef || []).forEach(function(pattern) {
    var patternId = String((pattern && pattern.id) || '');
    _linkStepIndexByPattern[patternId] = [];
    var steps = (pattern && pattern.steps) || [];

    steps.forEach(function(step, idx) {
      var stepClone = cloneStepSnapshot(step);
      var stepId = String(stepClone.stepId || '').trim();
      var legacyKey = getLegacyStepLinkKey(stepClone);
      var entry = {
        patternId: patternId,
        patternName: (pattern && pattern.name) || 'Untitled Pattern',
        stepIndex: idx,
        stepId: stepClone.stepId,
        stepTitle: stepClone.stepTitle || ('Step ' + (idx + 1)),
        isRedStep: Boolean(stepClone.isRedStep),
        linkedStepId: String(stepClone.linkedStepId || '').trim(),
        sectionLinks: normaliseSectionLinksMeta(stepClone.sectionLinks),
        richContent: normaliseRichContent(stepClone.richContent || []),
        sections: normaliseStepSectionsForEditor(stepClone.sections, stepClone.richContent || [])
      };

      _linkStepIndexByPattern[patternId].push(entry);

      if (stepId) {
        if (!_linkStepIndexByStepId[stepId]) {
          _linkStepIndexByStepId[stepId] = entry;
          _linkDuplicateCounts[stepId] = 1;
        } else {
          _linkDuplicateCounts[stepId] = (_linkDuplicateCounts[stepId] || 1) + 1;
        }
      }

      if (legacyKey) {
        if (!_linkStepIndexByLegacyKey[legacyKey]) {
          _linkStepIndexByLegacyKey[legacyKey] = entry;
          _linkDuplicateCounts[legacyKey] = 1;
        } else {
          _linkDuplicateCounts[legacyKey] = (_linkDuplicateCounts[legacyKey] || 1) + 1;
        }
      }
    });
  });
}

function findSourceEntryForLinkedId(linkedId) {
  var key = String(linkedId || '').trim();
  if (!key) return null;
  if (_linkStepIndexByStepId[key]) return _linkStepIndexByStepId[key];
  if (_linkStepIndexByLegacyKey[key]) return _linkStepIndexByLegacyKey[key];
  return null;
}

function setAllPatternsRef(patterns) {
  _allPatternsRef = patterns;
  rebuildEditorLinkIndex();
}

function ensureSubsectionMetadata(content) {
  var chunks = normaliseRichContent(content || []);
  return chunks.map(function(chunk) {
    if (!chunk || chunk.type !== 'subsection') return chunk;
    return Object.assign({}, chunk, {
      subsectionId: String(chunk.subsectionId || '').trim() || makeSubsectionId(),
      linkMeta: normaliseSectionLinkMeta(chunk.linkMeta)
    });
  });
}

function findSourceSubsectionById(sourceEntry, subsectionId) {
  if (!sourceEntry || !subsectionId) return null;
  var sections = normaliseStepSectionsForEditor(sourceEntry.sections, sourceEntry.richContent || []);
  var findings = ensureSubsectionMetadata(sections.dontMissPathology || []);
  for (var i = 0; i < findings.length; i++) {
    var item = findings[i];
    if (item.type !== 'subsection') continue;
    if (String(item.subsectionId || '').trim() === String(subsectionId).trim()) {
      return item;
    }
  }
  return null;
}

function resolveSectionLinksForEditor(step) {
  var resolved = cloneStepSnapshot(step);
  resolved.sectionLinks = {};
  resolved.linkMeta = null;
  resolved.linkedStepId = '';
  resolved.sections = normaliseStepSectionsForEditor(resolved.sections, resolved.richContent || []);

  var findings = ensureSubsectionMetadata(resolved.sections.dontMissPathology || []);
  resolved.sections.dontMissPathology = findings.map(function(item) {
    if (!item || item.type !== 'subsection') return item;
    return Object.assign({}, item, {
      linkMeta: null
    });
  });

  return resolved;
}

function resolveLinkedStepForEditor(step) {
  if (!step) return step;
  return resolveSectionLinksForEditor(step);
}

function findLinkedStepDataForEditor(linkedStepId) {
  var entry = findSourceEntryForLinkedId(linkedStepId);
  if (!entry) return null;
  return {
    stepTitle: entry.stepTitle || '',
    isRedStep: Boolean(entry.isRedStep),
    richContent: normaliseRichContent(entry.richContent || []),
    sections: normaliseStepSectionsForEditor(entry.sections, entry.richContent || [])
  };
}

function getActiveStepSourceOptions() {
  if (activeStepIndex === null) return [];
  return (_allPatternsRef || []).reduce(function(out, pattern) {
    if (!pattern || !pattern.id) return out;
    if (editingPatternId && String(pattern.id) === String(editingPatternId)) return out;
    var steps = _linkStepIndexByPattern[String(pattern.id)] || [];
    steps.forEach(function(entry) {
      out.push(entry);
    });
    return out;
  }, []);
}

function getLinkStatusForStep(step) {
  if (!step) return { tone: 'muted', text: 'No link set for this step.' };
  if (step.linkMeta && step.linkMeta.mode === 'snapshot') {
    var fromLabel = (step.linkMeta.sourcePatternName || 'shared token') + ' / ' + (step.linkMeta.sourceStepTitle || 'Snapshot step');
    return { tone: 'warn', text: 'Snapshot link from ' + fromLabel + '. This does not auto-sync.' };
  }

  var key = String(step.linkedStepId || '').trim();
  if (!key) return { tone: 'muted', text: 'No link set for this step.' };

  var source = findSourceEntryForLinkedId(key);
  if (!source) return { tone: 'error', text: 'Linked source not found. Choose another step to relink.' };

  var duplicateCount = _linkDuplicateCounts[key] || 1;
  var duplicateMsg = duplicateCount > 1 ? ' Warning: multiple sources share this ID.' : '';
  return {
    tone: duplicateCount > 1 ? 'warn' : 'ok',
    text: 'Live link to ' + source.patternName + ' / ' + source.stepTitle + '.' + duplicateMsg
  };
}

function getCurrentStepLinkedSourceLabel(step) {
  if (!step) return 'No link set.';
  if (step.linkMeta && step.linkMeta.mode === 'snapshot') {
    var fromLabel = (step.linkMeta.sourcePatternName || 'shared token') + ' / ' + (step.linkMeta.sourceStepTitle || 'Snapshot step');
    return 'Snapshot: ' + fromLabel;
  }
  var linkedId = String(step.linkedStepId || '').trim();
  if (!linkedId) return 'No link set.';
  var source = findSourceEntryForLinkedId(step.linkedStepId || '');
  if (!source) return 'Linked source not found.';
  return source.patternName + ' / ' + source.stepTitle;
}

// ── Open editor ──────────────────────────────────────────────
function openEditor(uid, patternId, preferredStepIndex) {
  editorUid = uid;
  editingPatternId = patternId;
  activeStepIndex = null;
  activeStepSectionKey = 'dontMissPathology';
  _stepAiUndoSnapshot = null;

  const overlay = document.getElementById('modal-editor');
  const titleEl = document.getElementById('modal-editor-title');

  if (patternId) {
    // Editing existing: pull data from the patterns cache (passed by patterns.js)
    const pattern = _allPatternsRef.find(p => p.id === patternId);
    if (!pattern) { showToast('Pattern not found.', true); return; }
    titleEl.textContent = 'Edit Pattern';
    document.getElementById('editor-pattern-name').value = pattern.name || '';
    document.getElementById('editor-modality').value = pattern.modality || 'Other';
    populateEditorRvuFields(pattern);
    editorSteps = JSON.parse(JSON.stringify(pattern.steps || []))
      .map(step => ({
        stepTitle: step.stepTitle || '',
        isRedStep: Boolean(step.isRedStep || step.is_red_step || step.stepColorRed),
        stepId: ensureStepId(step),
        linkedStepId: step.linkedStepId || '',
        linkMeta: step.linkMeta || null,
        sectionLinks: normaliseSectionLinksMeta(step.sectionLinks),
        richContent: normaliseRichContent(step.richContent || step.rich_content || []),
        sections: normaliseStepSectionsForEditor(step.sections, step.richContent || step.rich_content || [])
      }));

    if (editorSteps.length) {
      const targetIdx = typeof preferredStepIndex === 'number' ? preferredStepIndex : 0;
      activeStepIndex = Math.max(0, Math.min(targetIdx, editorSteps.length - 1));
      editorSteps[activeStepIndex] = resolveLinkedStepForEditor(editorSteps[activeStepIndex]);
    }
  } else {
    // New pattern
    titleEl.textContent = 'New Pattern';
    document.getElementById('editor-pattern-name').value = '';
    document.getElementById('editor-modality').value = 'CT';
    populateEditorRvuFields(null);
    editorSteps = [];
  }

  updateEditorDeleteButtonState();

  renderCreateAiPanel();
  renderStepList();
  renderStepEditPanel();
  overlay.style.display = '';

  // Focus name field
  setTimeout(() => document.getElementById('editor-pattern-name').focus(), 50);
}

// Default RVU fields: the saved study (if any) is preselected; picking a study fills the RVU.
function populateEditorRvuFields(pattern) {
  const rvuInput = document.getElementById('editor-rvu-input');
  const hasDefault = pattern && pattern.rvu !== null && pattern.rvu !== undefined;
  rvuInput.value = hasDefault ? pattern.rvu : '';

  // Clone to clear listeners from the previous open
  const oldSelect = document.getElementById('editor-rvu-study-select');
  const select = oldSelect.cloneNode(false);
  oldSelect.parentNode.replaceChild(select, oldSelect);

  RVUsData.populateSelect(select).then(() => {
    if (hasDefault) {
      const idx = RVUsData.findIndexByLabel(pattern.rvuStudy, pattern.rvu);
      if (idx !== -1) select.value = idx;
    }
    select.addEventListener('change', () => {
      const entry = RVUsData.getEntry(Number(select.value));
      rvuInput.value = entry ? entry.rvu : '';
    });
  });
}

function readEditorRvuFields() {
  const rvuRaw = document.getElementById('editor-rvu-input').value.trim();
  const select = document.getElementById('editor-rvu-study-select');
  const entry = select.value !== '' ? RVUsData.getEntry(Number(select.value)) : null;
  return {
    rvu: rvuRaw !== '' ? Number(rvuRaw) : null,
    rvuStudy: rvuRaw !== '' && entry ? RVUsData.labelFor(entry) : ''
  };
}

// ── Init (called once from app.js) ──────────────────────────
function initEditor() {
  document.getElementById('btn-editor-close').addEventListener('click', closeEditor);
  document.getElementById('btn-editor-cancel').addEventListener('click', closeEditor);
  document.getElementById('btn-editor-delete').addEventListener('click', deleteEditingPattern);
  document.getElementById('modal-editor').addEventListener('click', e => {
    // Don't close on card click, only background
    if (e.target === document.getElementById('modal-editor')) closeEditor();
  });

  document.getElementById('btn-editor-save').addEventListener('click', savePattern);
  document.getElementById('btn-add-step').addEventListener('click', addStep);

  // ── Step-list resize handle ──────────────────────────────────
  (function() {
    const resizer  = document.getElementById('step-list-resizer');
    const panel    = document.getElementById('step-list-panel');
    const STORAGE_KEY = 'editor-step-list-width';
    let startX, startWidth;

    const saved = parseInt(localStorage.getItem(STORAGE_KEY), 10);
    if (saved && saved >= 140) panel.style.width = saved + 'px';

    resizer.addEventListener('mousedown', function(e) {
      e.preventDefault();
      startX     = e.clientX;
      startWidth = panel.offsetWidth;
      resizer.classList.add('resizing');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup',   onMouseUp);
    });

    function onMouseMove(e) {
      const newWidth = Math.max(140, startWidth + (e.clientX - startX));
      panel.style.width = newWidth + 'px';
    }
    function onMouseUp() {
      resizer.classList.remove('resizing');
      localStorage.setItem(STORAGE_KEY, parseInt(panel.style.width, 10));
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup',   onMouseUp);
    }
  })();

  var linkModal = document.getElementById('modal-content-link');
  var closeBtn = document.getElementById('btn-content-link-close');
  var cancelBtn = document.getElementById('btn-content-link-cancel');
  var applyBtn = document.getElementById('btn-content-link-apply');
  var unlinkBtn = document.getElementById('btn-content-link-unlink');
  var patternSelect = document.getElementById('content-link-pattern-select');
  var stepSelect = document.getElementById('content-link-step-select');

  if (closeBtn) closeBtn.addEventListener('click', closeContentLinkModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeContentLinkModal);
  if (applyBtn) applyBtn.addEventListener('click', applyContentLinkFromModal);
  if (unlinkBtn) unlinkBtn.addEventListener('click', unlinkContentLinkFromModal);
  if (patternSelect) patternSelect.addEventListener('change', populateContentLinkStepSelect);
  if (stepSelect) stepSelect.addEventListener('change', populateContentLinkFindingSelect);

  if (linkModal) {
    linkModal.addEventListener('click', function(e) {
      if (e.target === linkModal) closeContentLinkModal();
    });
  }
}

function closeEditor() {
  document.getElementById('modal-editor').style.display = 'none';
  editorSteps = [];
  activeStepIndex = null;
  editingPatternId = null;
  activeStepSectionKey = 'dontMissPathology';
  _stepAiTargetType = 'searchPattern';
  _stepAiTargetFindingId = '';
  _stepAiNewFindingTitleDraft = '';
  _stepAiUndoSnapshot = null;
  _contentLinkContext = null;
  updateEditorDeleteButtonState();
}

function updateEditorDeleteButtonState() {
  const btn = document.getElementById('btn-editor-delete');
  if (!btn) return;
  const hasExistingPattern = Boolean(editingPatternId);
  btn.style.display = hasExistingPattern ? '' : 'none';
  btn.disabled = !hasExistingPattern;
}

async function deleteEditingPattern() {
  if (!editorUid || !editingPatternId) return;

  const pattern = (_allPatternsRef || []).find(function(item) {
    return item && String(item.id || '') === String(editingPatternId);
  });
  const patternName = pattern && pattern.name ? pattern.name : 'this pattern';
  const ok = await showConfirm('Delete Pattern', 'Delete "' + patternName + '"? This cannot be undone.');
  if (!ok) return;

  const deleteBtn = document.getElementById('btn-editor-delete');
  const saveBtn = document.getElementById('btn-editor-save');
  if (deleteBtn) deleteBtn.disabled = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    await deletePattern(editorUid, editingPatternId);
    showToast('Pattern deleted.');
    closeEditor();
  } catch (err) {
    console.error(err);
    showToast('Failed to delete pattern.', true);
  } finally {
    updateEditorDeleteButtonState();
    if (saveBtn) saveBtn.disabled = false;
  }
}

function normaliseStepSectionsForEditor(sections, fallbackRichContent) {
  if (typeof normaliseStepSections === 'function') {
    return normaliseStepSections(sections, normaliseRichContent(fallbackRichContent || []));
  }

  var out = {
    dontMissPathology: [],
    searchPattern: []
  };

  EDITOR_STEP_SECTION_ORDER.forEach(function(key) {
    out[key] = normaliseRichContent((sections && sections[key]) || []);
  });

  var fallback = normaliseRichContent(fallbackRichContent || []);
  if (!out.searchPattern.length && fallback.length) {
    out.searchPattern = fallback;
  }

  // Migrate old section format to subsections within dontMissPathology
  if (sections) {
    var legacySections = [];
    var measurementContent = normaliseRichContent((sections.measurements) || []);
    var hyperlinkContent = normaliseRichContent((sections.hyperlinks) || []);
    var imageContent = normaliseRichContent((sections.images) || []);

    if (measurementContent && measurementContent.length) {
      legacySections.push({
        type: 'subsection',
        title: 'Findings Section ' + (legacySections.length + 1),
        content: measurementContent
      });
    }
    if (hyperlinkContent && hyperlinkContent.length) {
      legacySections.push({
        type: 'subsection',
        title: 'Findings Section ' + (legacySections.length + 1),
        content: hyperlinkContent
      });
    }
    if (imageContent && imageContent.length) {
      legacySections.push({
        type: 'subsection',
        title: 'Findings Section ' + (legacySections.length + 1),
        content: imageContent
      });
    }

    if (legacySections.length && out.dontMissPathology && out.dontMissPathology.length) {
      out.dontMissPathology = out.dontMissPathology.concat(legacySections);
    } else if (legacySections.length) {
      out.dontMissPathology = legacySections;
    }
  }

  return out;
}

function getCurrentEditorSectionContent(step) {
  if (!step) return [];
  if (!step.sections) {
    step.sections = normaliseStepSectionsForEditor(null, step.richContent || []);
  }
  if (!step.sectionLinks || typeof step.sectionLinks !== 'object') {
    step.sectionLinks = {};
  }
  var content = step.sections[activeStepSectionKey] || [];
  if (isSubsectionSectionKey(activeStepSectionKey)) {
    var withMeta = ensureSubsectionMetadata(content);
    step.sections[activeStepSectionKey] = withMeta;
    return withMeta;
  }
  return content;
}

function setCurrentEditorSectionContent(step, richContent) {
  if (!step) return;
  if (!step.sections) {
    step.sections = normaliseStepSectionsForEditor(null, step.richContent || []);
  }
  step.sections[activeStepSectionKey] = isSubsectionSectionKey(activeStepSectionKey)
    ? ensureSubsectionMetadata(richContent)
    : richContent;
  // Keep legacy field in sync with Search Pattern section for compatibility.
  step.richContent = (step.sections.searchPattern || []).slice();
}

function setActiveStepSection(key) {
  if (EDITOR_STEP_SECTION_ORDER.indexOf(key) === -1) return;
  saveActiveStepToState();
  activeStepSectionKey = key;
  renderStepEditPanel();
}

function isSubsectionSectionKey(key) {
  return EDITOR_SUBSECTION_SECTION_KEYS.indexOf(key) !== -1;
}

function renderCreateAiPanel() {
  const panel = document.getElementById('editor-ai-create-panel');
  if (!panel) return;

  if (editingPatternId) {
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  panel.style.display = '';

  const sourceOptions = _allPatternsRef
    .map(p => `<option value="${escapeHtml(String(p.id || ''))}">${escapeHtml(p.name || 'Untitled Pattern')}</option>`)
    .join('');

  panel.innerHTML = `
    <div class="editor-ai-grid">
      <label class="form-label">AI Source Patterns (multi-select)
        <select id="editor-ai-source-patterns" class="form-input editor-ai-list" multiple>
          ${sourceOptions}
        </select>
      </label>

      <label class="form-label">Tone
        <select id="editor-ai-tone" class="form-input">
          <option value="concise">Concise</option>
          <option value="teaching">Teaching</option>
          <option value="resident-friendly">Resident-Friendly</option>
        </select>
      </label>
    </div>

    <label class="form-label">AI Generation Prompt
      <textarea id="editor-ai-prompt" class="form-input" rows="3" placeholder="Describe what should be generated or emphasized."></textarea>
    </label>

    <div class="editor-ai-actions">
      <button type="button" class="btn btn-accent btn-sm" id="btn-ai-generate-pattern">Generate Pattern With AI</button>
    </div>
  `;

  document.getElementById('btn-ai-generate-pattern').addEventListener('click', handleAiGeneratePattern);
}

function getSelectedSourcePatternsForAi() {
  const select = document.getElementById('editor-ai-source-patterns');
  if (!select) return [];

  const selectedIds = Array.from(select.selectedOptions || []).map(o => o.value);
  if (!selectedIds.length) return [];

  return _allPatternsRef
    .filter(pattern => selectedIds.includes(String(pattern.id || '')))
    .map(serializePatternForAi);
}

function serializePatternForAi(pattern) {
  const steps = (pattern.steps || []).map(step => ({
    stepTitle: step.stepTitle || '',
    content: richContentToPlainText(step.richContent || step.rich_content || [])
  }));

  return {
    id: pattern.id || '',
    name: pattern.name || '',
    modality: pattern.modality || 'Other',
    steps
  };
}

async function handleAiGeneratePattern() {
  const provider = typeof getSelectedAiProvider === 'function' ? getSelectedAiProvider() : 'openai';
  const model = typeof getSelectedAiModel === 'function' ? getSelectedAiModel() : '';

  if (typeof isAiProviderConfigured === 'function' && !isAiProviderConfigured(provider)) {
    showToast('AI service is not configured yet. Ask an admin to configure backend AI in Firebase.', true);
    return;
  }

  const sourcePatterns = getSelectedSourcePatternsForAi();
  if (!sourcePatterns.length) {
    showToast('Select at least one source pattern for AI generation.', true);
    return;
  }

  const tonePreset = (document.getElementById('editor-ai-tone') || {}).value || 'concise';
  const taskPrompt = ((document.getElementById('editor-ai-prompt') || {}).value || '').trim();
  const btn = document.getElementById('btn-ai-generate-pattern');

  btn.disabled = true;
  btn.textContent = 'Generating...';

  try {
    const response = await generatePatternFromAi({
      provider,
      model,
      tonePreset,
      taskPrompt,
      sourcePatterns
    });

    const pattern = response && response.pattern ? response.pattern : null;
    if (!pattern || !Array.isArray(pattern.steps) || !pattern.steps.length) {
      throw new Error('AI did not return a usable pattern.');
    }

    const nextSteps = pattern.steps.map(step => ({
      stepTitle: (step && step.stepTitle) || '',
      isRedStep: false,
      linkedStepId: '',
      richContent: plainTextToRichContent((step && step.content) || ''),
      sections: normaliseStepSectionsForEditor(null, plainTextToRichContent((step && step.content) || ''))
    }));

    document.getElementById('editor-pattern-name').value = pattern.name || 'AI Generated Pattern';
    document.getElementById('editor-modality').value = pattern.modality || 'Other';

    editorSteps = nextSteps;
    activeStepIndex = editorSteps.length ? 0 : null;
    renderStepList();
    renderStepEditPanel();
    showToast('AI pattern generated. Review and save when ready.');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Failed to generate pattern with AI.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Pattern With AI';
  }
}

// ── Step list rendering ──────────────────────────────────────
function renderStepList() {
  const list = document.getElementById('editor-step-list');
  list.innerHTML = '';

  function clearDragOverState() {
    Array.from(list.querySelectorAll('.editor-step-item')).forEach(function(item) {
      item.classList.remove('drag-over-before');
      item.classList.remove('drag-over-after');
      item.classList.remove('is-dragging');
    });
  }

  editorSteps.forEach((step, i) => {
    const li = document.createElement('li');
    li.className = 'editor-step-item' + (i === activeStepIndex ? ' active' : '');
    li.dataset.index = i;
    li.draggable = true;

    const hasLiveLink = Boolean(String(step.linkedStepId || '').trim());
    const isSnapshot = Boolean(step.linkMeta && step.linkMeta.mode === 'snapshot');
    const hasSearchPatternLink = Boolean(
      step && step.sectionLinks && step.sectionLinks.searchPattern && String(step.sectionLinks.searchPattern.sourceStepId || '').trim()
    );
    const findings = normaliseStepSectionsForEditor(step && step.sections, step && step.richContent || []).dontMissPathology || [];
    const linkedFindingCount = findings.filter(function(item) {
      return item && item.type === 'subsection' && item.linkMeta && String(item.linkMeta.sourceSubsectionId || '').trim();
    }).length;
    const linkedBadge = isSnapshot
      ? ' <span class="step-linked-badge snapshot">[Snapshot]</span>'
      : (
          hasLiveLink
            ? ' <span class="step-linked-badge">[Linked]</span>'
            : (
                (hasSearchPatternLink || linkedFindingCount)
                  ? ' <span class="step-linked-badge">[Section Linked]</span>'
                  : ''
              )
        );
    const displayTitle = getDisplayTitleWithoutLeadingNumbering(step.stepTitle || '') || 'Untitled step';
    li.innerHTML = `
      <span class="step-drag-handle" title="Drag to reorder" aria-hidden="true">&#x2630;</span>
      <span class="step-item-num">${i + 1}.</span>
      <span class="step-item-title">${escapeHtml(displayTitle)}${linkedBadge}</span>
      <button class="step-item-del" aria-label="Delete step" data-idx="${i}">&#x2715;</button>
    `;

    li.addEventListener('click', (e) => {
      if (e.target.classList.contains('step-item-del')) {
        deleteStep(parseInt(e.target.dataset.idx));
      } else {
        selectStep(i);
      }
    });

    li.addEventListener('dragstart', (e) => {
      _draggingStepIndex = i;
      saveActiveStepToState();
      li.classList.add('is-dragging');
      startDragAutoScroll(list);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(i));
      }
    });

    li.addEventListener('dragover', (e) => {
      if (_draggingStepIndex === null || _draggingStepIndex === i) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

      const rect = li.getBoundingClientRect();
      const before = (e.clientY - rect.top) < (rect.height / 2);
      li.classList.toggle('drag-over-before', before);
      li.classList.toggle('drag-over-after', !before);
    });

    li.addEventListener('dragleave', () => {
      li.classList.remove('drag-over-before');
      li.classList.remove('drag-over-after');
    });

    li.addEventListener('drop', (e) => {
      if (_draggingStepIndex === null) return;
      e.preventDefault();

      const rect = li.getBoundingClientRect();
      const before = (e.clientY - rect.top) < (rect.height / 2);
      let targetIdx = before ? i : (i + 1);
      if (_draggingStepIndex < targetIdx) targetIdx -= 1;

      clearDragOverState();
      moveStepToIndex(_draggingStepIndex, targetIdx);
    });

    li.addEventListener('dragend', () => {
      _draggingStepIndex = null;
      clearDragOverState();
    });

    list.appendChild(li);
  });

  list.ondragover = function(e) {
    if (_draggingStepIndex === null) return;
    if (e.target === list) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    }
  };

  list.ondrop = function(e) {
    if (_draggingStepIndex === null) return;
    if (e.target === list) {
      e.preventDefault();
      clearDragOverState();
      moveStepToIndex(_draggingStepIndex, editorSteps.length - 1);
    }
  };
}

function addStep() {
  // Save current step first
  saveActiveStepToState();

  editorSteps.push({
    stepTitle: '',
    isRedStep: false,
    stepId: makeStepId(),
    richContent: [{ type: 'text', text: '', bold: false, color: null }],
    linkedStepId: '',
    sectionLinks: {},
    linkMeta: null,
    sections: normaliseStepSectionsForEditor(null, [{ type: 'text', text: '', bold: false, color: null }])
  });
  activeStepIndex = editorSteps.length - 1;
  activeStepSectionKey = 'dontMissPathology';
  renderStepList();
  renderStepEditPanel();
  // scroll step list to bottom
  const list = document.getElementById('editor-step-list');
  list.scrollTop = list.scrollHeight;
}

function deleteStep(idx) {
  editorSteps.splice(idx, 1);
  if (activeStepIndex >= editorSteps.length) {
    activeStepIndex = editorSteps.length - 1;
  }
  if (editorSteps.length === 0) activeStepIndex = null;
  renderStepList();
  renderStepEditPanel();
}

function selectStep(idx) {
  saveActiveStepToState();
  if (editorSteps[idx]) {
    editorSteps[idx] = resolveLinkedStepForEditor(editorSteps[idx]);
  }
  activeStepIndex = idx;
  activeStepSectionKey = 'dontMissPathology';
  renderStepList();
  renderStepEditPanel();
}

// ── Step edit panel ──────────────────────────────────────────
function renderStepEditPanel() {
  const panel = document.getElementById('step-edit-panel');

  if (activeStepIndex === null || !editorSteps[activeStepIndex]) {
    panel.innerHTML = '<p class="step-edit-empty">Select a step to edit, or add a new step.</p>';
    return;
  }

  const step = editorSteps[activeStepIndex];
  ensureStepId(step);

  panel.innerHTML = `
    <label class="form-label">Step Title
      <input id="step-title-input" type="text" class="form-input" value="${escapeHtml(step.stepTitle || '')}" placeholder="e.g. Aorta">
    </label>

    <label class="step-red-checkbox-row" for="step-red-checkbox">
      <input id="step-red-checkbox" type="checkbox" ${step.isRedStep ? 'checked' : ''}>
      <span>Change color of this step to red in main search pattern display</span>
    </label>

    <div class="section-link-inline">
      <button type="button" class="btn btn-ghost btn-sm" id="btn-link-entire-step">Link Entire Step...</button>
      <span class="section-link-current" id="entire-step-link-current">${escapeHtml(getCurrentStepLinkedSourceLabel(step))}</span>
    </div>

    <div class="form-label">
      <span>Section Content</span>
      <div class="step-section-tabs" id="step-section-tabs">
        ${EDITOR_STEP_SECTION_ORDER.map(key => `
          <button
            type="button"
            class="step-section-tab ${key === activeStepSectionKey ? 'active' : ''}"
            data-section-key="${key}"
          >${EDITOR_STEP_SECTION_LABELS[key] || key}</button>
        `).join('')}
      </div>
      ${isSubsectionSectionKey(activeStepSectionKey) ? `
      <div class="subsection-manager">
        <p class="section-link-help">Use Include in Other Search Pattern to reuse a finding in another study while keeping it shared.</p>
        <div id="subsection-rows" class="subsection-rows"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-add-subsection-row">+ Add Findings Section</button>
      </div>
      ` : `
      <div>
        <div class="section-link-inline">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-link-search-pattern">Link Search Pattern...</button>
          <span class="section-link-current" id="search-pattern-link-current"></span>
        </div>
        <div class="rich-toolbar">
          <button type="button" class="rich-tool" id="tool-bold" title="Bold (Ctrl+B)"><b>B</b></button>
          <button type="button" class="rich-tool rich-tool-red" id="tool-red" title="Red text">A</button>
          <button type="button" class="rich-tool rich-tool-green" id="tool-green" title="Green text">A</button>
          <button type="button" class="rich-tool rich-tool-blue" id="tool-blue" title="Blue text">A</button>
          <button type="button" class="rich-tool rich-tool-white" id="tool-white" title="White text">A</button>
          <button type="button" class="rich-tool" id="tool-size-down" title="Smaller text">A<small>&minus;</small></button>
          <button type="button" class="rich-tool" id="tool-size-up" title="Larger text">A<small>+</small></button>
          <button type="button" class="rich-tool" id="tool-align-left" title="Align left"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M2 6.5h8M2 10h12M2 13.5h8"/></svg></button>
          <button type="button" class="rich-tool" id="tool-align-center" title="Center"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M4 6.5h8M2 10h12M4 13.5h8"/></svg></button>
          <button type="button" class="rich-tool" id="tool-align-right" title="Align right"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M6 6.5h8M2 10h12M6 13.5h8"/></svg></button>
          <button type="button" class="rich-tool" id="tool-bullet-list" title="Bulleted list">• List</button>
          <button type="button" class="rich-tool" id="tool-number-list" title="Numbered list">1. List</button>
          <button type="button" class="rich-tool" id="tool-link" title="Add hyperlink">&#128279; Link</button>
          <button type="button" class="rich-tool" id="tool-divider" title="Insert a line to separate text">&#8213; Line</button>
          <button type="button" class="rich-tool" id="tool-clear" title="Clear formatting">&#x2715; Format</button>
          <button type="button" class="rich-tool" id="tool-image" title="Paste image from clipboard">&#128247; Image</button>
          <button type="button" class="rich-tool" id="tool-move-up" title="Move step up">&#8593; Up</button>
          <button type="button" class="rich-tool" id="tool-move-down" title="Move step down">&#8595; Down</button>
        </div>
        <div id="rich-editor" class="rich-editor" contenteditable="true" spellcheck="true"></div>
      </div>
      `}
    </div>

    <div class="step-ai-card">
      <label class="form-label">AI Modify Target
        <select id="step-ai-target" class="form-input">
          <option value="searchPattern">Search Pattern Section</option>
          <option value="existingFinding">Specific Finding</option>
          <option value="newFinding">Create New Finding</option>
        </select>
      </label>

      <label class="form-label" id="step-ai-finding-wrap" style="display:none;">
        <span>Finding To Modify</span>
        <select id="step-ai-finding" class="form-input"></select>
      </label>

      <label class="form-label" id="step-ai-new-finding-title-wrap" style="display:none;">
        <span>New Finding Title (optional)</span>
        <input id="step-ai-new-finding-title" type="text" class="form-input" placeholder="Example: Pulmonary arteries">
      </label>

      <label class="form-label">AI Instruction
        <textarea id="step-ai-prompt" class="form-input" rows="2" placeholder="Example: Add pitfalls and common mimics."></textarea>
      </label>
      <div class="step-ai-row">
        <label class="form-label" style="min-width:180px; flex:1;">Tone
          <select id="step-ai-tone" class="form-input">
            <option value="concise">Concise</option>
            <option value="teaching">Teaching</option>
            <option value="resident-friendly">Resident-Friendly</option>
          </select>
        </label>
      </div>
      <div class="step-ai-row">
        <button type="button" class="btn btn-ghost btn-sm" id="btn-ai-rewrite-step">Rewrite Section With AI</button>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-ai-append-step">Append To Section With AI</button>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-ai-undo-step" ${_stepAiUndoSnapshot ? '' : 'disabled'}>Undo AI Change</button>
      </div>
    </div>
  `;

  // Section tabs — always present
  const redCheckbox = document.getElementById('step-red-checkbox');
  if (redCheckbox) {
    redCheckbox.addEventListener('change', function() {
      if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
      editorSteps[activeStepIndex].isRedStep = Boolean(redCheckbox.checked);
    });
  }

  Array.from(document.querySelectorAll('.step-section-tab')).forEach(btn => {
    btn.addEventListener('click', () => {
      setActiveStepSection(btn.dataset.sectionKey);
    });
  });

  const entireStepLinkBtn = document.getElementById('btn-link-entire-step');
  if (entireStepLinkBtn) {
    entireStepLinkBtn.addEventListener('click', function() {
      openContentLinkModal({ type: 'fullStep' });
    });
  }

  if (isSubsectionSectionKey(activeStepSectionKey)) {
    renderSubsectionRows(step);
    document.getElementById('btn-add-subsection-row').addEventListener('click', addSubsectionRow);
  } else {
    // Populate rich editor from richContent
    const editor = document.getElementById('rich-editor');
    editor.contentEditable = 'true';
    editor.setAttribute('spellcheck', 'true');
    populateRichEditor(editor, getCurrentEditorSectionContent(step));

    // Toolbar handlers
    document.getElementById('tool-bold').addEventListener('click', () => execFormat('bold'));
    document.getElementById('tool-red').addEventListener('click', () => execColor('red'));
    document.getElementById('tool-green').addEventListener('click', () => execColor('green'));
    document.getElementById('tool-blue').addEventListener('click', () => execColor('blue'));
    document.getElementById('tool-white').addEventListener('click', () => execColor('white'));
    document.getElementById('tool-bullet-list').addEventListener('click', () => execList('insertUnorderedList'));
    document.getElementById('tool-number-list').addEventListener('click', () => execList('insertOrderedList'));
    document.getElementById('tool-link').addEventListener('click', () => addHyperlinkToSelection(editor));
    document.getElementById('tool-divider').addEventListener('click', () => insertDivider(editor));
    document.getElementById('tool-size-down').addEventListener('click', () => changeFontSize(editor, -1));
    document.getElementById('tool-size-up').addEventListener('click', () => changeFontSize(editor, 1));
    document.getElementById('tool-align-left').addEventListener('click', () => setTextAlign(editor, 'left'));
    document.getElementById('tool-align-center').addEventListener('click', () => setTextAlign(editor, 'center'));
    document.getElementById('tool-align-right').addEventListener('click', () => setTextAlign(editor, 'right'));
    document.getElementById('tool-clear').addEventListener('click', execRemoveFormat);
    document.getElementById('tool-image').addEventListener('click', handlePasteImageFromClipboard);
    document.getElementById('tool-move-up').addEventListener('click', () => moveStep(-1));
    document.getElementById('tool-move-down').addEventListener('click', () => moveStep(1));

    // Keyboard shortcut for bold
    editor.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault();
        execFormat('bold');
      }
    });

    // Handle image paste
    editor.addEventListener('paste', handleEditorPaste);

    // Focus editor
    editor.focus();

    const searchPatternLinkBtn = document.getElementById('btn-link-search-pattern');
    const searchPatternLinkCurrent = document.getElementById('search-pattern-link-current');
    const searchPatternLink = step.sectionLinks && step.sectionLinks.searchPattern
      ? step.sectionLinks.searchPattern
      : null;
    if (searchPatternLinkCurrent) {
      searchPatternLinkCurrent.textContent = searchPatternLink && searchPatternLink.sourceStepId
        ? ('Linked from ' + ((searchPatternLink.sourcePatternName || 'Pattern') + ' / ' + (searchPatternLink.sourceStepTitle || 'Step')))
        : 'No Search Pattern link set.';
    }
    if (searchPatternLinkBtn) {
      searchPatternLinkBtn.addEventListener('click', function() {
        openContentLinkModal({ type: 'searchPattern' });
      });
    }
  }

  // AI target controls are always rendered regardless of section tab.
  const aiTargetSelect = document.getElementById('step-ai-target');
  const aiFindingWrap = document.getElementById('step-ai-finding-wrap');
  const aiFindingSelect = document.getElementById('step-ai-finding');
  const aiNewFindingTitleWrap = document.getElementById('step-ai-new-finding-title-wrap');
  const aiNewFindingTitleInput = document.getElementById('step-ai-new-finding-title');

  const allFindings = getFindingsForSourceEntry({ sections: step.sections, richContent: step.richContent });
  const findingOptions = allFindings.map(function(item, idx) {
    return {
      id: String(item.subsectionId || '').trim(),
      title: String(item.title || '').trim() || ('Findings Section ' + (idx + 1))
    };
  }).filter(function(item) { return item.id; });

  if (_stepAiTargetType === 'existingFinding' && !findingOptions.length) {
    _stepAiTargetType = 'newFinding';
  }
  if (_stepAiTargetType !== 'searchPattern' && _stepAiTargetType !== 'existingFinding' && _stepAiTargetType !== 'newFinding') {
    _stepAiTargetType = 'searchPattern';
  }

  if (!findingOptions.some(function(option) { return option.id === _stepAiTargetFindingId; })) {
    _stepAiTargetFindingId = findingOptions.length ? findingOptions[0].id : '';
  }

  function refreshAiTargetControls() {
    var currentType = _stepAiTargetType || 'searchPattern';

    if (aiTargetSelect) aiTargetSelect.value = currentType;

    if (aiFindingWrap) {
      aiFindingWrap.style.display = currentType === 'existingFinding' ? '' : 'none';
    }
    if (aiFindingSelect) {
      aiFindingSelect.innerHTML = '';
      findingOptions.forEach(function(option) {
        var opt = document.createElement('option');
        opt.value = option.id;
        opt.textContent = option.title;
        aiFindingSelect.appendChild(opt);
      });
      aiFindingSelect.disabled = !findingOptions.length;
      if (_stepAiTargetFindingId) aiFindingSelect.value = _stepAiTargetFindingId;
    }

    if (aiNewFindingTitleWrap) {
      aiNewFindingTitleWrap.style.display = currentType === 'newFinding' ? '' : 'none';
    }
    if (aiNewFindingTitleInput) {
      aiNewFindingTitleInput.value = _stepAiNewFindingTitleDraft || '';
    }
  }

  if (aiTargetSelect) {
    aiTargetSelect.addEventListener('change', function() {
      _stepAiTargetType = this.value;
      if (_stepAiTargetType === 'existingFinding' && !findingOptions.length) {
        _stepAiTargetType = 'newFinding';
      }
      refreshAiTargetControls();
    });
  }
  if (aiFindingSelect) {
    aiFindingSelect.addEventListener('change', function() {
      _stepAiTargetFindingId = this.value;
    });
  }
  if (aiNewFindingTitleInput) {
    aiNewFindingTitleInput.addEventListener('input', function() {
      _stepAiNewFindingTitleDraft = this.value;
    });
  }

  refreshAiTargetControls();

  document.getElementById('btn-ai-rewrite-step').addEventListener('click', () => handleAiStepModify('rewrite'));
  document.getElementById('btn-ai-append-step').addEventListener('click', () => handleAiStepModify('append'));
  document.getElementById('btn-ai-undo-step').addEventListener('click', undoLastAiStepChange);
}

function setStepAiButtonsBusy(isBusy, mode) {
  const rewriteBtn = document.getElementById('btn-ai-rewrite-step');
  const appendBtn = document.getElementById('btn-ai-append-step');
  if (!rewriteBtn || !appendBtn) return;

  rewriteBtn.disabled = isBusy;
  appendBtn.disabled = isBusy;

  if (isBusy && mode === 'rewrite') rewriteBtn.textContent = 'Rewriting...';
  if (isBusy && mode === 'append') appendBtn.textContent = 'Appending...';
  if (!isBusy) {
    rewriteBtn.textContent = 'Rewrite Step With AI';
    appendBtn.textContent = 'Append To Step With AI';
  }
}

async function handleAiStepModify(mode) {
  saveActiveStepToState();
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;

  const provider = typeof getSelectedAiProvider === 'function' ? getSelectedAiProvider() : 'openai';
  const model = typeof getSelectedAiModel === 'function' ? getSelectedAiModel() : '';

  if (typeof isAiProviderConfigured === 'function' && !isAiProviderConfigured(provider)) {
    showToast('AI service is not configured yet. Ask an admin to configure backend AI in Firebase.', true);
    return;
  }

  const step = editorSteps[activeStepIndex];
  const taskPrompt = ((document.getElementById('step-ai-prompt') || {}).value || '').trim();
  const tonePreset = (document.getElementById('step-ai-tone') || {}).value || 'concise';
  const aiTargetType = _stepAiTargetType || 'searchPattern';
  const requestedFindingId = String(((document.getElementById('step-ai-finding') || {}).value || _stepAiTargetFindingId || '')).trim();
  const newFindingTitleInput = ((document.getElementById('step-ai-new-finding-title') || {}).value || _stepAiNewFindingTitleDraft || '').trim();
  _stepAiTargetFindingId = requestedFindingId;
  _stepAiNewFindingTitleDraft = newFindingTitleInput;

  if (!taskPrompt && mode === 'append') {
    showToast('Add an AI instruction before append.', true);
    return;
  }

  if (aiTargetType === 'newFinding' && !taskPrompt) {
    showToast('Add an AI instruction to create a new finding.', true);
    return;
  }

  if (String(step.linkedStepId || '').trim()) {
    const okLinked = await showConfirm(
      'Linked Step Warning',
      'This step is linked. Saving changes may propagate this content to other patterns using the same source step.'
    );
    if (!okLinked) return;
  }

  const originalSnapshot = JSON.parse(JSON.stringify(step));
  setStepAiButtonsBusy(true, mode);

  try {
    if (!step.sections) {
      step.sections = normaliseStepSectionsForEditor(null, step.richContent || []);
    }

    const resolvedTargetSection = aiTargetType === 'searchPattern' ? 'searchPattern' : 'dontMissPathology';
    const findingToModify = aiTargetType === 'existingFinding'
      ? findStepSubsectionById(step, requestedFindingId)
      : null;

    if (aiTargetType === 'existingFinding' && !findingToModify) {
      throw new Error('Select a valid finding to modify.');
    }

    const targetSectionContent = aiTargetType === 'searchPattern'
      ? (step.sections.searchPattern && step.sections.searchPattern.length ? step.sections.searchPattern : (step.richContent || []))
      : (findingToModify ? (findingToModify.content || []) : []);

    const targetLabel = aiTargetType === 'searchPattern'
      ? 'Search Pattern Section'
      : (aiTargetType === 'existingFinding'
        ? ('Finding: ' + (findingToModify.title || 'Untitled Finding'))
        : ('New Finding: ' + (newFindingTitleInput || 'Untitled Finding')));

    const response = await modifyStepWithAi({
      provider,
      model,
      mode,
      tonePreset,
      taskPrompt,
      stepTitle: step.stepTitle || '',
      stepContent: richContentToPlainText(targetSectionContent),
      targetSection: resolvedTargetSection,
      targetLabel: targetLabel
    });

    const nextStep = response && response.step ? response.step : null;
    const nextText = nextStep ? String(nextStep.content || '') : '';
    if (!nextText.trim()) {
      throw new Error('AI did not return updated step content.');
    }

    const preview = nextText.length > 280 ? (nextText.slice(0, 280) + '...') : nextText;
    const okApply = await showConfirm('Apply AI Update', 'Apply this AI result to the current step?\n\nPreview:\n' + preview);
    if (!okApply) return;

    _stepAiUndoSnapshot = {
      index: activeStepIndex,
      step: originalSnapshot
    };

    // Apply AI result to the selected target.
    const updatedStep = editorSteps[activeStepIndex];
    updatedStep.stepTitle = getDisplayTitleWithoutLeadingNumbering((nextStep.stepTitle || step.stepTitle || '').trim());

    if (!updatedStep.sections) {
      updatedStep.sections = normaliseStepSectionsForEditor(null, updatedStep.richContent || []);
    }

    if (aiTargetType === 'searchPattern') {
      updatedStep.sections.searchPattern = plainTextToRichContent(nextText);
      updatedStep.richContent = plainTextToRichContent(nextText).slice();
    } else if (aiTargetType === 'existingFinding') {
      var findingInUpdatedStep = findStepSubsectionById(updatedStep, requestedFindingId);
      if (!findingInUpdatedStep) {
        throw new Error('Selected finding could not be found while applying AI update.');
      }
      findingInUpdatedStep.content = plainTextToRichContent(nextText);
    } else {
      const existingSubs = ensureSubsectionMetadata(updatedStep.sections.dontMissPathology || []);
      const fromAiTitle = String(nextStep.stepTitle || '').trim();
      const fallbackTitle = (taskPrompt ? taskPrompt.slice(0, 60).trim() : '') || 'New Finding';
      const subsectionTitle = newFindingTitleInput || fromAiTitle || fallbackTitle;
      existingSubs.push({
        type: 'subsection',
        subsectionId: makeSubsectionId(),
        title: subsectionTitle,
        isRedFinding: false,
        linkMeta: null,
        content: plainTextToRichContent(nextText)
      });
      updatedStep.sections.dontMissPathology = existingSubs;
      _stepAiTargetFindingId = String(existingSubs[existingSubs.length - 1].subsectionId || '').trim();
    }

    renderStepList();
    renderStepEditPanel();
    showToast('AI update applied.');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'AI step update failed.', true);
  } finally {
    setStepAiButtonsBusy(false, mode);
  }
}

function undoLastAiStepChange() {
  if (!_stepAiUndoSnapshot) return;
  if (typeof _stepAiUndoSnapshot.index !== 'number') return;
  if (!_stepAiUndoSnapshot.step) return;

  editorSteps[_stepAiUndoSnapshot.index] = JSON.parse(JSON.stringify(_stepAiUndoSnapshot.step));
  activeStepIndex = _stepAiUndoSnapshot.index;
  _stepAiUndoSnapshot = null;

  renderStepList();
  renderStepEditPanel();
  showToast('Undid AI step change.');
}

// ── Rich editor: populate from richContent ───────────────────
function populateRichEditor(editor, richContent) {
  const chunks = normaliseRichContent(richContent);
  editor.innerHTML = '';
  let currentLine = null;

  const flush = () => {
    if (currentLine) { editor.appendChild(currentLine); currentLine = null; }
  };

  const makeTextNode = function(part, chunk) {
    if (!(chunk.bold || chunk.color || chunk.size)) return document.createTextNode(part);
    const span = document.createElement('span');
    span.textContent = part;
    if (chunk.bold) span.style.fontWeight = '700';
    if (chunk.color === 'red')   { span.style.color = '#c0392b'; span.dataset.color = 'red'; }
    if (chunk.color === 'green') { span.style.color = '#1a7a4a'; span.dataset.color = 'green'; }
    if (chunk.color === 'blue')  { span.style.color = '#1a5c9e'; span.dataset.color = 'blue'; }
    if (chunk.color === 'white') { span.style.color = '#ffffff'; span.dataset.color = 'white'; }
    if (chunk.size) span.dataset.size = chunk.size;
    return span;
  };

  const makeLine = function(align) {
    const line = document.createElement('div');
    if (align) line.style.textAlign = align;
    return line;
  };

  const isEmptyTextNode = function(node) {
    return node && node.nodeType === Node.TEXT_NODE && !node.textContent;
  };

  const lineHasContent = function(line) {
    return Array.prototype.some.call(line.childNodes, function(child) {
      if (child.nodeName === 'BR') return false;
      if (child.nodeType === Node.TEXT_NODE) return Boolean(child.textContent);
      return true;
    });
  };

  // Drops trailing empty text nodes and returns the line's last <br>, if it ends with one.
  const takeTrailingBreak = function(line) {
    while (isEmptyTextNode(line.lastChild)) line.removeChild(line.lastChild);
    if (line.lastChild && line.lastChild.nodeName === 'BR') return line.removeChild(line.lastChild);
    return null;
  };

  // Alignment belongs to a whole line, so text with a different alignment starts its own
  // <div>. The newline that ended the previous line becomes the boundary between the divs,
  // and any blank lines before it become empty divs.
  const ensureLineAlign = function(align) {
    if (!currentLine) { currentLine = makeLine(align); return; }
    if ((currentLine.style.textAlign || '') === align) return;
    if (!lineHasContent(currentLine)) { currentLine.style.textAlign = align; return; }
    if (!takeTrailingBreak(currentLine)) return; // mid-line: keep the line's alignment
    let blankLines = 0;
    while (takeTrailingBreak(currentLine)) blankLines += 1;
    flush();
    for (let i = 0; i < blankLines; i++) {
      const blank = document.createElement('div');
      blank.appendChild(document.createElement('br'));
      editor.appendChild(blank);
    }
    currentLine = makeLine(align);
  };

  const appendInlineChunk = function(parent, chunk) {
    if (!chunk) return;
    if (chunk.type === 'divider') {
      const hr = document.createElement('hr');
      hr.className = 'rich-divider';
      parent.appendChild(hr);
      return;
    }
    if (chunk.type === 'image') {
      if (!chunk.url && !chunk.data) return;
      const img = document.createElement('img');
      if (chunk.url) {
        img.src = chunk.url;
        img.dataset.imageUrl = chunk.url;
        img.dataset.imagePath = chunk.path || '';
        if (chunk.format) img.dataset.imageFormat = chunk.format;
      } else {
        img.src = `data:image/${chunk.format || 'png'};base64,${chunk.data}`;
      }
      img.alt = 'Embedded image';
      img.style.cursor = 'pointer';
      parent.appendChild(img);
      return;
    }
    if (chunk.type === 'link') {
      var href = sanitiseEditorLinkUrl(chunk.url || '');
      var label = chunk.text || chunk.url || '';
      if (!href || !label) return;
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.textContent = label;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      parent.appendChild(anchor);
      return;
    }
    if (chunk.type !== 'text') return;

    const text = String(chunk.text || '');
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      parent.appendChild(makeTextNode(parts[i], chunk));

      if (i < parts.length - 1) {
        parent.appendChild(document.createElement('br'));
      }
    }
  };

  const appendBlockChunk = function(chunk) {
    if (!chunk) return;

    if (chunk.type === 'list') {
      flush();
      const listEl = document.createElement(chunk.ordered ? 'ol' : 'ul');
      (chunk.items || []).forEach(function(item) {
        const li = document.createElement('li');
        (item || []).forEach(function(itemChunk) {
          appendInlineChunk(li, itemChunk);
        });
        listEl.appendChild(li);
      });
      editor.appendChild(listEl);
      return;
    }

    if (chunk.type === 'image' || chunk.type === 'divider') {
      flush();
      appendInlineChunk(editor, chunk);
      return;
    }

    if (chunk.type === 'link') {
      if (!currentLine) { currentLine = document.createElement('div'); }
      appendInlineChunk(currentLine, chunk);
      currentLine.appendChild(document.createTextNode(' '));
      return;
    }

    const text = chunk.text || '';
    const align = chunk.align || '';
    if (!currentLine) { currentLine = makeLine(''); }

    // Preserve imported newlines exactly in the editable surface.
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part) ensureLineAlign(align);
      currentLine.appendChild(makeTextNode(part, chunk));

      if (i < parts.length - 1) {
        const br = document.createElement('br');
        br.className = 'rich-break';
        currentLine.appendChild(br);
      }
    }
  };

  chunks.forEach(function(chunk) {
    appendBlockChunk(chunk);
  });
  flush();
}

function _appendTextChunk(chunks, text, formatting) {
  if (!text) return;
  var fmt = formatting || {};
  var next = withRichTextStyle({ type: 'text', text: text, bold: Boolean(fmt.bold), color: fmt.color || null }, fmt);
  var last = chunks.length ? chunks[chunks.length - 1] : null;
  if (last && last.type === 'text'
      && Boolean(last.bold) === Boolean(next.bold)
      && (last.color || null) === next.color
      && (last.size || null) === (next.size || null)
      && (last.align || null) === (next.align || null)) {
    last.text += text;
    return;
  }
  // A lone newline before differently styled text joins that text, as it would if the styles
  // matched. Left as its own chunk, back-to-back newline chunks collapse and lose a blank line.
  if (last && last.type === 'text' && last.text === '\n' && !last.bold && !last.color && !last.size && !last.align) {
    chunks.pop();
    next.text = '\n' + next.text;
  }
  chunks.push(next);
}

// Reads a line's alignment from the block element the browser's justify commands produce.
function _readBlockAlign(node) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
  var value = String((node.style && node.style.textAlign) || node.getAttribute('align') || '').toLowerCase();
  if (value === 'center') return 'center';
  if (value === 'right' || value === 'end') return 'right';
  if (value === 'left' || value === 'start') return 'left';
  return null;
}

function _appendNewlineChunk(chunks, force) {
  var last = chunks.length ? chunks[chunks.length - 1] : null;
  if (!force && last && last.type === 'text' && /\n$/.test(last.text || '')) return;
  chunks.push({ type: 'text', text: '\n', bold: false, color: null });
}

// ── Rich editor: extract richContent ─────────────────────────
function extractRichContent(editor) {
  const chunks = [];

  function getPreviousSibling(node, parentNode) {
    if (!parentNode || !parentNode.childNodes) return null;
    if (node && Object.prototype.hasOwnProperty.call(node, 'previousSibling')) {
      return node.previousSibling || null;
    }
    var siblings = parentNode.childNodes;
    for (var i = 0; i < siblings.length; i++) {
      if (siblings[i] === node) {
        return i > 0 ? siblings[i - 1] : null;
      }
    }
    return null;
  }

  function nodeHasVisibleContent(node) {
    if (!node) return false;
    if (node.nodeType === Node.TEXT_NODE) {
      return Boolean(String(node.textContent || '').trim());
    }
    if (node.nodeName === 'BR') return false;
    if (node.nodeName === 'IMG') return true;
    if (node.nodeName === 'A') {
      var label = String(node.textContent || '').trim();
      var href = typeof node.getAttribute === 'function' ? String(node.getAttribute('href') || '').trim() : '';
      return Boolean(label || href);
    }
    if (['DIV', 'P', 'LI'].includes(node.nodeName)) {
      return !isEmptyLineBlock(node);
    }
    if (node.childNodes && node.childNodes.length) {
      for (var i = 0; i < node.childNodes.length; i++) {
        if (nodeHasVisibleContent(node.childNodes[i])) return true;
      }
    }
    return Boolean(String(node.textContent || '').trim());
  }

  // A line's leading <br> is redundant when that line's own top-level
  // previous sibling is an <img>: the image already forces a line break
  // (rule below, and visually via its block display), and populateRichEditor
  // renders that same boundary's newline chunk as this line's leading <br>.
  // Counting both would double the newline on every populate/extract cycle,
  // growing without bound. Only the *first* child <br> of such a line is
  // this redundant artifact — any additional <br>s are genuine user newlines
  // and must still be preserved.
  function isLeadingBrAfterTopLevelImage(node, parentNode) {
    if (!parentNode || parentNode === editor) return false;
    // populateRichEditor emits a leading empty text node ahead of the <br>
    // it renders for a line-starting newline chunk, so "first child" has to
    // skip past those empty text nodes rather than compare firstChild directly.
    var siblings = parentNode.childNodes;
    for (var i = 0; i < siblings.length; i++) {
      var sibling = siblings[i];
      if (sibling === node) break;
      var isEmptyText = sibling.nodeType === Node.TEXT_NODE && !String(sibling.textContent || '');
      if (!isEmptyText) return false;
    }
    var grandParent = parentNode.parentNode;
    if (grandParent !== editor) return false;
    var parentPreviousSibling = getPreviousSibling(parentNode, grandParent);
    return Boolean(parentPreviousSibling && parentPreviousSibling.nodeName === 'IMG');
  }

  function isEmptyLineBlock(node) {
    if (!node || !['DIV', 'P', 'LI'].includes(node.nodeName)) return false;
    if (!node.childNodes || !node.childNodes.length) return true;
    return Array.prototype.every.call(node.childNodes, function(child) {
      if (!child) return true;
      if (child.nodeName === 'BR') return true;
      if (child.nodeType === Node.TEXT_NODE) return !String(child.textContent || '').trim();
      return false;
    });
  }

  function isTrailingEmptyLineBlock(node) {
    if (!editor || !editor.childNodes || !node) return false;
    const siblings = Array.prototype.slice.call(editor.childNodes);
    const nodeIndex = siblings.indexOf(node);
    if (nodeIndex < 0) return false;
    for (let i = siblings.length - 1; i > nodeIndex; i -= 1) {
      const sibling = siblings[i];
      if (!sibling) continue;
      if (sibling.nodeType === Node.TEXT_NODE) {
        if (String(sibling.textContent || '').trim()) return false;
        continue;
      }
      if (sibling.nodeName === 'BR') continue;
      if (['DIV', 'P', 'LI'].includes(sibling.nodeName)) {
        if (!isEmptyLineBlock(sibling)) return false;
        continue;
      }
      return false;
    }
    return true;
  }

  function trimTrailingNewlineChunks(output) {
    while (output.length) {
      var last = output[output.length - 1];
      if (!last || last.type !== 'text') break;
      if (!/\n$/.test(String(last.text || ''))) break;
      last.text = String(last.text || '').replace(/\n+$/, '');
      if (last.text) break;
      output.pop();
    }
  }

  function extractListItemContent(listItem) {
    var itemChunks = [];
    listItem.childNodes.forEach(function(child) {
      processNode(child, { bold: false, color: null }, listItem, itemChunks, { inListItem: true });
    });
    trimTrailingNewlineChunks(itemChunks);
    return itemChunks;
  }

  function processNode(node, activeFormatting, parentNode, output, context) {
    output = output || chunks;
    context = context || {};
    const formatting = activeFormatting || { bold: false, color: null };

    if (node && (node.nodeName === 'UL' || node.nodeName === 'OL')) {
      if (parentNode === editor && nodeHasVisibleContent(node)) {
        var previousSibling = getPreviousSibling(node, parentNode);
        if (nodeHasVisibleContent(previousSibling)) {
          _appendNewlineChunk(output);
        }
      }

      var listChunk = {
        type: 'list',
        ordered: node.nodeName === 'OL',
        items: []
      };

      node.childNodes.forEach(function(child) {
        if (!child || child.nodeName !== 'LI') return;
        listChunk.items.push(extractListItemContent(child));
      });

      if (listChunk.items.length) {
        output.push(listChunk);
      }
      return;
    }

    if (['DIV', 'P', 'LI'].includes(node.nodeName) && parentNode === editor && !isEmptyLineBlock(node)) {
      var previousSibling = getPreviousSibling(node, parentNode);
      if (nodeHasVisibleContent(previousSibling)) {
        _appendNewlineChunk(output);
      }
    }

    if (['DIV', 'P', 'LI'].includes(node.nodeName) && parentNode === editor && isEmptyLineBlock(node) && isTrailingEmptyLineBlock(node)) {
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent;
      if (text) _appendTextChunk(output, text, formatting);
    } else if (node.nodeName === 'HR') {
      var prevChunk = output.length ? output[output.length - 1] : null;
      if (prevChunk && prevChunk.type === 'text' && /\n$/.test(prevChunk.text || '')) {
        prevChunk.text = prevChunk.text.slice(0, -1);
        if (!prevChunk.text) output.pop();
      }
      output.push({ type: 'divider' });
    } else if (node.nodeName === 'IMG') {
      const storageUrl = node.dataset && node.dataset.imageUrl;
      if (storageUrl) {
        output.push({ type: 'image', url: storageUrl, path: (node.dataset.imagePath || ''), format: (node.dataset.imageFormat || null) });
      } else {
        const src = node.src || '';
        const match = src.match(/^data:image\/(\w+);base64,(.+)$/);
        if (match) {
          output.push({ type: 'image', format: match[1], data: match[2] });
        }
      }
    } else if (node.nodeName === 'A') {
      const url = node.getAttribute('href') || '';
      const text = node.textContent || url;
      if (url || text) {
        output.push({ type: 'link', text, url: sanitiseEditorLinkUrl(url) });
      }
    } else if (node.nodeName === 'SPAN' || node.nodeName === 'B' || node.nodeName === 'STRONG') {
      const spanSize = node.dataset.size || '';
      const nextFormatting = {
        bold: Boolean(formatting.bold || node.style.fontWeight === '700' || node.nodeName === 'B' || node.nodeName === 'STRONG'),
        color: node.dataset.color || formatting.color || null,
        size: spanSize ? (spanSize === 'normal' ? null : spanSize) : (formatting.size || null),
        align: formatting.align || null
      };
      node.childNodes.forEach(function(child) {
        processNode(child, nextFormatting, node, output, context);
      });
    } else if (node.nodeName === 'BR') {
      if (!isEmptyLineBlock(parentNode) && !isLeadingBrAfterTopLevelImage(node, parentNode)) {
        // Each explicit BR comes from a user Enter and should be preserved.
        _appendNewlineChunk(output, true);
      }
    } else {
      let childFormatting = formatting;
      if ((node.nodeName === 'DIV' || node.nodeName === 'P') && node !== editor && !context.inListItem) {
        const blockAlign = _readBlockAlign(node);
        if (blockAlign) {
          childFormatting = Object.assign({}, formatting, { align: blockAlign === 'left' ? null : blockAlign });
        }
      }
      node.childNodes.forEach(function(child) {
        processNode(child, childFormatting, node, output, context);
      });
      if (['DIV', 'P', 'LI'].includes(node.nodeName) && node !== editor && !context.inListItem) {
        if (isEmptyLineBlock(node)) {
          _appendNewlineChunk(output, true);
          return;
        }
        var lastChild = node.lastChild;
        if (!(lastChild && lastChild.nodeName === 'BR')) {
          _appendNewlineChunk(output);
        }
      }
    }
  }

  editor.childNodes.forEach(function(child) {
    processNode(child, { bold: false, color: null }, editor, chunks, { inListItem: false });
  });

  function countTrailingEmptyRootBlocks(root) {
    if (!root || !root.childNodes || !root.childNodes.length) return 0;
    var count = 0;
    for (var i = root.childNodes.length - 1; i >= 0; i--) {
      var node = root.childNodes[i];
      if (!node || !['DIV', 'P', 'LI'].includes(node.nodeName)) break;
      if (!isEmptyLineBlock(node)) break;
      count += 1;
    }
    return count;
  }

  function hasTrailingExplicitBreak(root) {
    if (!root || !root.childNodes || !root.childNodes.length) return false;
    for (var i = root.childNodes.length - 1; i >= 0; i--) {
      var node = root.childNodes[i];
      if (!node) continue;
      if (node.nodeType === Node.TEXT_NODE && !String(node.textContent || '').trim()) {
        continue;
      }
      if (!['DIV', 'P', 'LI'].includes(node.nodeName)) return false;
      if (!node.childNodes || !node.childNodes.length) return false;
      var lastChild = node.lastChild;
      return Boolean(lastChild && lastChild.nodeName === 'BR');
    }
    return false;
  }

  function countTrailingNewlineChars(text) {
    if (!text) return 0;
    var match = String(text).match(/\n+$/);
    return match ? match[0].length : 0;
  }

  // Remove implicit trailing newlines, but keep user-entered trailing blank lines.
  var keepTrailingNewlines = countTrailingEmptyRootBlocks(editor);
  if (hasTrailingExplicitBreak(editor) && keepTrailingNewlines < 1) {
    keepTrailingNewlines = 1;
  }
  while (chunks.length && chunks[chunks.length - 1].type === 'text') {
    var trailing = chunks[chunks.length - 1];
    var trailingCount = countTrailingNewlineChars(trailing.text || '');

    if (!trailingCount) {
      break;
    }

    if (trailingCount <= keepTrailingNewlines) {
      break;
    }

    var removeCount = trailingCount - keepTrailingNewlines;
    trailing.text = String(trailing.text || '').replace(new RegExp('\\n{' + removeCount + '}$'), '');
    if (!trailing.text) {
      chunks.pop();
      continue;
    }

    break;
  }

  return chunks;
}

// ── Save active step data back to state ──────────────────────
function saveActiveStepToState() {
  if (activeStepIndex === null) return;
  const titleInput = document.getElementById('step-title-input');
  if (!titleInput) return;

  const activeStep = editorSteps[activeStepIndex];
  ensureStepId(activeStep);
  activeStep.stepTitle = getDisplayTitleWithoutLeadingNumbering(titleInput.value);
  activeStep.isRedStep = Boolean((document.getElementById('step-red-checkbox') || {}).checked);

  if (!activeStep.linkedStepId && activeStep.linkMeta && activeStep.linkMeta.mode === 'internal') {
    activeStep.linkMeta = null;
  }

  if (isSubsectionSectionKey(activeStepSectionKey)) {
    const rows = document.querySelectorAll('.subsection-row');
    const subsections = [];
    rows.forEach(row => {
      const title = ((row.querySelector('.subsection-title-input') || {}).value || '').trim();
      const rowEditor = row.querySelector('.subsection-rich-editor');
      const redCheckbox = row.querySelector('.subsection-red-checkbox');
      const content = rowEditor ? extractRichContent(rowEditor) : [];
      if (!title && !hasAnyRichContent(content)) return;
      const subsectionId = String(row.dataset.subsectionId || '').trim() || makeSubsectionId();
      const findingId = String(row.dataset.findingId || '').trim();
      row.dataset.subsectionId = subsectionId;
      const linkMeta = normaliseSectionLinkMeta(row._linkMeta || null);
      subsections.push({
        type: 'subsection',
        subsectionId: subsectionId,
        findingId: findingId,
        title: title || `Subsection ${subsections.length + 1}`,
        isRedFinding: Boolean(redCheckbox && redCheckbox.checked),
        linkMeta: linkMeta,
        content: content
      });
    });
    setCurrentEditorSectionContent(activeStep, subsections);
  } else {
    const editor = document.getElementById('rich-editor');
    if (!editor) return;
    setCurrentEditorSectionContent(activeStep, extractRichContent(editor));
  }
}

// ── Hyperlink row management ─────────────────────────────────
function renderLinkRows(step) {
  const container = document.getElementById('link-rows');
  if (!container) return;
  container.innerHTML = '';
  const links = (getCurrentEditorSectionContent(step) || []).filter(c => c.type === 'link');
  links.forEach(link => container.appendChild(createLinkRow(link.text || '', link.url || '')));
}

function createLinkRow(text, url) {
  const row = document.createElement('div');
  row.className = 'link-row';
  row.innerHTML = `
    <input type="text" class="form-input link-text-input" value="${escapeHtml(text)}" placeholder="Label (e.g. Radiopaedia)">
    <input type="url" class="form-input link-url-input" value="${escapeHtml(url)}" placeholder="https://...">
    <button type="button" class="btn btn-ghost btn-sm link-del-btn" aria-label="Remove link">&#x2715;</button>
  `;
  row.querySelector('.link-del-btn').addEventListener('click', () => row.remove());
  return row;
}

function addLinkRow() {
  const container = document.getElementById('link-rows');
  if (!container) return;
  const row = createLinkRow('', '');
  container.appendChild(row);
  row.querySelector('.link-url-input').focus();
}

function hasAnyRichContent(content) {
  const chunks = normaliseRichContent(content || []);
  return chunks.some(chunk => {
    if (chunk.type === 'image') return Boolean(chunk.url || chunk.data);
    if (chunk.type === 'link') return Boolean((chunk.url || '').trim() || (chunk.text || '').trim());
    if (chunk.type === 'subsection') return Boolean((chunk.title || '').trim()) || hasAnyRichContent(chunk.content || []);
    if (chunk.type === 'list') return (chunk.items || []).some(item => hasAnyRichContent(Array.isArray(item) ? item : (item && item.content) || []));
    return Boolean((chunk.text || '').trim());
  });
}

function getSubsectionRowsFromContent(content) {
  const chunks = ensureSubsectionMetadata(content || []);
  const rows = [];

  chunks.forEach(chunk => {
    if (chunk.type === 'subsection') {
      rows.push({
        subsectionId: String(chunk.subsectionId || '').trim() || makeSubsectionId(),
        findingId: String(chunk.findingId || '').trim(),
        title: (chunk.title || '').trim(),
        isRedFinding: Boolean(chunk.isRedFinding),
        linkMeta: normaliseSectionLinkMeta(chunk.linkMeta),
        content: normaliseRichContent(chunk.content || [])
      });
      return;
    }
    if (chunk.type === 'text' && (chunk.text || '').trim()) {
      rows.push({
        subsectionId: makeSubsectionId(),
        title: `Subsection ${rows.length + 1}`,
        isRedFinding: false,
        linkMeta: null,
        content: [withRichTextStyle({ type: 'text', text: chunk.text, bold: Boolean(chunk.bold), color: chunk.color || null }, chunk)]
      });
      return;
    }
    if (chunk.type === 'image' || chunk.type === 'link') {
      rows.push({
        subsectionId: makeSubsectionId(),
        title: `Subsection ${rows.length + 1}`,
        isRedFinding: false,
        linkMeta: null,
        content: [chunk]
      });
    }
  });

  return sortEditorSubsectionEntries(rows);
}

function sortEditorSubsectionEntries(entries) {
  return entries.slice().sort((left, right) => {
    const leftTitle = String((left && left.title) || '').trim();
    const rightTitle = String((right && right.title) || '').trim();

    if (!leftTitle && !rightTitle) return 0;
    if (!leftTitle) return 1;
    if (!rightTitle) return -1;

    return leftTitle.localeCompare(rightTitle, undefined, {
      sensitivity: 'base',
      numeric: true
    });
  });
}

function renderSubsectionRows(step) {
  const container = document.getElementById('subsection-rows');
  if (!container) return;
  container.innerHTML = '';

  const rows = getSubsectionRowsFromContent(getCurrentEditorSectionContent(step));
  rows.forEach(item => {
    container.appendChild(createSubsectionRow(item.title || '', item.content || [], Boolean(item.isRedFinding), {
      expanded: false,
      subsectionId: item.subsectionId,
      findingId: item.findingId,
      linkMeta: item.linkMeta || null
    }));
  });

  if (!rows.length) {
    container.appendChild(createSubsectionRow('', [], false, { expanded: true, subsectionId: makeSubsectionId(), linkMeta: null }));
  }
}

function createSubsectionRow(title, content, isRedFinding, options) {
  const row = document.createElement('div');
  row.className = 'subsection-row';
  const redInputId = `subsection-red-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const opts = options || {};
  row.dataset.subsectionId = String(opts.subsectionId || '').trim() || makeSubsectionId();
  row.dataset.findingId = String(opts.findingId || '').trim();
  row._linkMeta = normaliseSectionLinkMeta(opts.linkMeta || null);
  const expanded = opts.expanded !== false;
  const initialTitle = String(title || '').trim() || 'Findings Section';
  row.innerHTML = `
    <button type="button" class="subsection-row-toggle" aria-expanded="${expanded ? 'true' : 'false'}">
      <span class="subsection-row-title">${escapeHtml(initialTitle)}</span>
      <span class="subsection-row-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
    </button>
    <div class="subsection-row-body" style="display:${expanded ? '' : 'none'};">
      <input type="text" class="form-input subsection-title-input" value="${escapeHtml(title)}" placeholder="Findings section title">
      <div class="section-link-inline">
        <button type="button" class="btn btn-ghost btn-sm subsection-link-btn">Include in Other Search Pattern...</button>
      </div>
      <label class="subsection-red-row" for="${redInputId}">
        <input type="checkbox" class="subsection-red-checkbox" id="${redInputId}" ${isRedFinding ? 'checked' : ''}>
        <span>Show this finding in red in main display</span>
      </label>
      <div class="rich-toolbar subsection-rich-toolbar" role="toolbar" aria-label="Subsection text formatting">
        <button type="button" class="rich-tool" data-rich-action="bold" title="Bold (Ctrl+B)"><b>B</b></button>
        <button type="button" class="rich-tool rich-tool-red" data-rich-color="red" title="Red text">A</button>
        <button type="button" class="rich-tool rich-tool-green" data-rich-color="green" title="Green text">A</button>
        <button type="button" class="rich-tool rich-tool-blue" data-rich-color="blue" title="Blue text">A</button>
        <button type="button" class="rich-tool rich-tool-white" data-rich-color="white" title="White text">A</button>
        <button type="button" class="rich-tool" data-rich-action="size-down" title="Smaller text">A<small>&minus;</small></button>
        <button type="button" class="rich-tool" data-rich-action="size-up" title="Larger text">A<small>+</small></button>
        <button type="button" class="rich-tool" data-rich-action="align-left" title="Align left"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M2 6.5h8M2 10h12M2 13.5h8"/></svg></button>
        <button type="button" class="rich-tool" data-rich-action="align-center" title="Center"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M4 6.5h8M2 10h12M4 13.5h8"/></svg></button>
        <button type="button" class="rich-tool" data-rich-action="align-right" title="Align right"><svg class="rich-tool-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M6 6.5h8M2 10h12M6 13.5h8"/></svg></button>
        <button type="button" class="rich-tool" data-rich-list="unordered" title="Bulleted list">• List</button>
        <button type="button" class="rich-tool" data-rich-list="ordered" title="Numbered list">1. List</button>
        <button type="button" class="rich-tool" data-rich-action="link" title="Add hyperlink">&#128279; Link</button>
        <button type="button" class="rich-tool" data-rich-action="divider" title="Insert a line to separate text">&#8213; Line</button>
        <button type="button" class="rich-tool" data-rich-action="clear" title="Clear formatting">&#x2715; Format</button>
        <button type="button" class="rich-tool" data-rich-action="image" title="Paste image from clipboard">&#128247; Image</button>
      </div>
      <div class="rich-editor subsection-rich-editor" contenteditable="true" spellcheck="true"></div>
      <button type="button" class="btn btn-ghost btn-sm subsection-del-btn" aria-label="Remove subsection">&#x2715;</button>
    </div>
  `;

  const toggleBtn = row.querySelector('.subsection-row-toggle');
  const titleLabel = row.querySelector('.subsection-row-title');
  const chevron = row.querySelector('.subsection-row-chevron');
  const rowBody = row.querySelector('.subsection-row-body');
  const titleInput = row.querySelector('.subsection-title-input');

  function setExpanded(nextExpanded) {
    toggleBtn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
    rowBody.style.display = nextExpanded ? '' : 'none';
    chevron.textContent = nextExpanded ? '▾' : '▸';
  }

  toggleBtn.addEventListener('click', function() {
    const nextExpanded = toggleBtn.getAttribute('aria-expanded') !== 'true';
    setExpanded(nextExpanded);
  });

  titleInput.addEventListener('input', function() {
    const displayTitle = String(titleInput.value || '').trim() || 'Findings Section';
    titleLabel.textContent = displayTitle;
  });

  const toolbar = row.querySelector('.subsection-rich-toolbar');
  const rowEditor = row.querySelector('.subsection-rich-editor');
  populateRichEditor(rowEditor, content || []);
  bindRichEditorToolbar(toolbar, rowEditor);
  attachRichEditorFocusHandlers(rowEditor);
  rowEditor.addEventListener('keydown', handleRichEditorKeydown);
  rowEditor.addEventListener('paste', handleEditorPaste);

  row.querySelector('.subsection-del-btn').addEventListener('click', () => row.remove());
  row.querySelector('.subsection-link-btn').addEventListener('click', function() {
    openContentLinkModal({ type: 'includeFinding', subsectionId: row.dataset.subsectionId });
  });
  return row;
}

function addSubsectionRow() {
  const container = document.getElementById('subsection-rows');
  if (!container) return;
  const row = createSubsectionRow('', [], false, { expanded: true, subsectionId: makeSubsectionId(), linkMeta: null });
  container.appendChild(row);
  row.querySelector('.subsection-title-input').focus();
}

function getSourceEntryByPatternAndStep(patternId, stepId) {
  var entries = getSourceEntriesForPattern(patternId);
  var target = String(stepId || '').trim();
  for (var i = 0; i < entries.length; i++) {
    if (String(entries[i].stepId || '').trim() === target) return entries[i];
  }
  return null;
}

function getFindingsForSourceEntry(entry) {
  if (!entry) return [];
  var sections = normaliseStepSectionsForEditor(entry.sections, entry.richContent || []);
  return ensureSubsectionMetadata(sections.dontMissPathology || []).filter(function(item) {
    return item && item.type === 'subsection';
  });
}

function findStepSubsectionById(step, subsectionId) {
  if (!step || !subsectionId) return null;
  if (!step.sections) {
    step.sections = normaliseStepSectionsForEditor(null, step.richContent || []);
  }
  var findings = ensureSubsectionMetadata(step.sections.dontMissPathology || []);
  step.sections.dontMissPathology = findings;
  for (var i = 0; i < findings.length; i++) {
    var item = findings[i];
    if (item.type !== 'subsection') continue;
    if (String(item.subsectionId || '').trim() === String(subsectionId).trim()) return item;
  }
  return null;
}

function getCurrentContentLinkLabel() {
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return 'No link set.';
  var step = editorSteps[activeStepIndex];
  if (!_contentLinkContext) return 'No link set.';

  if (_contentLinkContext.type === 'includeFinding') {
    return 'This will add a shared copy of the current finding to the selected step.';
  }

  if (_contentLinkContext.type === 'searchPattern') {
    var link = step.sectionLinks && step.sectionLinks.searchPattern ? step.sectionLinks.searchPattern : null;
    if (!link || !link.sourceStepId) return 'No link set.';
    return (link.sourcePatternName || 'Pattern') + ' / ' + (link.sourceStepTitle || 'Step');
  }

  if (_contentLinkContext.type === 'fullStep') {
    var linkedId = String(step.linkedStepId || '').trim();
    if (!linkedId) return 'No link set.';
    var source = findSourceEntryForLinkedId(linkedId);
    if (!source) return 'Linked source not found.';
    return (source.patternName || 'Pattern') + ' / ' + (source.stepTitle || 'Step');
  }

  var finding = findStepSubsectionById(step, _contentLinkContext.subsectionId);
  if (!finding || !finding.linkMeta || !finding.linkMeta.sourceSubsectionId) return 'No link set.';
  return (finding.linkMeta.sourcePatternName || 'Pattern') + ' / '
    + (finding.linkMeta.sourceStepTitle || 'Step') + ' / '
    + (finding.linkMeta.sourceSubsectionTitle || 'Finding');
}

function populateContentLinkStepSelect() {
  var patternSelect = document.getElementById('content-link-pattern-select');
  var stepSelect = document.getElementById('content-link-step-select');
  if (!patternSelect || !stepSelect) return;

  var entries = getSourceEntriesForPattern(patternSelect.value);
  stepSelect.innerHTML = '';
  if (!entries.length) {
    stepSelect.innerHTML = '<option value="">No source steps found</option>';
    populateContentLinkFindingSelect();
    return;
  }

  entries.forEach(function(entry) {
    var option = document.createElement('option');
    option.value = String(entry.stepId || '');
    var cleaned = getDisplayTitleWithoutLeadingNumbering(entry.stepTitle || '');
    option.textContent = 'Step ' + (entry.stepIndex + 1) + ': ' + (cleaned || 'Untitled Step');
    stepSelect.appendChild(option);
  });

  populateContentLinkFindingSelect();
}

function populateContentLinkFindingSelect() {
  var findingWrap = document.getElementById('content-link-finding-wrap');
  var findingSelect = document.getElementById('content-link-finding-select');
  var patternSelect = document.getElementById('content-link-pattern-select');
  var stepSelect = document.getElementById('content-link-step-select');
  if (!findingWrap || !findingSelect || !patternSelect || !stepSelect) return;

  var isFinding = _contentLinkContext && _contentLinkContext.type === 'finding';
  findingWrap.style.display = isFinding ? '' : 'none';
  if (!isFinding) return;

  var sourceEntry = getSourceEntryByPatternAndStep(patternSelect.value, stepSelect.value);
  var findings = getFindingsForSourceEntry(sourceEntry);
  findingSelect.innerHTML = '';

  var createOption = document.createElement('option');
  createOption.value = CONTENT_LINK_CREATE_NEW_FINDING_VALUE;
  createOption.textContent = '+ Create new linked finding in selected step from current finding';
  findingSelect.appendChild(createOption);

  if (!findings.length) {
    findingSelect.value = CONTENT_LINK_CREATE_NEW_FINDING_VALUE;
    return;
  }

  findings.forEach(function(item, idx) {
    var option = document.createElement('option');
    option.value = String(item.subsectionId || '');
    option.textContent = item.title || ('Findings Section ' + (idx + 1));
    findingSelect.appendChild(option);
  });

  findingSelect.value = String(findings[0].subsectionId || '').trim() || CONTENT_LINK_CREATE_NEW_FINDING_VALUE;
}

function getEditingPatternNameForLinks() {
  var fromInput = ((document.getElementById('editor-pattern-name') || {}).value || '').trim();
  if (fromInput) return fromInput;
  var current = (_allPatternsRef || []).find(function(pattern) {
    return pattern && String(pattern.id || '') === String(editingPatternId || '');
  });
  return (current && current.name) || 'Current Pattern';
}

async function createLinkedFindingInSelectedStudy(sourceEntry, currentStep, targetFinding) {
  if (!editorUid || !editingPatternId) {
    throw new Error('Save this pattern first, then create linked findings in another study.');
  }

  var sourcePatternId = String((sourceEntry && sourceEntry.patternId) || '').trim();
  var sourceStepId = String((sourceEntry && sourceEntry.stepId) || '').trim();
  if (!sourcePatternId || !sourceStepId) {
    throw new Error('Selected source step is missing identifiers.');
  }

  var sourcePattern = (_allPatternsRef || []).find(function(pattern) {
    return pattern && String(pattern.id || '') === sourcePatternId;
  });
  if (!sourcePattern) {
    throw new Error('Selected source pattern was not found.');
  }

  var sourceSteps = JSON.parse(JSON.stringify(sourcePattern.steps || []));
  var sourceIdx = sourceSteps.findIndex(function(step) {
    return String((step && step.stepId) || '').trim() === sourceStepId;
  });
  if (sourceIdx < 0) {
    throw new Error('Selected source step was not found.');
  }

  var sourceStep = sourceSteps[sourceIdx] || {};
  sourceStep.sections = normaliseStepSectionsForEditor(sourceStep.sections, sourceStep.richContent || []);
  var sourceFindings = ensureSubsectionMetadata(sourceStep.sections.dontMissPathology || []);

  var newSubsectionId = makeSubsectionId();
  var newSubsectionTitle = (targetFinding.title || '').trim() || ('Findings Section ' + (sourceFindings.length + 1));
  var linkBackMeta = {
    mode: 'internal',
    sourcePatternId: String(editingPatternId || '').trim(),
    sourcePatternName: getEditingPatternNameForLinks(),
    sourceStepId: String(currentStep.stepId || '').trim(),
    sourceStepTitle: currentStep.stepTitle || 'Step',
    sourceSubsectionId: String(targetFinding.subsectionId || '').trim(),
    sourceSubsectionTitle: targetFinding.title || 'Finding',
    targetType: 'finding',
    tokenVersion: 1
  };

  sourceFindings.push({
    type: 'subsection',
    subsectionId: newSubsectionId,
    findingId: String(targetFinding.findingId || '').trim(),
    title: newSubsectionTitle,
    isRedFinding: Boolean(targetFinding.isRedFinding),
    linkMeta: linkBackMeta,
    content: normaliseRichContent(targetFinding.content || [])
  });

  sourceStep.sections.dontMissPathology = sourceFindings;
  sourceStep.sections.searchPattern = normaliseRichContent(sourceStep.sections.searchPattern || []);
  sourceStep.richContent = normaliseRichContent(sourceStep.sections.searchPattern || []);
  sourceSteps[sourceIdx] = sourceStep;

  var prepared = await prepareStepsForStorage(sourceSteps);
  await updatePattern(editorUid, sourcePatternId, {
    name: sourcePattern.name || 'Untitled Pattern',
    modality: sourcePattern.modality || 'Other',
    goalSeconds: sourcePattern.goalSeconds,
    steps: prepared
  });

  sourcePattern.steps = prepared;
  setAllPatternsRef(_allPatternsRef);

  return {
    sourcePatternId: sourcePatternId,
    sourcePatternName: sourcePattern.name || sourceEntry.patternName || 'Pattern',
    sourceStepId: sourceStepId,
    sourceStepTitle: sourceEntry.stepTitle || 'Step',
    sourceSubsectionId: newSubsectionId,
    sourceSubsectionTitle: newSubsectionTitle
  };
}

function openContentLinkModal(context) {
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
  saveActiveStepToState();
  _contentLinkContext = context || null;

  var modal = document.getElementById('modal-content-link');
  var titleEl = document.getElementById('modal-content-link-title');
  var targetLabel = document.getElementById('content-link-target-label');
  var currentLabel = document.getElementById('content-link-current');
  var applyBtn = document.getElementById('btn-content-link-apply');
  var unlinkBtn = document.getElementById('btn-content-link-unlink');
  var patternLabel = document.getElementById('content-link-pattern-label');
  var stepLabel = document.getElementById('content-link-step-label');
  var patternSelect = document.getElementById('content-link-pattern-select');
  var stepSelect = document.getElementById('content-link-step-select');
  var findingSelect = document.getElementById('content-link-finding-select');
  if (!modal || !titleEl || !targetLabel || !currentLabel || !applyBtn || !unlinkBtn || !patternLabel || !stepLabel || !patternSelect || !stepSelect || !findingSelect) return;

  var isIncludeFinding = context && context.type === 'includeFinding';

  titleEl.textContent = isIncludeFinding ? 'Include Finding in Other Search Pattern' : 'Link Section Content';
  patternLabel.firstChild.textContent = isIncludeFinding ? 'Target Pattern' : 'Source Pattern';
  stepLabel.firstChild.textContent = isIncludeFinding ? 'Target Step' : 'Source Step';
  applyBtn.textContent = isIncludeFinding ? 'Include Finding' : 'Apply Link';
  unlinkBtn.style.display = isIncludeFinding ? 'none' : '';

  targetLabel.textContent = isIncludeFinding
    ? 'Select the pattern and step where this finding should also appear.'
    : context && context.type === 'finding'
    ? 'Target: Findings section'
    : (context && context.type === 'fullStep'
      ? 'Target: Entire step'
      : 'Target: Search Pattern section');

  var options = getActiveStepSourceOptions();
  var patternIds = options
    .map(function(item) { return item.patternId; })
    .filter(function(value, index, array) { return array.indexOf(value) === index; });

  patternSelect.innerHTML = '';
  if (!patternIds.length) {
    patternSelect.innerHTML = '<option value="">No source patterns available</option>';
    stepSelect.innerHTML = '<option value="">No source steps found</option>';
    findingSelect.innerHTML = '<option value="">No findings sections found</option>';
  } else {
    patternIds.forEach(function(patternId) {
      var pattern = (_allPatternsRef || []).find(function(p) { return String((p && p.id) || '') === String(patternId); });
      var option = document.createElement('option');
      option.value = String(patternId);
      option.textContent = (pattern && pattern.name) || 'Untitled Pattern';
      patternSelect.appendChild(option);
    });
    populateContentLinkStepSelect();
  }

  currentLabel.textContent = getCurrentContentLinkLabel();
  modal.style.display = '';
}

function closeContentLinkModal() {
  _contentLinkContext = null;
  var modal = document.getElementById('modal-content-link');
  if (modal) modal.style.display = 'none';
}

async function applyContentLinkFromModal() {
  if (!_contentLinkContext) return;
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;

  var patternSelect = document.getElementById('content-link-pattern-select');
  var stepSelect = document.getElementById('content-link-step-select');
  var findingSelect = document.getElementById('content-link-finding-select');
  if (!patternSelect || !stepSelect || !findingSelect) return;

  var sourceEntry = getSourceEntryByPatternAndStep(patternSelect.value, stepSelect.value);
  if (!sourceEntry) {
    showToast('Select a valid source step first.', true);
    return;
  }

  var step = editorSteps[activeStepIndex];
  if (!step.sectionLinks || typeof step.sectionLinks !== 'object') step.sectionLinks = {};

  if (_contentLinkContext.type === 'includeFinding') {
    var currentFinding = findStepSubsectionById(step, _contentLinkContext.subsectionId);
    if (!currentFinding) {
      showToast('Current finding section no longer exists.', true);
      return;
    }

    try {
      await createLinkedFindingInSelectedStudy(sourceEntry, step, currentFinding);
      showToast('Included finding in ' + (sourceEntry.patternName || 'selected pattern') + '.');
    } catch (err) {
      showToast(String((err && err.message) || err || 'Failed to include finding.'), true);
      return;
    }
  } else if (_contentLinkContext.type === 'fullStep') {
    var sourceStepId = String(sourceEntry.stepId || '').trim();
    if (!sourceStepId) {
      showToast('Selected source step is missing an ID.', true);
      return;
    }

    step.linkedStepId = sourceStepId;
    step.linkMeta = {
      mode: 'internal',
      sourcePatternId: sourceEntry.patternId,
      sourcePatternName: sourceEntry.patternName,
      sourceStepId: sourceEntry.stepId,
      sourceStepTitle: sourceEntry.stepTitle,
      targetType: 'fullStep',
      tokenVersion: 1
    };
    step.stepTitle = sourceEntry.stepTitle || step.stepTitle;
    step.isRedStep = Boolean(sourceEntry.isRedStep);
    step.richContent = normaliseRichContent(sourceEntry.richContent || []);
    step.sections = normaliseStepSectionsForEditor(sourceEntry.sections, sourceEntry.richContent || []);
    step.sectionLinks = normaliseSectionLinksMeta(sourceEntry.sectionLinks);
    showToast('Linked entire step.');
  } else if (_contentLinkContext.type === 'searchPattern') {
    var sourceSections = normaliseStepSectionsForEditor(sourceEntry.sections, sourceEntry.richContent || []);
    step.sections = normaliseStepSectionsForEditor(step.sections, step.richContent || []);
    step.sections.searchPattern = normaliseRichContent(sourceSections.searchPattern || []);
    step.richContent = normaliseRichContent(step.sections.searchPattern || []);
    step.sectionLinks.searchPattern = {
      mode: 'internal',
      sourcePatternId: sourceEntry.patternId,
      sourcePatternName: sourceEntry.patternName,
      sourceStepId: sourceEntry.stepId,
      sourceStepTitle: sourceEntry.stepTitle,
      targetType: 'searchPattern',
      tokenVersion: 1
    };
    showToast('Linked Search Pattern section.');
  } else {
    var sourceSubsectionId = String((findingSelect.value || '')).trim();
    if (!sourceSubsectionId) {
      showToast('Select a source finding section first.', true);
      return;
    }

    var targetFinding = findStepSubsectionById(step, _contentLinkContext.subsectionId);
    if (!targetFinding) {
      showToast('Target finding section no longer exists.', true);
      return;
    }

    if (sourceSubsectionId === CONTENT_LINK_CREATE_NEW_FINDING_VALUE) {
      try {
        var createdLink = await createLinkedFindingInSelectedStudy(sourceEntry, step, targetFinding);
        targetFinding.linkMeta = {
          mode: 'internal',
          sourcePatternId: createdLink.sourcePatternId,
          sourcePatternName: createdLink.sourcePatternName,
          sourceStepId: createdLink.sourceStepId,
          sourceStepTitle: createdLink.sourceStepTitle,
          sourceSubsectionId: createdLink.sourceSubsectionId,
          sourceSubsectionTitle: createdLink.sourceSubsectionTitle,
          targetType: 'finding',
          tokenVersion: 1
        };
        showToast('Created linked finding in selected step and linked both findings.');
      } catch (err) {
        showToast(String((err && err.message) || err || 'Failed to create linked finding.'), true);
        return;
      }

      closeContentLinkModal();
      renderStepList();
      renderStepEditPanel();
      return;
    }

    var sourceFinding = findSourceSubsectionById(sourceEntry, sourceSubsectionId);
    if (!sourceFinding) {
      showToast('Source finding section not found.', true);
      return;
    }

    targetFinding.title = sourceFinding.title || targetFinding.title;
    targetFinding.findingId = String(sourceFinding.findingId || '').trim();
    targetFinding.isRedFinding = Boolean(sourceFinding.isRedFinding);
    targetFinding.content = normaliseRichContent(sourceFinding.content || []);
    targetFinding.linkMeta = {
      mode: 'internal',
      sourcePatternId: sourceEntry.patternId,
      sourcePatternName: sourceEntry.patternName,
      sourceStepId: sourceEntry.stepId,
      sourceStepTitle: sourceEntry.stepTitle,
      sourceSubsectionId: sourceSubsectionId,
      sourceSubsectionTitle: sourceFinding.title || 'Finding',
      targetType: 'finding',
      tokenVersion: 1
    };
    showToast('Linked finding section.');
  }

  closeContentLinkModal();
  renderStepList();
  renderStepEditPanel();
}

function unlinkContentLinkFromModal() {
  if (!_contentLinkContext) return;
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
  if (_contentLinkContext.type === 'includeFinding') return;

  var step = editorSteps[activeStepIndex];
  if (_contentLinkContext.type === 'fullStep') {
    step.linkedStepId = '';
    step.linkMeta = null;
    showToast('Entire step link removed.');
  } else if (_contentLinkContext.type === 'searchPattern') {
    if (step.sectionLinks && step.sectionLinks.searchPattern) {
      delete step.sectionLinks.searchPattern;
    }
    showToast('Search Pattern link removed.');
  } else {
    var targetFinding = findStepSubsectionById(step, _contentLinkContext.subsectionId);
    if (targetFinding) {
      targetFinding.linkMeta = null;
    }
    showToast('Finding link removed.');
  }

  closeContentLinkModal();
  renderStepList();
  renderStepEditPanel();
}

function clearLinkedStep() {
  if (activeStepIndex !== null && editorSteps[activeStepIndex]) {
    editorSteps[activeStepIndex].linkedStepId = '';
    editorSteps[activeStepIndex].linkMeta = null;
  }
  saveActiveStepToState();
  updateStepLinkStatus();
  renderStepList();
  renderStepEditPanel();
}

function getSourceEntriesForPattern(patternId) {
  var selected = String(patternId || '');
  if (!selected) return [];
  return (_linkStepIndexByPattern[selected] || []).slice();
}

function getDisplayTitleWithoutLeadingNumbering(title) {
  if (typeof stripStepTitleNumbering === 'function') {
    return stripStepTitleNumbering(title);
  }
  var raw = String(title || '').trim();
  if (!raw) return '';
  return raw.replace(/^(?:step\s+\d+|\d+)\s*[.)\-:]?\s*/i, '').trim();
}

function populateStepLinkStepSelect() {
  var patternSelect = document.getElementById('step-link-pattern-select');
  var stepSelect = document.getElementById('step-link-step-select');
  if (!patternSelect || !stepSelect) return;

  var entries = getSourceEntriesForPattern(patternSelect.value);
  stepSelect.innerHTML = '';
  if (!entries.length) {
    stepSelect.innerHTML = '<option value="">No source steps found</option>';
    return;
  }

  entries.forEach(function(entry) {
    var option = document.createElement('option');
    option.value = String(entry.stepId || '');
    var cleanedTitle = getDisplayTitleWithoutLeadingNumbering(entry.stepTitle || '');
    option.textContent = 'Step ' + (entry.stepIndex + 1) + ': ' + (cleanedTitle || 'Untitled Step');
    stepSelect.appendChild(option);
  });

  var activeStep = editorSteps[activeStepIndex] || null;
  var linkedId = activeStep ? String(activeStep.linkedStepId || '').trim() : '';
  if (!linkedId) return;

  var linkedSource = findSourceEntryForLinkedId(linkedId);
  if (linkedSource && String(linkedSource.patternId || '') === String(patternSelect.value || '')) {
    stepSelect.value = String(linkedSource.stepId || '');
  }
}

function updateStepLinkStatus() {
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
  var statusEl = document.getElementById('step-link-status');
  if (!statusEl) return;
  var status = getLinkStatusForStep(editorSteps[activeStepIndex]);
  statusEl.className = 'step-link-status step-link-status-' + status.tone;
  statusEl.textContent = status.text;
}

function findSourceEntryByStepId(stepId) {
  var target = String(stepId || '').trim();
  if (!target) return null;
  var patterns = Object.keys(_linkStepIndexByPattern || {});
  for (var i = 0; i < patterns.length; i++) {
    var entries = _linkStepIndexByPattern[patterns[i]] || [];
    for (var j = 0; j < entries.length; j++) {
      if (String(entries[j].stepId || '').trim() === target) {
        return entries[j];
      }
    }
  }
  return null;
}

function getSelectedSourceEntryFromPicker() {
  var patternSelect = document.getElementById('step-link-pattern-select');
  var stepSelect = document.getElementById('step-link-step-select');
  if (!patternSelect || !stepSelect) return null;
  return findSourceEntryByStepId(stepSelect.value);
}

function applyLinkFromPicker() {
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
  var sourceEntry = getSelectedSourceEntryFromPicker();
  if (!sourceEntry) {
    showToast('Select a valid source step first.', true);
    return;
  }

  var targetStep = editorSteps[activeStepIndex];
  var sourceStepId = String(sourceEntry.stepId || '').trim();
  if (!sourceStepId) return;

  targetStep.linkedStepId = sourceStepId;
  targetStep.linkMeta = {
    mode: 'internal',
    sourcePatternId: sourceEntry.patternId,
    sourcePatternName: sourceEntry.patternName,
    sourceStepId: sourceEntry.stepId,
    sourceStepTitle: sourceEntry.stepTitle,
    tokenVersion: 1
  };

  targetStep.stepTitle = sourceEntry.stepTitle || targetStep.stepTitle;
  targetStep.isRedStep = Boolean(sourceEntry.isRedStep);
  targetStep.richContent = normaliseRichContent(sourceEntry.richContent || []);
  targetStep.sections = normaliseStepSectionsForEditor(sourceEntry.sections, sourceEntry.richContent || []);

  saveActiveStepToState();
  updateStepLinkStatus();
  renderStepList();
  renderStepEditPanel();
  showToast('Linked step applied.');
}

async function pushCurrentStepToSelectedLink() {
  if (activeStepIndex === null || !editorSteps[activeStepIndex]) return;
  saveActiveStepToState();

  var sourceEntry = getSelectedSourceEntryFromPicker();
  if (!sourceEntry) {
    showToast('Select a valid source step first.', true);
    return;
  }

  var sourcePatternId = String(sourceEntry.patternId || '').trim();
  var sourceStepId = String(sourceEntry.stepId || '').trim();
  if (!sourcePatternId || !sourceStepId) {
    showToast('Selected source step is missing identifiers.', true);
    return;
  }

  var sourcePattern = (_allPatternsRef || []).find(function(p) {
    return p && String(p.id || '') === sourcePatternId;
  });
  if (!sourcePattern) {
    showToast('Selected source pattern was not found.', true);
    return;
  }

  var okPush = await showConfirm(
    'Push Current To Selected',
    'Overwrite the selected source step with the current step content? This updates the selected pattern immediately.'
  );
  if (!okPush) return;

  var sourceSteps = JSON.parse(JSON.stringify(sourcePattern.steps || []));
  var sourceIdx = sourceSteps.findIndex(function(step) {
    return String((step && step.stepId) || '').trim() === sourceStepId;
  });
  if (sourceIdx < 0) {
    showToast('Selected source step was not found.', true);
    return;
  }

  var currentStep = cloneStepSnapshot(editorSteps[activeStepIndex]);
  var existingSourceStep = sourceSteps[sourceIdx] || {};

  sourceSteps[sourceIdx] = Object.assign({}, existingSourceStep, {
    stepTitle: currentStep.stepTitle || existingSourceStep.stepTitle || '',
    isRedStep: Boolean(currentStep.isRedStep),
    richContent: normaliseRichContent(currentStep.richContent || []),
    sections: normaliseStepSectionsForEditor(currentStep.sections, currentStep.richContent || []),
    stepId: String(existingSourceStep.stepId || sourceStepId).trim() || sourceStepId
  });

  try {
    var prepared = await prepareStepsForStorage(sourceSteps);
    await updatePattern(editorUid, sourcePatternId, {
      name: sourcePattern.name || 'Untitled Pattern',
      modality: sourcePattern.modality || 'Other',
      goalSeconds: sourcePattern.goalSeconds,
      steps: prepared
    });

    sourcePattern.steps = prepared;
    setAllPatternsRef(_allPatternsRef);

    var targetStep = editorSteps[activeStepIndex];
    targetStep.linkedStepId = sourceStepId;
    targetStep.linkMeta = {
      mode: 'internal',
      sourcePatternId: sourceEntry.patternId,
      sourcePatternName: sourceEntry.patternName,
      sourceStepId: sourceEntry.stepId,
      sourceStepTitle: currentStep.stepTitle || sourceEntry.stepTitle || 'Linked Step',
      tokenVersion: 1
    };

    updateStepLinkStatus();
    renderStepList();
    renderStepEditPanel();
    showToast('Pushed current step to selected linked step.');
  } catch (err) {
    console.error(err);
    showToast('Failed to push current step: ' + (err.message || err), true);
  }
}

// ── Move step ────────────────────────────────────────────────
function moveStep(delta) {
  if (activeStepIndex === null) return;
  const newIdx = activeStepIndex + delta;
  if (newIdx < 0 || newIdx >= editorSteps.length) return;

  moveStepToIndex(activeStepIndex, newIdx);
}

function moveStepToIndex(fromIdx, toIdx) {
  if (fromIdx === null || fromIdx === undefined) return;
  if (toIdx === null || toIdx === undefined) return;
  if (fromIdx < 0 || fromIdx >= editorSteps.length) return;
  if (toIdx < 0 || toIdx >= editorSteps.length) return;
  if (fromIdx === toIdx) return;

  saveActiveStepToState();

  const activeStep = activeStepIndex !== null ? editorSteps[activeStepIndex] : null;
  const moved = editorSteps.splice(fromIdx, 1)[0];
  editorSteps.splice(toIdx, 0, moved);
  renumberStepTitlesAfterReorder();

  if (activeStep) {
    activeStepIndex = editorSteps.indexOf(activeStep);
  } else {
    activeStepIndex = toIdx;
  }

  renderStepList();
  renderStepEditPanel();
}

function renumberStepTitlesAfterReorder() {
  editorSteps.forEach(function(step) {
    if (!step || typeof step.stepTitle !== 'string') return;
    step.stepTitle = getDisplayTitleWithoutLeadingNumbering(step.stepTitle);
  });
}

// ── Save pattern to Firestore ────────────────────────────────
async function savePattern() {
  saveActiveStepToState();

  const name     = document.getElementById('editor-pattern-name').value.trim();
  const modality = document.getElementById('editor-modality').value;
  const rvuFields = readEditorRvuFields();

  if (!name) {
    showToast('Please enter a pattern name.', true);
    document.getElementById('editor-pattern-name').focus();
    return;
  }

  const btn = document.getElementById('btn-editor-save');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  try {
    const stepsForStorage = await prepareStepsForStorage(editorSteps);

    if (editingPatternId) {
      var existingPattern = (_allPatternsRef || []).find(function(p) {
        return p && String(p.id || '') === String(editingPatternId);
      });
      await updatePattern(editorUid, editingPatternId, {
        name: name,
        modality: modality,
        goalSeconds: existingPattern ? existingPattern.goalSeconds : null,
        rvu: rvuFields.rvu,
        rvuStudy: rvuFields.rvuStudy,
        steps: stepsForStorage
      });
      showToast('Pattern updated.');
      if (typeof rememberStepForPattern === 'function') {
        rememberStepForPattern(editingPatternId, activeStepIndex);
      }
    } else {
      const newPatternId = await createPattern(editorUid, { name, modality, rvu: rvuFields.rvu, rvuStudy: rvuFields.rvuStudy, steps: stepsForStorage });
      showToast('Pattern created.');
    }
    closeEditor();
  } catch (err) {
    console.error(err);
    const message = String(err && err.message ? err.message : err || '');
    if (String(err && err.code || '') === 'resource-exhausted') {
      const waitMs = Number(err && err.retryAfterMs);
      const waitText = Number.isFinite(waitMs) && waitMs > 0 ? ` Retry in ${Math.ceil(waitMs / 1000)}s.` : '';
      showToast('Firebase write queue is overloaded.' + waitText, true);
    } else
    if (/exceeds the maximum allowed size|cannot be written because its size/i.test(message)) {
      showToast('Failed to save: pattern is still too large. Try fewer/smaller images in this step.', true);
    } else {
      showToast('Failed to save: ' + message, true);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Pattern';
  }
}

async function prepareStepsForStorage(steps) {
  const srcSteps = Array.isArray(steps) ? steps : [];
  const out = [];

  for (const step of srcSteps) {
    ensureStepId(step);
    const normalizedSections = normaliseStepSectionsForEditor(step && step.sections, step && step.richContent || []);
    const compressedSections = {};

    for (const key of EDITOR_STEP_SECTION_ORDER) {
      compressedSections[key] = await compressRichContentForStorage(normalizedSections[key] || []);
    }

    // Keep legacy field lightweight to avoid duplicating large image payloads.
    const legacySearchPattern = (compressedSections.searchPattern || []).filter(function(chunk) {
      return chunk && chunk.type !== 'image' && chunk.type !== 'subsection';
    });

    const rawStepGoal = Number(step && step.goalSeconds);
    out.push({
      stepTitle: (step && step.stepTitle) || '',
      isRedStep: Boolean(step && step.isRedStep),
      stepId: String((step && step.stepId) || '').trim() || makeStepId(),
      linkedStepId: '',
      linkMeta: null,
      sectionLinks: {},
      sections: compressedSections,
      richContent: legacySearchPattern,
      goalSeconds: Number.isFinite(rawStepGoal) && rawStepGoal > 0 ? Math.round(rawStepGoal) : null
    });
  }

  return out;
}

// editorUid is only set while the pattern editor is open; findings and steps are also saved
// from their own windows, so fall back to the signed-in user. Without a uid the upload fails
// and the image stays embedded, which can push the document past Firestore's 1MB limit.
function getImageUploadUid() {
  if (editorUid) return editorUid;
  const user = typeof appAuth !== 'undefined' && appAuth ? appAuth.currentUser : null;
  return (user && user.uid) || '';
}

async function compressRichContentForStorage(richContent) {
  const chunks = normaliseRichContent(richContent || []);
  const out = [];

  for (const chunk of chunks) {
    if (!chunk) continue;

    if (chunk.type === 'image') {
      if (chunk.url) {
        // Already Storage-backed and unchanged — nothing to (re-)upload.
        out.push({ type: 'image', url: chunk.url, path: chunk.path || '', format: chunk.format || null });
        continue;
      }
      if (!chunk.data) continue;
      let data = chunk.data;
      let format = chunk.format || 'png';
      try {
        data = await compressBase64ImageForStorage(data, format);
        format = 'jpeg';
      } catch (e) {
        // Keep original chunk if compression fails.
      }
      try {
        const uploaded = await uploadImageToStorage(getImageUploadUid(), data, format);
        out.push({ type: 'image', url: uploaded.url, path: uploaded.path, format: format });
      } catch (e) {
        console.warn('Image upload failed, keeping embedded copy:', e);
        out.push({ type: 'image', format: format, data: data });
      }
      continue;
    }

    if (chunk.type === 'divider') {
      out.push({ type: 'divider' });
      continue;
    }

    if (chunk.type === 'subsection') {
      out.push({
        type: 'subsection',
        subsectionId: String(chunk.subsectionId || '').trim() || makeSubsectionId(),
        // Keep the link to the finding's own document. Without it the id is rebuilt from the
        // title, which splits a renamed finding into a second, separate finding.
        findingId: String(chunk.findingId || '').trim(),
        title: chunk.title || '',
        isRedFinding: Boolean(chunk.isRedFinding),
        linkMeta: null,
        content: await compressRichContentForStorage(chunk.content || [])
      });
      continue;
    }

    if (chunk.type === 'list') {
      out.push({
        type: 'list',
        ordered: Boolean(chunk.ordered),
        items: await Promise.all((chunk.items || []).map(function(item) {
          return compressRichContentForStorage(item || []).then(function(content) {
            return { content: content };
          });
        }))
      });
      continue;
    }

    if (chunk.type === 'link') {
      const url = sanitiseEditorLinkUrl(chunk.url || '');
      if (!url && !(chunk.text || '').trim()) continue;
      out.push({ type: 'link', text: chunk.text || url, url: url });
      continue;
    }

    out.push(withRichTextStyle({
      type: 'text',
      text: chunk.text || '',
      bold: Boolean(chunk.bold),
      color: chunk.color || null
    }, chunk));
  }

  return out;
}

function compressBase64ImageForStorage(base64Data, format) {
  return new Promise(function(resolve, reject) {
    const img = new Image();
    img.onload = function() {
      const MAX = 1024;
      let w = img.width;
      let h = img.height;

      if (w > MAX || h > MAX) {
        if (w > h) {
          h = Math.round((h * MAX) / w);
          w = MAX;
        } else {
          w = Math.round((w * MAX) / h);
          h = MAX;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      const pieces = dataUrl.split(',');
      if (pieces.length < 2) {
        reject(new Error('Image compression failed'));
        return;
      }
      resolve(pieces[1]);
    };
    img.onerror = reject;
    img.src = 'data:image/' + (format || 'png') + ';base64,' + base64Data;
  });
}

// ── Formatting helpers ───────────────────────────────────────
function findParentRichEditor(node) {
  let current = node;
  while (current && current !== document.body) {
    if (current.nodeType === 1 && current.classList && current.classList.contains('rich-editor')) return current;
    current = current.parentNode;
  }
  return null;
}

function getActiveRichEditor(preferredEditor) {
  if (preferredEditor && preferredEditor.classList && preferredEditor.classList.contains('rich-editor')) {
    return preferredEditor;
  }

  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const anchorEditor = findParentRichEditor(selection.anchorNode);
    if (anchorEditor) return anchorEditor;
  }

  if (_activeRichEditor && document.body.contains(_activeRichEditor)) {
    return _activeRichEditor;
  }

  return document.getElementById('rich-editor');
}

function setActiveRichEditor(editor) {
  if (!editor || !editor.classList || !editor.classList.contains('rich-editor')) return;
  _activeRichEditor = editor;
}

function attachRichEditorFocusHandlers(editor) {
  if (!editor || editor.dataset.richFocusBound === 'true') return;

  const markActive = function() {
    setActiveRichEditor(editor);
  };

  editor.addEventListener('focus', markActive);
  editor.addEventListener('click', markActive);
  editor.addEventListener('mouseup', markActive);
  editor.addEventListener('keyup', markActive);
  editor.dataset.richFocusBound = 'true';
}

function handleRichEditorKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
    e.preventDefault();
    execFormat('bold', e.currentTarget);
  }
}

function bindRichEditorToolbar(toolbar, editor) {
  if (!toolbar || !editor) return;

  toolbar.addEventListener('mousedown', function(e) {
    e.preventDefault();
    setActiveRichEditor(editor);
  });

  toolbar.querySelectorAll('[data-rich-action], [data-rich-color], [data-rich-list]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      setActiveRichEditor(editor);

      const action = btn.dataset.richAction || '';
      const color = btn.dataset.richColor || '';
      const listKind = btn.dataset.richList || '';
      if (action === 'bold') {
        execFormat('bold', editor);
      } else if (action === 'link') {
        addHyperlinkToSelection(editor);
      } else if (action === 'divider') {
        insertDivider(editor);
      } else if (action === 'size-down') {
        changeFontSize(editor, -1);
      } else if (action === 'size-up') {
        changeFontSize(editor, 1);
      } else if (action === 'align-left' || action === 'align-center' || action === 'align-right') {
        setTextAlign(editor, action.slice('align-'.length));
      } else if (action === 'clear') {
        execRemoveFormat(editor);
      } else if (action === 'image') {
        handlePasteImageFromClipboard();
      } else if (listKind === 'unordered') {
        execList('insertUnorderedList', editor);
      } else if (listKind === 'ordered') {
        execList('insertOrderedList', editor);
      } else if (color) {
        execColor(color, editor);
      }
    });
  });
}

function execFormat(cmd, targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (editor) {
    setActiveRichEditor(editor);
    editor.focus();
  }
  document.execCommand(cmd, false, null);
}

var RICH_SIZE_STEPS = ['small', 'normal', 'large', 'xlarge'];

// Steps the selected text one size smaller (-1) or larger (+1), starting from the size
// where the selection begins.
function changeFontSize(targetEditor, direction) {
  const editor = getActiveRichEditor(targetEditor);
  if (!editor) return;
  setActiveRichEditor(editor);
  editor.focus();

  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed || !editor.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    showToast('Select text first to change its size.', true);
    return;
  }

  const range = sel.getRangeAt(0);
  let startEl = range.startContainer;
  if (startEl.nodeType !== Node.ELEMENT_NODE) startEl = startEl.parentNode;
  const sized = startEl && startEl.closest ? startEl.closest('[data-size]') : null;
  const current = sized && editor.contains(sized) ? sized.dataset.size : 'normal';
  const index = Math.max(0, RICH_SIZE_STEPS.indexOf(current));
  const next = RICH_SIZE_STEPS[Math.min(RICH_SIZE_STEPS.length - 1, Math.max(0, index + direction))];

  applySizeToSelection(editor, range, next);
}

// Sets the size on every text node inside the range. Working per text node (instead of
// wrapping the whole range) keeps selections that span several lines intact.
function applySizeToSelection(editor, range, size) {
  let startNode = range.startContainer;
  let startOffset = range.startOffset;
  let endNode = range.endContainer;
  let endOffset = range.endOffset;

  if (endNode.nodeType === Node.TEXT_NODE && endOffset < endNode.length) {
    endNode.splitText(endOffset);
  }
  if (startNode.nodeType === Node.TEXT_NODE && startOffset > 0) {
    const after = startNode.splitText(startOffset);
    if (endNode === startNode) {
      endNode = after;
      endOffset = after.length;
    }
    startNode = after;
    startOffset = 0;
  }

  const bounds = document.createRange();
  bounds.setStart(startNode, startOffset);
  if (endNode.nodeType === Node.TEXT_NODE) {
    bounds.setEnd(endNode, endNode.length);
  } else {
    bounds.setEnd(endNode, endOffset);
  }

  const nodes = [];
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.length && bounds.intersectsNode(node)) nodes.push(node);
  }
  if (!nodes.length) return;

  nodes.forEach(function(node) {
    let span = node.parentNode;
    const reuse = span && span !== editor && span.nodeName === 'SPAN' && span.childNodes.length === 1;
    if (!reuse) {
      span = document.createElement('span');
      node.parentNode.insertBefore(span, node);
      span.appendChild(node);
    }
    span.style.fontSize = '';
    span.dataset.size = size;
  });

  const sel = window.getSelection();
  const after = document.createRange();
  after.setStartBefore(nodes[0]);
  after.setEndAfter(nodes[nodes.length - 1]);
  sel.removeAllRanges();
  sel.addRange(after);
}

function setTextAlign(targetEditor, align) {
  const editor = getActiveRichEditor(targetEditor);
  if (!editor) return;
  setActiveRichEditor(editor);
  editor.focus();

  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) {
    showToast('Click in the text you want to align first.', true);
    return;
  }

  const commands = { left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' };
  document.execCommand(commands[align] || 'justifyLeft', false, null);
}

// Inserts a horizontal line at the caret (or at the end when the caret is outside the editor).
function insertDivider(targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (!editor) return;
  setActiveRichEditor(editor);
  editor.focus();

  const sel = window.getSelection();
  const caretInEditor = sel && sel.rangeCount && editor.contains(sel.anchorNode);
  if (!caretInEditor) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  if (!document.execCommand('insertHorizontalRule', false, null)) {
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createElement('hr'));
  }

  editor.querySelectorAll('hr').forEach(function(hr) {
    hr.className = 'rich-divider';
    hr.removeAttribute('style');
    hr.removeAttribute('id');
  });

  // Leave an empty line after a trailing line so there is somewhere to keep typing.
  const last = editor.lastChild;
  if (last && last.nodeName === 'HR') {
    const line = document.createElement('div');
    line.appendChild(document.createElement('br'));
    editor.appendChild(line);
    const range = document.createRange();
    range.setStart(line, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function execColor(color, targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (!editor) return;

  setActiveRichEditor(editor);
  editor.focus();

  const colorMap = { red: '#c0392b', green: '#1a7a4a', blue: '#1a5c9e', white: '#ffffff' };
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return;

  const anchorEditor = findParentRichEditor(sel.anchorNode);
  if (anchorEditor && anchorEditor !== editor) return;

  // Wrap selection in a span with data-color
  const range = sel.getRangeAt(0);
  const span = document.createElement('span');
  span.style.color = colorMap[color];
  span.dataset.color = color;
  try {
    range.surroundContents(span);
  } catch (err) {
    document.execCommand('styleWithCSS', false, true);
    document.execCommand('foreColor', false, colorMap[color]);
    editor.querySelectorAll('font[color], span[style*="color"]').forEach(function(node) {
      var nodeColor = (node.dataset && node.dataset.color) || '';
      if (!nodeColor) {
        var styleColor = String((node.style && node.style.color) || '').toLowerCase();
        if (styleColor.indexOf('192, 57, 43') !== -1 || styleColor === '#c0392b' || styleColor === 'rgb(192, 57, 43)') node.dataset.color = 'red';
        if (styleColor.indexOf('26, 122, 74') !== -1 || styleColor === '#1a7a4a' || styleColor === 'rgb(26, 122, 74)') node.dataset.color = 'green';
        if (styleColor.indexOf('26, 92, 158') !== -1 || styleColor === '#1a5c9e' || styleColor === 'rgb(26, 92, 158)') node.dataset.color = 'blue';
        if (styleColor.indexOf('255, 255, 255') !== -1 || styleColor === '#ffffff' || styleColor === 'rgb(255, 255, 255)') node.dataset.color = 'white';
      }
    });
    return;
  }

  const after = document.createRange();
  after.setStartAfter(span);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
}

function execList(cmd, targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (editor) {
    setActiveRichEditor(editor);
    editor.focus();
  }
  document.execCommand(cmd, false, null);
}

function execRemoveFormat(targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (editor) {
    setActiveRichEditor(editor);
    editor.focus();
  }
  document.execCommand('removeFormat', false, null);
  // Also strip any color spans we added
  if (!editor) return;
  editor.querySelectorAll('[data-color]').forEach(span => {
    span.removeAttribute('data-color');
    span.style.color = '';
  });
  editor.querySelectorAll('[data-size]').forEach(span => {
    span.removeAttribute('data-size');
  });
}

function addHyperlinkToSelection(targetEditor) {
  const editor = getActiveRichEditor(targetEditor);
  if (!editor) return;

  setActiveRichEditor(editor);
  editor.focus();

  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    showToast('Select text first to add a hyperlink.', true);
    return;
  }

  const savedRange = selection.getRangeAt(0).cloneRange();

  const selectedEditor = findParentRichEditor(selection.anchorNode);
  if (selectedEditor && selectedEditor !== editor) {
    showToast('Select text inside the active editor first.', true);
    return;
  }

  const existing = findParentAnchor(selection.anchorNode);
  const existingHref = existing ? (existing.getAttribute('href') || '') : '';
  const input = window.prompt('Enter hyperlink URL', existingHref || 'https://');
  if (input === null) return;
  const href = sanitiseEditorLinkUrl(input);
  if (!href) {
    showToast('Enter a valid URL.', true);
    return;
  }

  selection.removeAllRanges();
  selection.addRange(savedRange);

  document.execCommand('createLink', false, href);
  const linkedAnchor = findParentAnchor(selection.anchorNode);
  if (linkedAnchor) {
    linkedAnchor.target = '_blank';
    linkedAnchor.rel = 'noopener noreferrer';
  }
  selection.removeAllRanges();
  editor.focus();
}

function removeHyperlinkFromSelection() {
  const editor = document.getElementById('rich-editor');
  if (!editor) return;
  document.execCommand('unlink', false, null);
  editor.focus();
}

function findParentAnchor(node) {
  let current = node;
  while (current && current !== document.body) {
    if (current.nodeName === 'A') return current;
    current = current.parentNode;
  }
  return null;
}

function sanitiseEditorLinkUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^mailto:/i.test(raw)) return raw;
  if (/^tel:/i.test(raw)) return raw;
  return 'https://' + raw;
}

// ── Image paste ──────────────────────────────────────────────
async function handlePasteImageFromClipboard() {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      for (const mimeType of item.types) {
        if (mimeType.startsWith('image/')) {
          const blob = await item.getType(mimeType);
          insertImageBlob(blob);
          return;
        }
      }
    }
    showToast('No image found in clipboard.', true);
  } catch {
    showToast('Could not read clipboard. Use Ctrl+V to paste directly into the editor.', true);
  }
}

function handleEditorPaste(e) {
  const items = e.clipboardData?.items;
  if (!items) return;
  const targetEditor = e.currentTarget && e.currentTarget.classList && e.currentTarget.classList.contains('rich-editor')
    ? e.currentTarget
    : document.getElementById('rich-editor');
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const blob = item.getAsFile();
      insertImageBlob(blob, targetEditor);
      return;
    }
  }
}

function insertImageBlob(blob, targetEditor) {
  const reader = new FileReader();
  reader.onload = ev => {
    const editor = targetEditor || document.getElementById('rich-editor');
    if (!editor) return;
    const img = document.createElement('img');
    img.src = ev.target.result;
    img.style.cursor = 'pointer';

    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(img);
      range.setStartAfter(img);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      editor.appendChild(img);
    }
  };
  reader.readAsDataURL(blob);
}

// ── Utility ──────────────────────────────────────────────────
function normaliseMultilineText(value) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n');
}

function normaliseListItemContent(item) {
  if (Array.isArray(item)) return normaliseRichContent(item);
  if (item && typeof item === 'object' && Array.isArray(item.content)) {
    return normaliseRichContent(item.content);
  }
  return [];
}

function normaliseImageDataPayload(value) {
  if (typeof value === 'string') {
    var safe = String(value || '').trim();
    var match = safe.match(/^data:image\/[^;]+;base64,(.+)$/i);
    return match ? String(match[1] || '').trim() : safe;
  }
  if (value && typeof value === 'object') {
    if (typeof value.data === 'string') return normaliseImageDataPayload(value.data);
    if (typeof value.base64 === 'string') return normaliseImageDataPayload(value.base64);
    if (typeof value.image_data === 'string') return normaliseImageDataPayload(value.image_data);
    if (typeof value.dataUrl === 'string') return normaliseImageDataPayload(value.dataUrl);
  }
  return '';
}

function normaliseImageFormatValue(format, data) {
  var safeFormat = String(format || '').trim().toLowerCase();
  if (safeFormat) return safeFormat;
  var raw = String(data || '').trim();
  var match = raw.match(/^data:image\/([^;]+);base64,/i);
  if (match && match[1]) return String(match[1]).trim().toLowerCase();
  return 'png';
}

// Storage-backed images carry a url/path reference instead of embedded base64
// bytes. Legacy chunks (still embedded base64) fall back to the old handling.
function buildImageChunk(chunk) {
  var url = String((chunk && chunk.url) || '').trim();
  if (url) {
    return {
      type: 'image',
      url: url,
      path: String((chunk && chunk.path) || '').trim(),
      format: String((chunk && chunk.format) || '').trim().toLowerCase() || null
    };
  }

  var imageData = chunk?.data ?? chunk?.image_data;
  return {
    type: 'image',
    format: normaliseImageFormatValue(chunk?.format || chunk?.image_format, imageData),
    data: normaliseImageDataPayload(imageData)
  };
}

function collapseRedundantRichContentNewlines(chunks) {
  if (!Array.isArray(chunks)) return [];
  const out = [];
  chunks.forEach(function(chunk) {
    if (!chunk || chunk.type !== 'text') {
      out.push(chunk);
      return;
    }

    const text = String(chunk.text || '');
    const isNewlineOnly = /^[\n\r]+$/.test(text.replace(/\r/g, ''));
    if (!isNewlineOnly) {
      out.push(chunk);
      return;
    }

    const prev = out[out.length - 1];
    if (prev && prev.type === 'text' && /^[\n\r]+$/.test(String(prev.text || '').replace(/\r/g, ''))) {
      return;
    }

    out.push({ type: 'text', text: '\n', bold: false, color: null });
  });
  return out;
}

function normaliseRichContent(richContent) {
  if (!Array.isArray(richContent)) return [];

  const normalized = richContent.map(chunk => {
    const type = chunk?.type || (chunk?.image_data || chunk?.data ? 'image' : (chunk?.url ? 'link' : ((chunk?.title || chunk?.name) && Array.isArray(chunk?.content) ? 'subsection' : 'text')));

    if (type === 'image') {
      return buildImageChunk(chunk);
    }

    if (type === 'divider') {
      return { type: 'divider' };
    }

    if (type === 'link') {
      return {
        type: 'link',
        text: normaliseMultilineText(chunk?.text || chunk?.content || chunk?.url || ''),
        url: chunk?.url || ''
      };
    }

    if (type === 'subsection') {
      return {
        type: 'subsection',
        subsectionId: String(chunk?.subsectionId || chunk?.subsection_id || '').trim() || makeSubsectionId(),
        findingId: String(chunk?.findingId || chunk?.finding_id || '').trim(),
        title: normaliseMultilineText(chunk?.title || chunk?.name || ''),
        isRedFinding: Boolean(chunk?.isRedFinding || chunk?.is_red_finding || chunk?.findingRed),
        linkMeta: normaliseSectionLinkMeta(chunk?.linkMeta || chunk?.link_meta || null),
        content: normaliseRichContent(chunk?.content || [])
      };
    }

    if (type === 'list') {
      return {
        type: 'list',
        ordered: Boolean(chunk?.ordered),
        items: Array.isArray(chunk?.items)
          ? chunk.items.map(function(item) {
              return normaliseListItemContent(item);
            })
          : []
      };
    }

    return withRichTextStyle({
      type: 'text',
      text: normaliseMultilineText(chunk?.text || chunk?.content || ''),
      bold: Boolean(chunk?.bold),
      color: chunk?.color || null
    }, chunk);
  });

  return collapseRedundantRichContentNewlines(normalized);
}

function richContentToPlainText(richContent) {
  const chunks = normaliseRichContent(richContent);
  if (!chunks.length) return '';

  return chunks.map(chunk => {
    if (chunk.type === 'image') return '[image]';
    if (chunk.type === 'divider') return '\n────────\n';
    if (chunk.type === 'list') {
      return (chunk.items || []).map(function(item, idx) {
        var itemText = richContentToPlainText(item);
        return (chunk.ordered ? String(idx + 1) + '. ' : '• ') + itemText;
      }).join('\n');
    }
    return chunk.text || '';
  }).join('');
}

function plainTextToRichContent(text) {
  const input = String(text || '').replace(/\r\n/g, '\n');
  if (!input) {
    return [{ type: 'text', text: '', bold: false, color: null }];
  }

  return [{ type: 'text', text: input, bold: false, color: null }];
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
