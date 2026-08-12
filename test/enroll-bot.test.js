'use strict';

const assert = require('assert').strict;
const bot = require('../enroll-bot.js');

let passed = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function fakeAbortController() {
  const listeners = new Set();
  const signal = {
    aborted: false,
    addEventListener(type, listener) {
      if (type === 'abort') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'abort') listeners.delete(listener);
    },
  };
  return {
    signal,
    abort() {
      if (signal.aborted) return;
      signal.aborted = true;
      for (const listener of Array.from(listeners)) listener.call(signal);
      listeners.clear();
    },
  };
}

function snapshot(kind, options) {
  const source = options || {};
  const actions = Object.assign({}, source.actions || {});
  if (kind === 'cart' && !Object.prototype.hasOwnProperty.call(actions, 'proceed')) actions.proceed = 'PROCEED';
  if (kind === 'confirm' && !Object.prototype.hasOwnProperty.call(actions, 'finish')) actions.finish = 'FINISH';
  return Object.assign({
    kind,
    title: '',
    text: '',
    actions,
    termOptions: [],
    resultRows: [],
  }, source, { actions });
}

function makeMachine(documents, clock) {
  const posts = [];
  let index = 0;
  const nowState = clock || { value: 1000 };
  const context = {
    currentDoc: documents[0],
    attempts: 0,
    signal: fakeAbortController().signal,
    async post(doc, action, stage) {
      posts.push({ doc, action, stage });
      index += 1;
      assert.ok(index < documents.length, `unexpected extra POST at stage ${stage}`);
      return documents[index];
    },
  };
  const helpers = {
    classify(value) { return value; },
    validateResults: bot.validateResultSnapshot,
    now() { return nowState.value; },
    async sleep(ms) { nowState.value += ms; },
  };
  return { context, helpers, posts, nowState };
}

function fakeDocument(options) {
  const source = options || {};
  const form = source.peopleSoft ? {
    querySelector(selector) {
      if (selector === 'input[name="ICStateNum"]') return { name: 'ICStateNum' };
      if (selector === 'input[name="ICAction"]') return { name: 'ICAction' };
      return null;
    },
  } : null;
  const stateNum = source.peopleSoft ? { name: 'ICStateNum' } : null;
  const stateAction = source.peopleSoft ? { name: 'ICAction' } : null;
  const frames = source.frames || [];
  return {
    body: { innerText: source.text || '', textContent: source.text || '' },
    title: source.title || '',
    location: { href: source.href || 'https://sis-main.hku.hk/' },
    forms: form ? { win0: form } : {},
    querySelector(selector) {
      if (selector === 'form[name="win0"], form#win0') return form;
      if (selector === 'input[name="ICStateNum"]') return stateNum;
      if (selector === 'input[name="ICAction"]') return stateAction;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'iframe, frame') return frames;
      return [];
    },
  };
}

test('classifies login, blocked, busy, cart, confirm, results, and unknown pages', () => {
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'Sign in to PeopleSoft', hasPasswordInput: true })), 'login');
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'You CANNOT enroll during suspension', actions: { proceed: 'P' } })), 'blocked');
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'The system is currently busy. Please try again later.' })), 'busy');
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'Enrollment Shopping Cart Step 1 of 3', actions: { proceed: 'P' } })), 'cart');
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'Confirm Classes Step 2 of 3', actions: { finish: 'F' } })), 'confirm');
  assert.equal(bot.classifySnapshot(snapshot('ignored', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [{ status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' }],
  })), 'results');
  assert.equal(bot.classifySnapshot(snapshot('ignored', { text: 'Proxy error' })), 'unknown');
});

test('finds a nested same-origin PeopleSoft document instead of the portal shell', () => {
  const peopleSoft = fakeDocument({
    href: 'https://sis-main.hku.hk/psc/sisprod/EMPLOYEE/PSFT_CS/c/SA_LEARNER_SERVICES.SSR_SSENRL_CART.GBL',
    peopleSoft: true,
  });
  const middle = fakeDocument({
    href: 'https://sis-main.hku.hk/psp/sisprod/EMPLOYEE/PSFT_CS/',
    frames: [{ contentDocument: peopleSoft }],
  });
  const shell = fakeDocument({
    href: 'https://sis-main.hku.hk/psp/sisprod/EMPLOYEE/PSFT_CS/',
    frames: [{ contentDocument: middle }],
  });

  const selected = bot.findPeopleSoftDocument(shell, 'https://sis-main.hku.hk', URL);
  assert.ok(selected);
  assert.strictEqual(selected.doc, peopleSoft);
  assert.equal(selected.depth, 2);
});

test('does not select a cross-origin framed document', () => {
  const foreign = fakeDocument({
    href: 'https://example.invalid/embedded',
    peopleSoft: true,
  });
  const shell = fakeDocument({
    frames: [{ contentDocument: foreign }],
  });

  assert.equal(bot.findPeopleSoftDocument(shell, 'https://sis-main.hku.hk', URL), null);
});

test('extracts HKU-style course codes across department lengths', () => {
  assert.deepEqual(bot.extractCourseCodes('CS 1001, CAES-1000 and COMP2119'), ['CS1001', 'CAES1000', 'COMP2119']);
});

test('validates non-empty results and every expected course', () => {
  const good = snapshot('results', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [
      { status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' },
      { status: 'success', courses: ['COMP2121'], message: 'COMP2121 Success' },
    ],
  });
  assert.deepEqual(bot.validateResultSnapshot(good, ['COMP2119', 'COMP2121']).missing, []);
  assert.equal(bot.validateResultSnapshot(good, ['COMP2119', 'COMP2121']).success, true);

  const missing = bot.validateResultSnapshot(good, ['COMP2119', 'COMP2396']);
  assert.equal(missing.verified, false);
  assert.deepEqual(missing.missing, ['COMP2396']);

  const empty = snapshot('results', { text: 'View Enrollment Results Step 3 of 3', resultRows: [] });
  assert.equal(bot.validateResultSnapshot(empty, []).reason, 'empty_results');
});

test('does not call an error or waitlist result a success', () => {
  const mixed = snapshot('results', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [
      { status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' },
      { status: 'waitlist', courses: ['COMP2121'], message: 'COMP2121 Wait List' },
    ],
  });
  const result = bot.validateResultSnapshot(mixed, ['COMP2119', 'COMP2121']);
  assert.equal(result.verified, true);
  assert.equal(result.success, false);
  assert.equal(result.counts.waitlist, 1);
});

test('does not ignore an unexpected failing result row', () => {
  const mixed = snapshot('results', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [
      { status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' },
      { status: 'error', courses: ['COMP2121'], message: 'COMP2121 Error' },
    ],
  });
  const result = bot.validateResultSnapshot(mixed, ['COMP2119']);
  assert.equal(result.verified, true);
  assert.equal(result.success, false);
});

test('requires the selected cart course set to exactly match expectedCourses', () => {
  const cart = snapshot('cart', {
    text: 'Temporary Course List',
    cartRows: [
      { selected: true, courses: ['COMP2119'], message: 'COMP2119' },
      { selected: false, courses: ['COMP2121'], message: 'COMP2121' },
    ],
  });
  assert.equal(bot.validateCartSnapshot(cart, []).verified, true);
  assert.equal(bot.validateCartSnapshot(cart, ['COMP2119']).verified, true);
  assert.deepEqual(bot.validateCartSnapshot(cart, ['COMP2121']).missing, ['COMP2121']);
  const extra = snapshot('cart', {
    cartRows: [
      { selected: true, courses: ['COMP2119'], message: 'COMP2119' },
      { selected: true, courses: ['COMP2121'], message: 'COMP2121' },
    ],
  });
  assert.equal(bot.validateCartSnapshot(extra, ['COMP2119']).verified, false);
  assert.deepEqual(bot.validateCartSnapshot(extra, ['COMP2119']).unexpected, ['COMP2121']);
  assert.equal(bot.validateCartSnapshot(extra, ['COMP2119']).reason, 'unexpected_courses_in_cart');
  assert.equal(bot.validateCartSnapshot(snapshot('cart'), []).verified, false);
});

test('matches terms by label or term code and rejects ambiguous semester labels', () => {
  const options = [
    { value: '2268', label: '2026-27 Sem 1' },
    { value: '2271', label: '2026-27 Sem 2' },
  ];
  assert.equal(bot.chooseTermOption(options, bot.normalizeTermTarget({ termCode: '2271' })).value, '2271');
  assert.equal(bot.chooseTermOption(options, bot.normalizeTermTarget({ term: 0 })).value, '2268');
  assert.equal(bot.chooseTermOption(options, bot.normalizeTermTarget({ termLabel: '2025-26 Sem 1' })), null);
  assert.equal(bot.chooseTermOption(options, bot.normalizeTermTarget({ termLabel: 'Semester 2' })).value, '2271');
  assert.equal(bot.snapshotMatchesTerm({ currentTerm: '2026-27 Sem 2', currentTermCode: '2271' }, bot.normalizeTermTarget({ term: 1 })), true);
  assert.equal(bot.snapshotMatchesTerm({ currentTerm: '2026-27 Semester 2' }, bot.normalizeTermTarget({ termLabel: '2026-27 Sem 2' })), true);
  assert.equal(bot.snapshotMatchesTerm({ currentTerm: '2025-26 Sem 1' }, bot.normalizeTermTarget({ termLabel: '2026-27 Sem 1' })), false);
  assert.equal(bot.chooseTermOption([
    { value: '1', label: '2025-26 Sem 1' },
    { value: '2', label: '2026-27 Sem 1' },
  ], bot.normalizeTermTarget({ term: 0 })), null);
});

test('rejects local-time timestamps and accepts explicit timezones', () => {
  assert.throws(() => bot.normalizeConfig({ openTime: '2026-08-18T10:00:00' }), (error) => error.code === 'INVALID_CONFIG');
  const config = bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    termLabel: '2026-27 Sem 1',
    expectedCourses: ['comp2119'],
  });
  assert.equal(config.rounds[0].target.value, '2026-27 Sem 1');
  assert.deepEqual(config.rounds[0].expectedCourses, ['COMP2119']);
  assert.equal(config.rounds[0].requestTimeoutMs, 240000);
  assert.equal(config.rounds[0].leadMs, 0);
  const labeled = bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    termLabel: '2026-27 Sem 2',
    expectedCourses: ['COMP2396'],
  });
  assert.equal(labeled.rounds[0].target.type, 'label');
  assert.equal(labeled.rounds[0].target.value, '2026-27 Sem 2');
  assert.throws(() => bot.normalizeConfig({
    expectedCourses: ['COMP2119'],
    rounds: [
      { openTime: '2026-08-18T10:00:00+08:00', termLabel: '2026-27 Sem 1' },
      { openTime: '2026-08-18T10:10:00+08:00', termLabel: '2026-27 Sem 2' },
    ],
  }), (error) => error.code === 'INVALID_CONFIG');
  assert.throws(() => bot.normalizeConfig({
    rounds: [
      { openTime: '2026-08-18T10:10:00+08:00', termLabel: '2026-27 Sem 2', expectedCourses: ['COMP2396'] },
      { openTime: '2026-08-18T10:00:00+08:00', termLabel: '2026-27 Sem 1', expectedCourses: ['COMP2119'] },
    ],
  }), (error) => error.code === 'INVALID_CONFIG');
  assert.throws(() => bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    termLabel: '2026-27 Sem 1',
  }), (error) => error.code === 'INVALID_CONFIG' && /expectedCourses/.test(error.message));
  assert.throws(() => bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    termLabel: '2026-27 Sem 1',
    expectedCourses: [],
  }), (error) => error.code === 'INVALID_CONFIG' && /expectedCourses/.test(error.message));
  assert.throws(() => bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    term: 0,
    expectedCourses: ['COMP2119'],
  }), (error) => error.code === 'INVALID_CONFIG' && /termLabel|termCode/.test(error.message));
  assert.throws(() => bot.normalizeConfig({
    openTime: '2026-08-18T10:00:00+08:00',
    termLabel: 'Sem 1',
    expectedCourses: ['COMP2119'],
  }), (error) => error.code === 'INVALID_CONFIG' && /完整学年/.test(error.message));
});

test('keeps the newest PeopleSoft document through blocked retries', async () => {
  const cart = snapshot('cart');
  const blocked = snapshot('blocked', { actions: { proceed: 'PROCEED_AGAIN' } });
  const confirm = snapshot('confirm');
  const results = snapshot('results', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [{ status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' }],
  });
  const machine = makeMachine([cart, blocked, confirm, results]);
  const result = await bot.enrollmentStateMachine(machine.context, {
    deadlineAt: 10000,
    retryDelayMs: 500,
    expectedCourses: ['COMP2119'],
  }, machine.helpers);

  assert.equal(result.outcome, 'success');
  assert.equal(machine.posts.length, 3);
  assert.strictEqual(machine.posts[0].doc, cart);
  assert.strictEqual(machine.posts[1].doc, blocked);
  assert.strictEqual(machine.posts[2].doc, confirm);
  assert.deepEqual(machine.posts.map((post) => post.stage), ['proceed', 'proceed', 'finish']);
});

test('login after Proceed is a hard failure and is never treated as done', async () => {
  const machine = makeMachine([snapshot('cart'), snapshot('login')]);
  await assert.rejects(
    bot.enrollmentStateMachine(machine.context, {
      deadlineAt: 10000,
      retryDelayMs: 500,
      expectedCourses: ['COMP2119'],
    }, machine.helpers),
    (error) => error.code === 'SESSION_EXPIRED'
  );
  assert.equal(machine.posts.length, 1);
});

test('unknown page after Proceed stops before Finish', async () => {
  const machine = makeMachine([snapshot('cart'), snapshot('unknown')]);
  await assert.rejects(
    bot.enrollmentStateMachine(machine.context, {
      deadlineAt: 10000,
      retryDelayMs: 500,
      expectedCourses: ['COMP2119'],
    }, machine.helpers),
    (error) => error.code === 'UNEXPECTED_PROCEED_RESPONSE'
  );
  assert.equal(machine.posts.length, 1);
});

test('unknown, busy, blocked, or empty pages after Finish require manual verification', async () => {
  for (const kind of ['unknown', 'busy', 'blocked', 'cart']) {
    const afterFinish = kind === 'blocked'
      ? snapshot(kind, { actions: { finish: 'FINISH_AGAIN' } })
      : snapshot(kind);
    const machine = makeMachine([snapshot('confirm'), afterFinish]);
    await assert.rejects(
      bot.enrollmentStateMachine(machine.context, {
        deadlineAt: 10000,
        retryDelayMs: 500,
        expectedCourses: ['COMP2119'],
      }, machine.helpers),
      (error) => error.code === 'SUBMISSION_STATE_UNKNOWN' && error.submissionUnknown === true
    );
    assert.equal(machine.posts.length, 1, `${kind} response must not replay Finish`);
  }
});

test('busy page after Proceed is not automatically replayed', async () => {
  const machine = makeMachine([snapshot('cart'), snapshot('busy', { actions: { proceed: 'PROCEED_AGAIN' } })]);
  await assert.rejects(
    bot.enrollmentStateMachine(machine.context, {
      deadlineAt: 10000,
      retryDelayMs: 500,
      expectedCourses: ['COMP2119'],
    }, machine.helpers),
    (error) => error.code === 'UNEXPECTED_PROCEED_RESPONSE'
  );
  assert.equal(machine.posts.length, 1);
});

test('results page with no rows after Finish requires manual verification', async () => {
  const machine = makeMachine([
    snapshot('confirm'),
    snapshot('results', { text: 'View Enrollment Results Step 3 of 3', resultRows: [] }),
  ]);
  await assert.rejects(
    bot.enrollmentStateMachine(machine.context, {
      deadlineAt: 10000,
      retryDelayMs: 500,
      expectedCourses: ['COMP2119'],
    }, machine.helpers),
    (error) => error.code === 'SUBMISSION_STATE_UNKNOWN' && error.details.reason === 'empty_results'
  );
  assert.equal(machine.posts.length, 1);
});

test('blocked retry window expires without submitting after the deadline', async () => {
  const blocked = snapshot('blocked', { actions: { proceed: 'PROCEED' } });
  const machine = makeMachine([blocked], { value: 1000 });
  const result = await bot.enrollmentStateMachine(machine.context, {
    deadlineAt: 1000,
    retryDelayMs: 500,
    expectedCourses: ['COMP2119'],
  }, machine.helpers);
  assert.equal(result.outcome, 'window_expired');
  assert.equal(machine.posts.length, 0);
});

test('stale results cannot be accepted as a new round', async () => {
  const machine = makeMachine([snapshot('results', {
    text: 'View Enrollment Results Step 3 of 3',
    resultRows: [{ status: 'success', courses: ['COMP2119'], message: 'COMP2119 Success' }],
  })]);
  await assert.rejects(
    bot.enrollmentStateMachine(machine.context, {
      deadlineAt: 10000,
      retryDelayMs: 500,
      expectedCourses: ['COMP2119'],
    }, machine.helpers),
    (error) => error.code === 'STALE_RESULTS'
  );
  assert.equal(machine.posts.length, 0);
});

test('cancellable delay rejects immediately when stop aborts it', async () => {
  const controller = fakeAbortController();
  const started = Date.now();
  const waiting = bot.cancellableDelay(60000, controller.signal);
  controller.abort();
  await assert.rejects(waiting, (error) => error.code === 'STOPPED');
  assert.ok(Date.now() - started < 1000);
});

test('installed API starts in the background and stop cancels a long wait', async () => {
  class TestAbortController {
    constructor() {
      const controller = fakeAbortController();
      this.signal = controller.signal;
      this.abort = controller.abort;
    }
  }
  const fakeWindow = {
    location: {
      origin: 'https://sis-main.hku.hk',
      protocol: 'https:',
      hostname: 'sis-main.hku.hk',
      href: 'https://sis-main.hku.hk/psp/sisprod/',
    },
    document: {
      hidden: false,
      querySelector() { return null; },
    },
    console: { log() {} },
    performance: { now() { return Date.now(); } },
    AbortController: TestAbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  const api = bot.install(fakeWindow);
  const startedAt = Date.now();
  const started = api.start({
    openTime: '2099-08-18T10:00:00+08:00',
    termLabel: '2099-2100 Sem 1',
    expectedCourses: ['COMP2119'],
  });
  assert.equal(started.started, true);
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal(api.getStatus().status, 'running');
  assert.equal(api.stop().stopped, true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(api.getStatus().status, 'stopped');
});

(async () => {
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      process.stdout.write(`ok ${passed} - ${item.name}\n`);
    } catch (error) {
      process.stderr.write(`not ok ${passed + 1} - ${item.name}\n`);
      process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
      process.exitCode = 1;
      return;
    }
  }
  process.stdout.write(`1..${passed}\n`);
})();
