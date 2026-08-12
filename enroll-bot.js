// HKU SIS enrollment assistant v10
//
// Run this file in the top-level sis-main.hku.hk page. The public API is
// installed as window.__enrollBot. In Node.js, pure helpers are exported for
// offline tests; no request is made merely by loading this file.
(function (factory) {
  const library = factory();
  if (typeof module === 'object' && module.exports) module.exports = library;
  if (typeof window !== 'undefined' && window.document) library.install(window);
})(function () {
  'use strict';

  const VERSION = 10;
  const SIS_HOST = 'sis-main.hku.hk';
  const DEFAULTS = Object.freeze({
    requestTimeoutMs: 240000,
    retryWindowMs: 120000,
    retryDelayMs: 1000,
    prepareBeforeMs: 60000,
    syncBeforeMs: 30000,
    warmBeforeMs: 3000,
    leadMs: 0,
  });

  const BLOCKED_RE = /cannot\s+enroll\s+during\s+suspension|outside\s+(?:the\s+)?course\s+selection\s+period|enrollment\s+is\s+not\s+currently\s+available/i;
  const BUSY_RE = /system\s+is\s+(?:currently\s+)?busy|service\s+temporarily\s+unavailable|temporarily\s+unable\s+to\s+process|server\s+is\s+too\s+busy|please\s+try\s+again\s+later/i;
  const LOGIN_RE = /sign\s+in\s+to\s+peoplesoft|your\s+peoplesoft\s+connection\s+has\s+expired|session\s+(?:has\s+)?expired|please\s+log\s+in\s+again/i;
  const RESULTS_RE = /view\s+(?:enrollment\s+)?results|enrollment\s+results|step\s*3\s*of\s*3/i;
  const CONFIRM_RE = /confirm\s+(?:your\s+)?classes|step\s*2\s*of\s*3|finish\s+enrolling/i;
  const CART_RE = /enrollment\s+shopping\s+cart|temporary\s+course\s+list|step\s*1\s*of\s*3|proceed\s+to\s+step\s*2/i;

  class BotError extends Error {
    constructor(code, message, details) {
      super(message);
      this.name = 'BotError';
      this.code = code;
      this.details = details || null;
    }
  }

  class SubmissionUnknownError extends BotError {
    constructor(message, details) {
      super('SUBMISSION_STATE_UNKNOWN', message, details);
      this.name = 'SubmissionUnknownError';
      this.submissionUnknown = true;
    }
  }

  function normalizeText(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function testPattern(pattern, value) {
    pattern.lastIndex = 0;
    return pattern.test(value);
  }

  function pageText(doc) {
    if (!doc || !doc.body) return '';
    return normalizeText(doc.body.innerText || doc.body.textContent || '');
  }

  function safeQueryAll(root, selector) {
    try {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    } catch (_) {
      return [];
    }
  }

  function safeQuery(root, selector) {
    try {
      return root.querySelector(selector);
    } catch (_) {
      return null;
    }
  }

  function getForm(doc) {
    if (!doc) return null;
    const named = safeQuery(doc, 'form[name="win0"], form#win0') || (doc.forms && doc.forms.win0) || null;
    if (named) return named;
    return safeQueryAll(doc, 'form').find((form) => (
      safeQuery(form, 'input[name="ICStateNum"]') && safeQuery(form, 'input[name="ICAction"]')
    )) || null;
  }

  function findAction(doc, pattern, idPrefix) {
    const anchors = safeQueryAll(doc, 'a');
    for (const anchor of anchors) {
      const label = normalizeText(anchor.innerText || anchor.textContent || '');
      const image = safeQuery(anchor, 'img');
      const alt = image ? normalizeText(image.alt || image.title || '') : '';
      const href = anchor.getAttribute('href') || '';
      const onclick = anchor.getAttribute('onclick') || '';
      const match = (href + ' ' + onclick).match(/submitAction_[^(]+\([^,]+,\s*['"]([^'"]+)['"]/i);
      const identifier = match ? match[1] : (anchor.name || anchor.id || '');
      if (!identifier) continue;
      if (testPattern(pattern, label) || testPattern(pattern, alt) || (idPrefix && identifier.indexOf(idPrefix) === 0)) {
        return identifier;
      }
    }

    const controls = safeQueryAll(doc, 'input.PSPUSHBUTTON, input[type="submit"], input[type="button"], button[name], button[id]');
    for (const control of controls) {
      const label = normalizeText(control.value || control.innerText || control.textContent || '');
      const identifier = control.name || control.id || '';
      if ((testPattern(pattern, label) || (idPrefix && identifier.indexOf(idPrefix) === 0)) && identifier) {
        return identifier;
      }
    }
    return null;
  }

  function statusFromText(value) {
    const text = normalizeText(value).toLowerCase();
    if (!text) return null;
    if (/not\s+enrolled|\berror\b|\bfail(?:ed|ure)?\b/.test(text)) return 'error';
    if (/wait\s*list/.test(text)) return 'waitlist';
    if (/\bwarning\b/.test(text)) return 'warning';
    if (/\bsuccess(?:ful(?:ly)?)?\b|\benrolled\b/.test(text)) return 'success';
    return null;
  }

  function courseKey(value) {
    return normalizeText(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function extractCourseCodes(value) {
    const matches = String(value || '').toUpperCase().match(/\b[A-Z]{2,6}\s*[- ]?\s*\d{4}[A-Z]?\b/g) || [];
    return Array.from(new Set(matches.map((item) => item.replace(/[\s-]+/g, ''))));
  }

  function parseResultRows(doc) {
    const rows = [];
    const seen = new Set();
    for (const image of safeQueryAll(doc, 'img')) {
      const marker = normalizeText([image.alt, image.title, image.className].filter(Boolean).join(' '));
      const rowElement = typeof image.closest === 'function' ? (image.closest('tr') || image.closest('[role="row"]')) : null;
      const rowText = normalizeText(rowElement ? (rowElement.innerText || rowElement.textContent || '') : '');
      if (!rowText) continue;
      const status = statusFromText(marker) || statusFromText(rowText);
      if (!status) continue;
      const courses = extractCourseCodes(rowText);
      if (!courses.length) continue;
      const key = status + '|' + rowText;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        status,
        courses,
        message: rowText.slice(0, 500),
      });
    }
    return rows;
  }

  function isCheckedControl(control) {
    return control && (control.type === 'checkbox' || control.type === 'radio') ? Boolean(control.checked) : true;
  }

  function parseCartRows(doc) {
    const rows = [];
    const seen = new Set();
    const candidates = safeQueryAll(doc, 'table tr, [role="row"]');
    for (const row of candidates) {
      const text = normalizeText(row.innerText || row.textContent || '');
      const courses = extractCourseCodes(text);
      if (!courses.length) continue;
      const controls = safeQueryAll(row, 'input[type="checkbox"], input[type="radio"]');
      const enrollmentControls = controls.filter((control) => /enrl|enroll|select|chk/i.test([control.name, control.id].filter(Boolean).join(' ')));
      const selected = enrollmentControls.length ? enrollmentControls.some(isCheckedControl) : true;
      const key = courses.join(',') + '|' + text;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ courses, selected, message: text.slice(0, 500) });
    }
    return rows;
  }

  function labelForInput(doc, input) {
    if (input.labels && input.labels.length) {
      const text = normalizeText(Array.prototype.map.call(input.labels, (label) => label.textContent || '').join(' '));
      if (text) return text;
    }
    const id = input.id || '';
    if (id) {
      for (const label of safeQueryAll(doc, 'label')) {
        if ((label.htmlFor || label.getAttribute('for') || '') === id) {
          const text = normalizeText(label.innerText || label.textContent || '');
          if (text) return text;
        }
      }
    }
    const aria = normalizeText(input.getAttribute && input.getAttribute('aria-label'));
    if (aria) return aria;
    const row = typeof input.closest === 'function' ? input.closest('tr') : null;
    if (row) return normalizeText(row.innerText || row.textContent || '');
    const parent = input.parentElement;
    return normalizeText(parent ? (parent.innerText || parent.textContent || '') : '');
  }

  function semesterFromLabel(value) {
    const text = normalizeText(value);
    let match = text.match(/\b(?:semester|sem)\s*([12])\b/i);
    if (!match) match = text.match(/\b([12])(?:st|nd)\s+semester\b/i);
    return match ? Number(match[1]) : null;
  }

  function canonicalTermLabel(value) {
    return normalizeText(value)
      .toLowerCase()
      .replace(/\bsemester\b/g, 'sem')
      .replace(/\s*[-/]\s*/g, '-')
      .replace(/\s+/g, ' ');
  }

  function extractCurrentTerm(text) {
    const match = String(text || '').match(/(?:20\d{2}\s*[-/]\s*\d{2,4}\s+)?(?:semester|sem)\s*[12]\b/i);
    return match ? normalizeText(match[0]) : null;
  }

  function extractTermOptions(doc) {
    const options = [];
    const radios = safeQueryAll(doc, 'input').filter((input) => normalizeText(input.type || (input.getAttribute && input.getAttribute('type'))).toLowerCase() === 'radio');
    for (const input of radios) {
      const label = labelForInput(doc, input);
      const identifier = [input.name, input.id].filter(Boolean).join(' ');
      if (!/term|strm|SSR_DUMMY_RECV1\$sels/i.test(identifier) && semesterFromLabel(label) == null) continue;
      options.push({
        value: String(input.value == null ? '' : input.value),
        label,
        checked: Boolean(input.checked),
        element: input,
      });
    }
    return options;
  }

  function selectedTermCode(doc, options) {
    const selected = options.find((option) => option.checked && option.value);
    if (selected) return selected.value;
    const candidates = safeQueryAll(doc, 'input[type="hidden"][name*="STRM"], select[name*="STRM"]');
    for (const candidate of candidates) {
      if (candidate.value) return String(candidate.value);
    }
    return null;
  }

  function snapshotDocument(doc, hints) {
    const metadata = hints || {};
    const text = pageText(doc);
    const termOptions = extractTermOptions(doc);
    const selected = termOptions.find((option) => option.checked);
    const hasPasswordInput = Boolean(safeQuery(doc, 'input[type="password"], input[name="pwd"], input#pwd'));
    return {
      title: normalizeText(doc && doc.title),
      text,
      hasForm: Boolean(getForm(doc)),
      hasPasswordInput,
      stateFields: {
        ICStateNum: Boolean(safeQuery(doc, 'input[name="ICStateNum"]')),
        ICAction: Boolean(safeQuery(doc, 'input[name="ICAction"]')),
      },
      actions: {
        proceed: findAction(doc, /proceed\s+to\s+step\s*2|^enroll$/i, 'DERIVED_REGFRM1_LINK_ADD_ENRL'),
        finish: findAction(doc, /finish\s+enrolling/i, 'DERIVED_REGFRM1_SSR_PB_SUBMIT'),
        changeTerm: findAction(doc, /change\s+term/i, 'DERIVED_SSS_SCT_SSS_TERM_LINK'),
        continue: findAction(doc, /^continue$/i, 'DERIVED_SSS_SCT_SSR_PB_GO'),
      },
      termOptions,
      currentTerm: selected ? selected.label : (extractCurrentTerm(text) || metadata.termLabel || null),
      currentTermCode: selectedTermCode(doc, termOptions) || metadata.termCode || null,
      cartRows: parseCartRows(doc),
      resultRows: parseResultRows(doc),
    };
  }

  function classifySnapshot(snapshot) {
    const text = normalizeText(snapshot && snapshot.text);
    const title = normalizeText(snapshot && snapshot.title);
    const combined = title + ' ' + text;
    const actions = (snapshot && snapshot.actions) || {};
    const resultRows = (snapshot && snapshot.resultRows) || [];
    const termOptions = (snapshot && snapshot.termOptions) || [];

    if (testPattern(LOGIN_RE, combined) || (snapshot && snapshot.hasPasswordInput && /sign\s*in|log\s*in|user\s*id/i.test(combined))) return 'login';
    if (testPattern(BLOCKED_RE, combined)) return 'blocked';
    if (testPattern(BUSY_RE, combined)) return 'busy';
    if (termOptions.length && (actions.continue || /select\s+(?:a\s+)?term|term\s+selection/i.test(combined))) return 'select_term';
    if (actions.finish && testPattern(CONFIRM_RE, combined)) return 'confirm';
    if (actions.proceed && testPattern(CART_RE, combined)) return 'cart';
    if (actions.proceed && /course\s+selection\s+(?:is\s+)?(?:suspended|period)|cannot\s+enroll/i.test(combined)) return 'blocked';
    if ((resultRows.length && testPattern(RESULTS_RE, combined)) || /step\s*3\s*of\s*3/i.test(combined)) return 'results';
    return 'unknown';
  }

  function normalizeClassifiedSnapshot(value) {
    if (typeof value === 'string') {
      return { kind: value, actions: {}, resultRows: [], text: '', title: '' };
    }
    if (!value || typeof value !== 'object') {
      return { kind: 'unknown', actions: {}, resultRows: [], text: '', title: '' };
    }
    if (!value.kind) value.kind = classifySnapshot(value);
    if (!value.actions) value.actions = {};
    if (!value.resultRows) value.resultRows = [];
    return value;
  }

  function classifyDocument(doc, hints) {
    const snapshot = snapshotDocument(doc, hints);
    snapshot.kind = classifySnapshot(snapshot);
    return snapshot;
  }

  function documentCandidateScore(doc) {
    if (!doc || !doc.body) return -1;
    const snapshot = classifyDocument(doc);
    let score = 0;
    if (getForm(doc)) score += 100;
    if (snapshot.stateFields.ICStateNum) score += 35;
    if (snapshot.stateFields.ICAction) score += 35;
    if (snapshot.termOptions.length) score += 50;
    score += Object.keys(snapshot.actions).filter((key) => Boolean(snapshot.actions[key])).length * 20;
    if (snapshot.kind !== 'unknown') score += 100;
    if (snapshot.hasPasswordInput) score += 25;
    return score;
  }

  function findPeopleSoftDocument(rootDoc, expectedOrigin, URLConstructor) {
    const URLClass = URLConstructor || (typeof URL === 'function' ? URL : null);
    const queue = [{ doc: rootDoc, depth: 0 }];
    const seen = new Set();
    let best = null;

    while (queue.length) {
      const candidate = queue.shift();
      const doc = candidate.doc;
      if (!doc || seen.has(doc)) continue;
      seen.add(doc);

      let href = '';
      try { href = doc.location && doc.location.href ? String(doc.location.href) : ''; } catch (_) { continue; }
      if (href && href !== 'about:blank' && URLClass) {
        let parsed;
        try { parsed = new URLClass(href, expectedOrigin); } catch (_) { continue; }
        if (parsed.origin !== expectedOrigin) continue;
      }

      const score = documentCandidateScore(doc);
      if (score >= 100 && (!best || score > best.score || (score === best.score && candidate.depth > best.depth))) {
        best = { doc, score, depth: candidate.depth, href };
      }

      if (candidate.depth >= 5) continue;
      for (const frame of safeQueryAll(doc, 'iframe, frame')) {
        let child = null;
        try { child = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document) || null; } catch (_) { /* cross-origin */ }
        if (child && !seen.has(child)) queue.push({ doc: child, depth: candidate.depth + 1 });
      }
    }

    return best;
  }

  function normalizeExpectedCourses(value) {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new BotError('INVALID_CONFIG', 'expectedCourses 必须是课程代码数组');
    const courses = [];
    for (const item of value) {
      const raw = typeof item === 'object' && item ? item.code : item;
      const label = normalizeText(raw).toUpperCase();
      if (!label) throw new BotError('INVALID_CONFIG', 'expectedCourses 不能包含空值');
      if (!courses.some((course) => courseKey(course) === courseKey(label))) courses.push(label);
    }
    return courses;
  }

  function normalizeTermTarget(round) {
    if (round && round.termCode != null) {
      const value = normalizeText(round.termCode);
      if (!value) throw new BotError('INVALID_CONFIG', 'termCode 不能为空');
      return { type: 'code', value, description: 'term code ' + value };
    }
    if (round && round.termLabel != null) {
      const value = normalizeText(round.termLabel);
      if (!value) throw new BotError('INVALID_CONFIG', 'termLabel 不能为空');
      return { type: 'label', value, semester: semesterFromLabel(value), description: value };
    }

    const raw = round && Object.prototype.hasOwnProperty.call(round, 'term') ? round.term : 0;
    if (Number.isInteger(raw) && (raw === 0 || raw === 1)) {
      return { type: 'semester', semester: raw + 1, description: 'Sem ' + (raw + 1), legacyIndex: raw };
    }
    if (typeof raw === 'string') {
      const value = normalizeText(raw);
      if (/^\d+$/.test(value)) return { type: 'code', value, description: 'term code ' + value };
      const semester = semesterFromLabel(value);
      return { type: 'label', value, semester, description: value };
    }
    throw new BotError('INVALID_CONFIG', 'term 只支持 0、1、学期标签或 term code');
  }

  function chooseTermOption(options, target) {
    const candidates = [];
    for (const option of options || []) {
      let score = 0;
      if (target.type === 'code' && option.value === target.value) score = 100;
      if (target.type === 'label') {
        const actual = canonicalTermLabel(option.label);
        const wanted = canonicalTermLabel(target.value);
        if (actual === wanted) score = Math.max(score, 90);
        else if (actual.indexOf(wanted) !== -1 || wanted.indexOf(actual) !== -1) score = Math.max(score, 75);
      }
      if (target.type === 'semester' && target.semester && semesterFromLabel(option.label) === target.semester) score = Math.max(score, 60);
      if (score) candidates.push({ option, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (!candidates.length) return null;
    if (candidates.length > 1 && candidates[0].score === candidates[1].score) return null;
    return candidates[0].option;
  }

  function snapshotMatchesTerm(snapshot, target) {
    if (!snapshot || !target) return false;
    if (target.type === 'code') {
      return String(snapshot.currentTermCode || '') === target.value || normalizeText(snapshot.currentTerm).indexOf(target.value) !== -1;
    }
    const actual = normalizeText(snapshot.currentTerm);
    if (target.type === 'label') {
      const a = canonicalTermLabel(actual);
      const b = canonicalTermLabel(target.value);
      if (a && (a === b || a.indexOf(b) !== -1 || b.indexOf(a) !== -1)) return true;
      return false;
    }
    return Boolean(target.semester && semesterFromLabel(actual) === target.semester);
  }

  function validateResultSnapshot(snapshot, expectedCourses) {
    const expected = normalizeExpectedCourses(expectedCourses);
    const rows = (snapshot && snapshot.resultRows) || [];
    const counts = { success: 0, error: 0, warning: 0, waitlist: 0 };
    for (const row of rows) {
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) counts[row.status] += 1;
    }

    if (classifySnapshot(snapshot) !== 'results') {
      return { verified: false, success: false, reason: 'not_results_page', counts, rows };
    }
    if (!rows.length) {
      return { verified: false, success: false, reason: 'empty_results', counts, rows };
    }

    const courses = expected.map((course) => {
      const key = courseKey(course);
      const matchingRows = rows.filter((row) => {
        if ((row.courses || []).some((candidate) => courseKey(candidate) === key)) return true;
        return courseKey(row.message).indexOf(key) !== -1;
      });
      return {
        course,
        found: matchingRows.length > 0,
        success: matchingRows.some((row) => row.status === 'success'),
        statuses: Array.from(new Set(matchingRows.map((row) => row.status))),
      };
    });
    const missing = courses.filter((course) => !course.found).map((course) => course.course);
    const verified = expected.length ? missing.length === 0 : true;
    const success = verified
      && rows.every((row) => row.status === 'success')
      && (!expected.length || courses.every((course) => course.success && course.statuses.every((status) => status === 'success')));

    return {
      verified,
      success,
      reason: verified ? null : 'expected_courses_missing',
      missing,
      courses,
      counts,
      rows,
    };
  }

  function cartCourseCodes(snapshot) {
    const source = snapshot && (snapshot.cartRows || snapshot.rows);
    if (Array.isArray(source)) {
      const selectedRows = source.filter((row) => {
        if (!row || typeof row !== 'object') return true;
        if (!Object.prototype.hasOwnProperty.call(row, 'selected')) return true;
        return row.selected !== false;
      });
      return Array.from(new Set(selectedRows.flatMap((row) => {
        if (typeof row === 'string') return extractCourseCodes(row);
        if (Array.isArray(row.courses)) return row.courses.map((course) => normalizeText(course).toUpperCase()).filter(Boolean);
        return extractCourseCodes(row.message || row.text || '');
      })));
    }
    return extractCourseCodes(snapshot && snapshot.text);
  }

  function validateCartSnapshot(snapshot, expectedCourses) {
    const expected = normalizeExpectedCourses(expectedCourses);
    const visibleCourses = cartCourseCodes(snapshot);
    if (!expected.length) {
      return {
        verified: visibleCourses.length > 0,
        reason: visibleCourses.length ? null : 'cart_courses_not_detected',
        expectedCourses: [],
        visibleCourses,
        missing: [],
        unexpected: [],
      };
    }
    const missing = expected.filter((course) => !visibleCourses.some((candidate) => courseKey(candidate) === courseKey(course)));
    const unexpected = visibleCourses.filter((course) => !expected.some((candidate) => courseKey(candidate) === courseKey(course)));
    let reason = null;
    if (missing.length && unexpected.length) reason = 'cart_course_set_mismatch';
    else if (missing.length) reason = 'expected_courses_missing_from_cart';
    else if (unexpected.length) reason = 'unexpected_courses_in_cart';
    return {
      verified: missing.length === 0 && unexpected.length === 0,
      reason,
      expectedCourses: expected,
      visibleCourses,
      missing,
      unexpected,
    };
  }

  function numberOption(value, fallback, name, minimum, maximum) {
    const selected = value == null ? fallback : Number(value);
    if (!Number.isFinite(selected) || selected < minimum || selected > maximum) {
      throw new BotError('INVALID_CONFIG', `${name} 必须在 ${minimum} 到 ${maximum} 之间`);
    }
    return selected;
  }

  function parseOpenTime(value) {
    if (value instanceof Date) value = value.toISOString();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) throw new BotError('INVALID_CONFIG', '每轮都必须提供 openTime');
    const text = value.trim();
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
      throw new BotError('INVALID_CONFIG', 'openTime 必须带明确时区，例如 +08:00 或 Z');
    }
    const timestamp = Date.parse(text);
    if (!Number.isFinite(timestamp)) throw new BotError('INVALID_CONFIG', 'openTime 无法解析: ' + text);
    return timestamp;
  }

  function normalizeConfig(config) {
    if (!config || typeof config !== 'object') throw new BotError('INVALID_CONFIG', 'start(config) 需要配置对象');
    const fallbackRound = { openTime: config.openTime };
    for (const key of ['term', 'termCode', 'termLabel', 'expectedCourses']) {
      if (Object.prototype.hasOwnProperty.call(config, key)) fallbackRound[key] = config[key];
    }
    const inputRounds = Array.isArray(config.rounds) && config.rounds.length
      ? config.rounds
      : [fallbackRound];
    const inheritedExpected = normalizeExpectedCourses(config.expectedCourses);
    const rounds = inputRounds.map((input, index) => {
      if (!input || typeof input !== 'object') throw new BotError('INVALID_CONFIG', `第 ${index + 1} 轮配置无效`);
      const target = normalizeTermTarget(input);
      if (target.type === 'semester') {
        throw new BotError('INVALID_CONFIG', `第 ${index + 1} 轮必须提供完整 termLabel 或 termCode；term: 0/1 无法锁定学年`);
      }
      if (target.type === 'label' && (!target.semester || !/20\d{2}\s*[-/]\s*\d{2,4}/i.test(target.value))) {
        throw new BotError('INVALID_CONFIG', `第 ${index + 1} 轮 termLabel 必须包含完整学年和学期，例如 2026-27 Sem 1`);
      }
      return {
        index,
        openTime: input.openTime,
        openAt: parseOpenTime(input.openTime),
        target,
        expectedCourses: Object.prototype.hasOwnProperty.call(input, 'expectedCourses')
          ? normalizeExpectedCourses(input.expectedCourses)
          : inheritedExpected.slice(),
        requestTimeoutMs: numberOption(input.requestTimeoutMs, config.requestTimeoutMs == null ? DEFAULTS.requestTimeoutMs : config.requestTimeoutMs, 'requestTimeoutMs', 30000, 600000),
        retryWindowMs: numberOption(input.retryWindowMs, config.retryWindowMs == null ? DEFAULTS.retryWindowMs : config.retryWindowMs, 'retryWindowMs', 0, 600000),
        retryDelayMs: numberOption(input.retryDelayMs, config.retryDelayMs == null ? DEFAULTS.retryDelayMs : config.retryDelayMs, 'retryDelayMs', 500, 30000),
        prepareBeforeMs: numberOption(input.prepareBeforeMs, config.prepareBeforeMs == null ? DEFAULTS.prepareBeforeMs : config.prepareBeforeMs, 'prepareBeforeMs', 0, 3600000),
        syncBeforeMs: numberOption(input.syncBeforeMs, config.syncBeforeMs == null ? DEFAULTS.syncBeforeMs : config.syncBeforeMs, 'syncBeforeMs', 0, 300000),
        warmBeforeMs: numberOption(input.warmBeforeMs, config.warmBeforeMs == null ? DEFAULTS.warmBeforeMs : config.warmBeforeMs, 'warmBeforeMs', 0, 30000),
        leadMs: numberOption(input.leadMs, config.leadMs == null ? DEFAULTS.leadMs : config.leadMs, 'leadMs', 0, 2000),
      };
    });
    for (const round of rounds) {
      if (!round.expectedCourses.length) {
        throw new BotError('INVALID_CONFIG', `第 ${round.index + 1} 轮必须提供非空 expectedCourses，脚本不会在未知课程集合上提交`);
      }
    }
    if (rounds.length > 1 && inheritedExpected.length && inputRounds.some((input) => !Object.prototype.hasOwnProperty.call(input, 'expectedCourses'))) {
      throw new BotError('INVALID_CONFIG', '多学期任务必须在每个 round 内分别设置 expectedCourses，不能共用顶层课程清单');
    }
    for (let index = 1; index < rounds.length; index += 1) {
      if (rounds[index].openAt < rounds[index - 1].openAt) {
        throw new BotError('INVALID_CONFIG', 'rounds 必须按 openTime 从早到晚排列');
      }
    }
    return { rounds };
  }

  function stoppedError() {
    return new BotError('STOPPED', '任务已停止');
  }

  function cancellableDelay(ms, signal, timers) {
    if (signal && signal.aborted) return Promise.reject(stoppedError());
    if (ms <= 0) return Promise.resolve();
    const timerApi = timers || { setTimeout, clearTimeout };
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = timerApi.setTimeout(() => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        if (settled) return;
        settled = true;
        timerApi.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(stoppedError());
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function sleepUntil(timestamp, signal, now, timers) {
    const clock = now || Date.now;
    while (true) {
      const remaining = timestamp - clock();
      if (remaining <= 0) return;
      const slice = remaining > 1000 ? Math.min(remaining - 250, 30000) : Math.min(remaining, 25);
      await cancellableDelay(Math.max(1, slice), signal, timers);
    }
  }

  function serializeError(error) {
    return {
      code: error && error.code ? error.code : 'UNEXPECTED_ERROR',
      message: normalizeText(error && error.message ? error.message : error),
      submissionUnknown: Boolean(error && error.submissionUnknown),
      details: error && error.details ? error.details : null,
    };
  }

  function checkKnownPage(snapshot, context) {
    if (snapshot.kind === 'login') throw new BotError('SESSION_EXPIRED', `${context}: SIS 登录态已失效`);
    if (snapshot.kind === 'busy') throw new BotError('SIS_BUSY', `${context}: SIS 返回系统繁忙页`);
    if (snapshot.kind === 'unknown') throw new BotError('UNKNOWN_PAGE', `${context}: 无法识别 PeopleSoft 页面，已停止`);
  }

  async function enrollmentStateMachine(context, options, helpers) {
    const classify = helpers.classify;
    const validateResults = helpers.validateResults;
    const now = helpers.now || Date.now;
    const sleep = helpers.sleep;
    const expectedCourses = normalizeExpectedCourses(options && options.expectedCourses);
    if (!expectedCourses.length) {
      throw new BotError('INVALID_CONFIG', '报名状态机必须提供非空 expectedCourses，拒绝提交未知课程集合');
    }
    let snapshot = normalizeClassifiedSnapshot(classify(context.currentDoc));
    let stage;

    if (now() > options.deadlineAt) {
      return { outcome: 'window_expired', verified: false, attempts: context.attempts || 0 };
    }
    if (snapshot.kind === 'results') throw new BotError('STALE_RESULTS', '当前已是旧的 View Results 页，拒绝把旧结果当作本轮结果');
    if (snapshot.kind === 'login') throw new BotError('SESSION_EXPIRED', 'SIS 登录态已失效');
    if (snapshot.kind === 'unknown') throw new BotError('UNKNOWN_PAGE', '无法识别报名起始页面');
    if (snapshot.kind === 'busy') throw new BotError('SIS_BUSY', '报名前 SIS 已经返回繁忙页，缺少可确认的新 PeopleSoft 状态');

    if (snapshot.kind === 'confirm' && snapshot.actions.finish) stage = 'finish';
    else if ((snapshot.kind === 'cart' || snapshot.kind === 'blocked') && snapshot.actions.proceed) stage = 'proceed';
    else throw new BotError('ACTION_NOT_FOUND', '当前页面没有可安全执行的 Proceed 或 Finish 动作');

    while (true) {
      if (context.signal && context.signal.aborted) throw stoppedError();
      const isWaitingPage = snapshot.kind === 'blocked';
      if (isWaitingPage) {
        if (now() >= options.deadlineAt) {
          return { outcome: 'window_expired', verified: false, attempts: context.attempts || 0, lastPage: snapshot.kind };
        }
        if ((context.attempts || 0) > 0) {
          await sleep(Math.min(options.retryDelayMs, Math.max(1, options.deadlineAt - now())), context.signal);
        }
      }

      const action = snapshot.actions && snapshot.actions[stage];
      if (!action) {
        throw new BotError('ACTION_NOT_FOUND', `${snapshot.kind} 页面缺少 ${stage === 'finish' ? 'Finish Enrolling' : 'Proceed'} 动作`);
      }

      context.attempts = (context.attempts || 0) + 1;
      if (helpers.onAttempt) helpers.onAttempt(stage, context.attempts);
      const previousDoc = context.currentDoc;
      const nextDoc = await context.post(previousDoc, action, stage);
      context.currentDoc = nextDoc;
      snapshot = normalizeClassifiedSnapshot(classify(nextDoc));

      if (stage === 'proceed') {
        if (snapshot.kind === 'confirm') {
          stage = 'finish';
          continue;
        }
        if (snapshot.kind === 'blocked') continue;
        if (snapshot.kind === 'login') throw new BotError('SESSION_EXPIRED', 'Proceed 后登录态失效，已停止');
        throw new BotError('UNEXPECTED_PROCEED_RESPONSE', `Proceed 后得到 ${snapshot.kind} 页面；未执行 Finish`);
      }

      if (snapshot.kind === 'results') {
        const validation = validateResults(snapshot, expectedCourses);
        if (!validation.verified) {
          throw new SubmissionUnknownError('已到 View Results，但无法严格核对结果；请查询 Enrollment Status，禁止自动重放', {
            reason: validation.reason,
            missing: validation.missing || [],
          });
        }
        return {
          outcome: validation.success ? 'success' : 'completed_with_errors',
          verified: true,
          success: validation.success,
          attempts: context.attempts,
          results: validation,
        };
      }
      throw new SubmissionUnknownError(`Finish Enrolling 后得到 ${snapshot.kind} 页面，报名结果未知；请查询 Enrollment Status，禁止自动重放`, {
        pageKind: snapshot.kind,
      });
    }
  }

  function install(win) {
    if (win.__enrollBot && win.__enrollBot.__v === VERSION) return win.__enrollBot;
    if (win.__enrollBot && typeof win.__enrollBot.stop === 'function') {
      try { win.__enrollBot.stop(); } catch (_) { /* best effort when replacing an older version */ }
    }

    const origin = win.location.origin;
    const documentMeta = new WeakMap();
    const logs = [];
    let activeTask = null;
    let api = null;

    function log() {
      const parts = Array.prototype.slice.call(arguments).map((item) => typeof item === 'string' ? item : JSON.stringify(item));
      const line = new Date().toISOString() + ' ' + parts.join(' ');
      logs.push(line);
      if (logs.length > 500) logs.shift();
      if (api) api.lastLog = line;
      if (win.console && win.console.log) win.console.log.apply(win.console, ['[enroll-bot]'].concat(parts));
    }

    function inspectDocument(doc) {
      return classifyDocument(doc, documentMeta.get(doc));
    }

    function assertSISOrigin() {
      if (win.location.protocol !== 'https:' || win.location.hostname !== SIS_HOST) {
        throw new BotError('WRONG_ORIGIN', `必须在 https://${SIS_HOST} 顶层页面运行；当前为 ${origin}`);
      }
    }

    function currentFrameDocument() {
      assertSISOrigin();
      const selected = findPeopleSoftDocument(win.document, origin, win.URL);
      if (!selected || !selected.doc || !selected.doc.body) {
        throw new BotError('IFRAME_NOT_READY', '没找到同源且带 PeopleSoft 状态的内容页面；请确认 Enrollment Add Classes 已加载完成');
      }
      const doc = selected.doc;
      if (selected.href && selected.href !== 'about:blank') {
        const parsed = new win.URL(selected.href, origin);
        documentMeta.set(doc, { url: parsed.href });
      } else {
        documentMeta.set(doc, { url: origin + '/' });
      }
      return doc;
    }

    function baseUrlForDocument(doc) {
      const metadata = documentMeta.get(doc);
      if (metadata && metadata.url) return metadata.url;
      try {
        if (doc.location && doc.location.href && doc.location.href !== 'about:blank') return doc.location.href;
      } catch (_) { /* fall through */ }
      return win.location.href;
    }

    function resolveFormUrl(doc, form) {
      const action = form.getAttribute('action') || baseUrlForDocument(doc);
      const url = new win.URL(action, baseUrlForDocument(doc));
      if (url.origin !== origin || url.protocol !== 'https:') {
        throw new BotError('UNSAFE_FORM_ACTION', `拒绝向非 SIS 同源地址提交表单: ${url.origin}`);
      }
      return url.href;
    }

    function buildFormRequest(doc, action) {
      const form = getForm(doc);
      if (!form) throw new BotError('FORM_NOT_FOUND', '当前页面没有 PeopleSoft win0 表单');
      const params = new win.URLSearchParams(new win.FormData(form));
      params.set('ICAction', action);
      params.set('ICXPos', '0');
      params.set('ICYPos', '0');
      return { url: resolveFormUrl(doc, form), body: params.toString() };
    }

    function linkedController(parentSignal, timeoutMs) {
      const controller = new win.AbortController();
      let timedOut = false;
      const onAbort = () => controller.abort();
      if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = win.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      return {
        controller,
        timedOut: () => timedOut,
        cleanup() {
          win.clearTimeout(timer);
          if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
        },
      };
    }

    async function rawPost(url, body, timeoutMs, signal, stage) {
      const link = linkedController(signal, timeoutMs);
      const started = win.performance.now();
      try {
        const response = await win.fetch(url, {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: link.controller.signal,
        });
        const html = await response.text();
        const responseUrl = response.url || url;
        const parsedUrl = new win.URL(responseUrl, origin);
        if (parsedUrl.origin !== origin) {
          throw new SubmissionUnknownError('POST 被重定向到非同源地址，PeopleSoft 状态未知', { stage });
        }
        if (!response.ok) throw new SubmissionUnknownError(`POST 返回 HTTP ${response.status}，PeopleSoft 状态未知`, { stage, status: response.status });
        const contentType = response.headers && response.headers.get ? (response.headers.get('content-type') || '') : '';
        if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
          throw new SubmissionUnknownError(`POST 返回非 HTML 内容 (${contentType})，PeopleSoft 状态未知`, { stage });
        }
        return { html, url: parsedUrl.href, status: response.status, ms: Math.round(win.performance.now() - started) };
      } catch (error) {
        if (error && error.submissionUnknown) throw error;
        if (signal && signal.aborted) {
          if (stage === 'proceed' || stage === 'finish') {
            throw new SubmissionUnknownError('提交进行中收到停止请求；浏览器已取消等待，但服务器是否处理请求未知。请查询 Enrollment Status，禁止自动重放', { stage });
          }
          throw stoppedError();
        }
        const reason = link.timedOut() ? `POST 超过 ${timeoutMs}ms` : 'POST 网络失败';
        throw new SubmissionUnknownError(`${reason}，服务器是否处理请求未知；请查询 Enrollment Status，禁止自动重放`, {
          stage,
          cause: normalizeText(error && error.message),
        });
      } finally {
        link.cleanup();
      }
    }

    async function postDocument(doc, action, stage, task, timeoutMs) {
      const request = buildFormRequest(doc, action);
      task.phase = 'submitting_' + stage;
      task.updatedAt = new Date().toISOString();
      const response = await rawPost(request.url, request.body, timeoutMs, task.controller.signal, stage);
      const nextDoc = new win.DOMParser().parseFromString(response.html, 'text/html');
      const previousMetadata = documentMeta.get(doc) || {};
      documentMeta.set(nextDoc, Object.assign({}, previousMetadata, { url: response.url }));
      const kind = inspectDocument(nextDoc).kind;
      log(`POST ${stage} -> HTTP ${response.status}, ${response.ms}ms, page=${kind}`);
      return nextDoc;
    }

    async function headSample(signal, timeoutMs) {
      const link = linkedController(signal, timeoutMs || 10000);
      const epochStart = Date.now();
      const perfStart = win.performance.now();
      try {
        const response = await win.fetch(origin + '/favicon.ico?enroll-bot=' + epochStart, {
          method: 'HEAD',
          credentials: 'include',
          cache: 'no-store',
          signal: link.controller.signal,
        });
        const perfEnd = win.performance.now();
        const dateHeader = response.headers && response.headers.get ? response.headers.get('Date') : null;
        const serverSecond = Date.parse(dateHeader || '');
        if (!Number.isFinite(serverSecond)) return null;
        const rtt = perfEnd - perfStart;
        const midpoint = epochStart + rtt / 2;
        return {
          offsetMs: serverSecond + 500 - midpoint,
          uncertaintyMs: 500 + rtt / 2,
          rttMs: rtt,
        };
      } catch (_) {
        if (signal && signal.aborted) throw stoppedError();
        return null;
      } finally {
        link.cleanup();
      }
    }

    async function syncClock(signal) {
      const samples = [];
      for (let i = 0; i < 3; i += 1) {
        const sample = await headSample(signal, 2500);
        if (sample) samples.push(sample);
        if (i < 2) await cancellableDelay(120, signal, win);
      }
      if (!samples.length) return { offsetMs: 0, accuracyMs: null, samples: 0, source: 'client_clock' };
      samples.sort((a, b) => a.offsetMs - b.offsetMs);
      const median = samples[Math.floor(samples.length / 2)];
      const spread = (samples[samples.length - 1].offsetMs - samples[0].offsetMs) / 2;
      return {
        offsetMs: Math.round(median.offsetMs),
        accuracyMs: Math.round(Math.max(median.uncertaintyMs, 500 + spread)),
        samples: samples.length,
        source: 'HTTP Date (one-second resolution)',
      };
    }

    async function warmConnection(signal) {
      await Promise.all([headSample(signal, 1500), headSample(signal, 1500)]);
    }

    function startThrottleDetector(task) {
      let last = win.performance.now();
      const timer = win.setInterval(() => {
        const current = win.performance.now();
        const drift = current - last - 250;
        last = current;
        if (drift > 750) log(`警告：浏览器定时器漂移 ${Math.round(drift)}ms，请保持标签页前台且电脑不休眠`);
      }, 250);
      task.cleanups.push(() => win.clearInterval(timer));
    }

    function publicTermOptions(options) {
      return (options || []).map((option) => ({ value: option.value, label: option.label, checked: option.checked }));
    }

    function preflightDocument(doc, options) {
      const snapshot = inspectDocument(doc);
      const issues = [];
      const warnings = [];
      let formAction = null;
      const form = getForm(doc);
      if (!form) issues.push('缺少 PeopleSoft win0 表单');
      else {
        try { formAction = resolveFormUrl(doc, form); } catch (error) { issues.push(error.message); }
      }
      if (snapshot.kind === 'login') issues.push('SIS 登录态已失效');
      if (snapshot.kind === 'busy') issues.push('SIS 当前返回系统繁忙页');
      if (snapshot.kind === 'unknown' || snapshot.kind === 'results' || snapshot.kind === 'select_term') {
        issues.push(`当前页面为 ${snapshot.kind}，请打开对应学期的 Temporary Course List`);
      }
      const actionable = Boolean(snapshot.actions.proceed || snapshot.actions.finish);
      if (!actionable) issues.push('没找到 Proceed 或 Finish Enrolling 动作');
      if (!snapshot.stateFields.ICStateNum) issues.push('缺少 ICStateNum，不能安全提交 PeopleSoft 状态');
      if (!snapshot.stateFields.ICAction) issues.push('缺少 ICAction，不能确认 PeopleSoft 表单结构');

      const target = options && (Object.prototype.hasOwnProperty.call(options, 'term') || options.termCode != null || options.termLabel != null)
        ? normalizeTermTarget(options)
        : null;
      if (target && !snapshotMatchesTerm(snapshot, target)) issues.push(`当前学期与目标 ${target.description} 不符`);

      const expected = normalizeExpectedCourses(options && options.expectedCourses);
      const cartValidation = validateCartSnapshot(snapshot, expected);
      const visibleCodes = cartValidation.visibleCourses;
      if (snapshot.kind === 'cart' || snapshot.kind === 'blocked' || snapshot.kind === 'confirm') {
        if (!expected.length) {
          issues.push('必须提供非空 expectedCourses 才能严格核对选课车');
        } else {
          if (cartValidation.missing.length) issues.push('选课车中没找到预期课程: ' + cartValidation.missing.join(', '));
          if (cartValidation.unexpected.length) issues.push('选课车中存在未配置课程: ' + cartValidation.unexpected.join(', '));
        }
      }
      if (snapshot.kind === 'blocked') warnings.push('页面显示选课窗口尚未开放；preflight 没有发送请求');

      return {
        ok: issues.length === 0,
        noRequestsSent: true,
        pageKind: snapshot.kind,
        currentTerm: snapshot.currentTerm,
        currentTermCode: snapshot.currentTermCode,
        termOptions: publicTermOptions(snapshot.termOptions),
        formAction,
        stateFields: snapshot.stateFields,
        actions: {
          proceed: Boolean(snapshot.actions.proceed),
          finish: Boolean(snapshot.actions.finish),
          changeTerm: Boolean(snapshot.actions.changeTerm),
          continue: Boolean(snapshot.actions.continue),
        },
        visibleCourses: visibleCodes,
        expectedCourses: expected,
        issues,
        warnings,
      };
    }

    async function ensureTerm(task, round) {
      let snapshot = inspectDocument(task.currentDoc);
      if (snapshot.kind === 'login') throw new BotError('SESSION_EXPIRED', '切换学期前发现 SIS 登录态已失效');
      if (snapshotMatchesTerm(snapshot, round.target) && snapshot.kind !== 'select_term') return snapshot;

      if (snapshot.kind !== 'select_term') {
        if (!snapshot.actions.changeTerm) {
          throw new BotError('CHANGE_TERM_NOT_FOUND', `当前不是 ${round.target.description}，且没找到 Change Term`);
        }
        task.currentDoc = await postDocument(task.currentDoc, snapshot.actions.changeTerm, 'change_term', task, round.requestTimeoutMs);
        snapshot = inspectDocument(task.currentDoc);
      }

      checkKnownPage(snapshot, '打开 Select Term');
      if (snapshot.kind !== 'select_term') throw new BotError('TERM_PAGE_NOT_FOUND', 'Change Term 后没有到达 Select Term 页面');
      const option = chooseTermOption(snapshot.termOptions, round.target);
      if (!option || !option.element) {
        const labels = snapshot.termOptions.map((item) => item.label || item.value).filter(Boolean);
        throw new BotError('TERM_NOT_FOUND', `无法按标签或 term code 唯一匹配 ${round.target.description}`, { availableTerms: labels });
      }
      for (const item of snapshot.termOptions) item.element.checked = item.element === option.element;
      if (!snapshot.actions.continue) throw new BotError('CONTINUE_NOT_FOUND', 'Select Term 页面没有 Continue 动作');
      task.currentDoc = await postDocument(task.currentDoc, snapshot.actions.continue, 'select_term', task, round.requestTimeoutMs);
      const selectedMetadata = documentMeta.get(task.currentDoc) || {};
      documentMeta.set(task.currentDoc, Object.assign({}, selectedMetadata, {
        termCode: option.value || selectedMetadata.termCode || null,
        termLabel: option.label || selectedMetadata.termLabel || null,
      }));
      snapshot = inspectDocument(task.currentDoc);
      checkKnownPage(snapshot, '选择学期');
      if (!snapshotMatchesTerm(snapshot, round.target)) {
        throw new BotError('TERM_MISMATCH', `选择后页面仍不是 ${round.target.description}`);
      }
      return snapshot;
    }

    function taskStatus() {
      if (!activeTask) {
        return { version: VERSION, status: 'idle', running: false, lastLog: api ? api.lastLog : '' };
      }
      return {
        version: VERSION,
        runId: activeTask.id,
        status: activeTask.status,
        running: activeTask.status === 'running' || activeTask.status === 'stopping',
        phase: activeTask.phase,
        currentRound: activeTask.currentRound,
        totalRounds: activeTask.totalRounds,
        attempts: activeTask.attempts,
        sync: activeTask.sync,
        startedAt: activeTask.startedAt,
        updatedAt: activeTask.updatedAt,
        finishedAt: activeTask.finishedAt,
        results: activeTask.results.slice(),
        error: activeTask.error,
        lastLog: api ? api.lastLog : '',
      };
    }

    async function executeTask(task, config) {
      try {
        assertSISOrigin();
        startThrottleDetector(task);
        if (win.document.hidden) log('警告：标签页当前不可见，定时器可能被浏览器节流');

        for (const round of config.rounds) {
          task.currentRound = round.index + 1;
          task.attempts = 0;
          task.phase = 'waiting_to_prepare';
          task.updatedAt = new Date().toISOString();
          const previousOffset = task.sync ? task.sync.offsetMs : 0;
          await sleepUntil(round.openAt - previousOffset - round.prepareBeforeMs, task.controller.signal, Date.now, win);

          if (!task.currentDoc) task.currentDoc = currentFrameDocument();
          task.phase = 'preparing_term';
          await ensureTerm(task, round);
          const preflightOptions = { expectedCourses: round.expectedCourses };
          if (round.target.type === 'code') preflightOptions.termCode = round.target.value;
          else if (round.target.type === 'label') preflightOptions.termLabel = round.target.value;
          else preflightOptions.term = round.target.legacyIndex;
          const preflight = preflightDocument(task.currentDoc, preflightOptions);
          task.preflight = preflight;
          if (!preflight.ok) throw new BotError('PREFLIGHT_FAILED', '启动前只读检查失败: ' + preflight.issues.join('; '));
          log(`第 ${round.index + 1} 轮只读检查通过，目标 ${round.target.description}`);

          task.phase = 'waiting_to_sync';
          await sleepUntil(round.openAt - previousOffset - round.syncBeforeMs, task.controller.signal, Date.now, win);
          task.phase = 'syncing_clock';
          task.sync = await syncClock(task.controller.signal);
          task.updatedAt = new Date().toISOString();
          if (task.sync.accuracyMs == null) log('服务器 Date 对时不可用：本轮使用本机时钟，精度未知');
          else log(`时钟偏差 ${task.sync.offsetMs}ms，估计不确定度 ±${task.sync.accuracyMs}ms（${task.sync.source}）`);

          const fireAt = round.openAt - task.sync.offsetMs - round.leadMs;
          task.phase = 'waiting_to_warm';
          await sleepUntil(fireAt - round.warmBeforeMs, task.controller.signal, Date.now, win);
          task.phase = 'warming_connection';
          await warmConnection(task.controller.signal);
          task.phase = 'waiting_to_fire';
          log(`第 ${round.index + 1} 轮等待 ${new Date(round.openAt).toISOString()}，leadMs=${round.leadMs}`);
          await sleepUntil(fireAt, task.controller.signal, Date.now, win);

          task.phase = 'enrolling';
          const runtime = {
            currentDoc: task.currentDoc,
            signal: task.controller.signal,
            attempts: 0,
            post: (doc, action, stage) => postDocument(doc, action, stage, task, round.requestTimeoutMs),
          };
          const result = await enrollmentStateMachine(runtime, {
            deadlineAt: round.openAt - task.sync.offsetMs + round.retryWindowMs,
            retryDelayMs: round.retryDelayMs,
            expectedCourses: round.expectedCourses,
          }, {
            classify: inspectDocument,
            validateResults: validateResultSnapshot,
            now: Date.now,
            sleep: (ms, signal) => cancellableDelay(ms, signal, win),
            onAttempt(stage, attempts) {
              task.attempts = attempts;
              task.phase = 'submitting_' + stage;
              task.updatedAt = new Date().toISOString();
            },
          });
          task.currentDoc = runtime.currentDoc;
          const publicResult = {
            round: round.index + 1,
            term: round.target.description,
            outcome: result.outcome,
            verified: result.verified,
            success: Boolean(result.success),
            attempts: result.attempts,
            results: result.results || null,
          };
          task.results.push(publicResult);
          if (result.outcome === 'success') log(`第 ${round.index + 1} 轮结果已核验：全部成功`);
          else if (result.outcome === 'completed_with_errors') log(`第 ${round.index + 1} 轮已得到结果页，但存在失败/候补/警告`);
          else log(`第 ${round.index + 1} 轮未完成：${result.outcome}`);
        }

        const allSuccessful = task.results.length === config.rounds.length && task.results.every((result) => result.success);
        task.status = allSuccessful ? 'completed' : 'completed_with_errors';
        task.phase = 'finished';
        log(allSuccessful ? '全部轮次均已严格核验成功' : '全部轮次结束，但至少一轮未成功');
      } catch (error) {
        if (error && error.code === 'STOPPED') {
          task.status = 'stopped';
          task.phase = 'stopped';
          log('任务已停止，等待和在途请求均已取消');
        } else {
          task.error = serializeError(error);
          task.status = error && error.submissionUnknown ? 'unknown' : 'failed';
          task.phase = error && error.submissionUnknown ? 'manual_verification_required' : 'failed';
          log(`${task.status === 'unknown' ? '结果未知' : '任务失败'}：${task.error.message}`);
        }
      } finally {
        for (const cleanup of task.cleanups.splice(0)) {
          try { cleanup(); } catch (_) { /* no-op */ }
        }
        task.finishedAt = new Date().toISOString();
        task.updatedAt = task.finishedAt;
      }
    }

    api = {
      __v: VERSION,
      lastLog: '',
      getLogs() { return logs.slice(); },
      getStatus: taskStatus,
      getResult() {
        const status = taskStatus();
        return { status: status.status, results: status.results || [], error: status.error || null, finishedAt: status.finishedAt || null };
      },
      preflight(options) {
        try {
          assertSISOrigin();
          const report = preflightDocument(currentFrameDocument(), options || {});
          log(`只读 preflight ${report.ok ? '通过' : '失败'}（没有发送请求）`);
          return report;
        } catch (error) {
          const failure = serializeError(error);
          log('只读 preflight 失败：' + failure.message);
          return { ok: false, noRequestsSent: true, error: failure, issues: [failure.message], warnings: [] };
        }
      },
      dryRun(options) {
        log('dryRun 已改为只读 preflight；不会发送 POST');
        return api.preflight(options || {});
      },
      start(config) {
        if (activeTask && (activeTask.status === 'running' || activeTask.status === 'stopping')) {
          return { started: false, reason: 'already_running', status: taskStatus() };
        }
        let normalized;
        try {
          assertSISOrigin();
          normalized = normalizeConfig(config);
        } catch (error) {
          const failure = serializeError(error);
          log('拒绝启动：' + failure.message);
          return { started: false, error: failure };
        }
        const controller = new win.AbortController();
        activeTask = {
          id: `sis-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          status: 'running',
          phase: 'starting',
          currentRound: 0,
          totalRounds: normalized.rounds.length,
          attempts: 0,
          sync: null,
          preflight: null,
          results: [],
          error: null,
          currentDoc: null,
          controller,
          cleanups: [],
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          finishedAt: null,
          promise: null,
        };
        const task = activeTask;
        task.promise = executeTask(task, normalized);
        log(`后台任务已启动，共 ${normalized.rounds.length} 轮；start() 已立即返回`);
        return { started: true, runId: task.id, status: 'running', rounds: normalized.rounds.length };
      },
      stop() {
        if (!activeTask || (activeTask.status !== 'running' && activeTask.status !== 'stopping')) {
          return { stopped: false, reason: 'not_running', status: taskStatus() };
        }
        if (activeTask.status !== 'stopping') {
          activeTask.status = 'stopping';
          activeTask.phase = 'stopping';
          activeTask.updatedAt = new Date().toISOString();
          activeTask.controller.abort();
          log('已请求停止，正在取消等待或网络请求');
        }
        return { stopped: true, status: taskStatus() };
      },
    };

    win.__enrollBot = api;
    log(`enroll-bot v${VERSION} 已加载；先运行 preflight()，它不会发送请求`);
    return api;
  }

  return {
    VERSION,
    BotError,
    SubmissionUnknownError,
    normalizeText,
    statusFromText,
    extractCourseCodes,
    classifySnapshot,
    validateResultSnapshot,
    validateCartSnapshot,
    normalizeTermTarget,
    chooseTermOption,
    snapshotMatchesTerm,
    normalizeConfig,
    cancellableDelay,
    sleepUntil,
    enrollmentStateMachine,
    findPeopleSoftDocument,
    install,
  };
});
