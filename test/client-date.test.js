const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');

function loadClientScriptContext(sessionStorageValues = {}) {
  const script = fs.readFileSync(path.join(rootDir, 'public/script.js'), 'utf8');
  const sessionStorageData = { ...sessionStorageValues };
  const removedStorageKeys = [];
  const context = {
    console,
    Date,
    Intl,
    Number,
    RegExp,
    String,
    URLSearchParams,
    clearTimeout() {},
    fetch() {},
    localStorage: {
      removeItem() {}
    },
    requestAnimationFrame(callback) {
      return callback();
    },
    sessionStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(sessionStorageData, key)
          ? sessionStorageData[key]
          : null;
      },
      removeItem(key) {
        removedStorageKeys.push(key);
        delete sessionStorageData[key];
      },
      setItem(key, value) {
        sessionStorageData[key] = String(value);
      }
    },
    setTimeout() {},
    window: {
      addEventListener() {},
      location: {
        origin: 'http://localhost'
      },
      setTimeout() {}
    },
    document: {
      addEventListener() {},
      activeElement: null,
      createElement() {
        return {};
      },
      getElementById() {
        return {};
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      }
    }
  };
  context.__sessionStorageData = sessionStorageData;
  context.__removedStorageKeys = removedStorageKeys;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(script, context, { filename: 'public/script.js' });
  return context;
}

function attachClientElements(context, elementValues) {
  const elements = {};
  for (const [id, value] of Object.entries(elementValues)) {
    elements[id] = {
      value: '',
      checked: false,
      textContent: '',
      hidden: false,
      classList: { toggle() {} },
      setAttribute() {},
      ...value
    };
  }
  context.document.getElementById = (id) => {
    if (!elements[id]) {
      elements[id] = {
        value: '',
        checked: false,
        textContent: '',
        hidden: false,
        classList: { toggle() {} },
        setAttribute() {}
      };
    }
    return elements[id];
  };
  return elements;
}

function fromClient(value) {
  return JSON.parse(JSON.stringify(value));
}

test('client date helpers reject ambiguous or rollover date values', () => {
  const client = loadClientScriptContext();

  assert.equal(Number.isNaN(client.parseDateValue('March 1, 2024').getTime()), true);
  assert.equal(Number.isNaN(client.parseDateValue('2024-02-30').getTime()), true);
  assert.equal(Number.isNaN(client.parseDateValue('2024-02-30T10:00:00.000Z').getTime()), true);
  assert.equal(Number.isNaN(client.parseDateValue('2024-02-29T24:00:00.000Z').getTime()), true);
  assert.equal(Number.isNaN(client.parseDateValue('2024-02-29T10:00:00.000+24:00').getTime()), true);
  assert.equal(Number.isNaN(client.parseDateValue('2024-02-29T10:00:00.000+14:01').getTime()), true);
  assert.equal(client.getDateInputValue('2024-02-30'), '');
  assert.equal(client.getDateInputValue('2024-02-30T10:00:00.000Z'), '');
  assert.equal(client.getDateInputValue('2024-02-29T10:00:00.000+14:01'), '');
});

test('client date helpers keep accepted API date values usable', () => {
  const client = loadClientScriptContext();

  assert.equal(Number.isNaN(client.parseDateValue('2024-02-29').getTime()), false);
  assert.equal(client.getDateInputValue('2024-02-29'), '2024-02-29');
  assert.equal(
    client.parseDateValue('2024-02-29T10:00+09:00').toISOString(),
    '2024-02-29T01:00:00.000Z'
  );
  assert.equal(client.getDateInputValue('2024-02-29T10:00+09:00'), '2024-02-29');
  assert.equal(
    client.parseDateValue('2024-02-29T10:00+14:00').toISOString(),
    '2024-02-28T20:00:00.000Z'
  );
  assert.equal(client.formatDate('not-a-date'), 'Not set');
});

test('client auth storage ignores malformed persisted values', () => {
  const client = loadClientScriptContext({
    token: 'not-a-session-token',
    name: 'x'.repeat(81),
    email: 'bad\u0000@example.test',
    viewMode: 'columns'
  });

  assert.equal(vm.runInContext('authToken', client), null);
  assert.equal(vm.runInContext('currentName', client), null);
  assert.equal(vm.runInContext('currentEmail', client), null);
  assert.equal(vm.runInContext('currentView', client), 'grid');
  assert.deepEqual(client.__removedStorageKeys.sort(), ['email', 'name', 'token', 'viewMode']);
});

test('client auth storage normalizes valid persisted values', () => {
  const token = 'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789';
  const client = loadClientScriptContext({
    token: ` ${token} `,
    name: ' Demo\u0000 User ',
    email: ' DEMO@EXAMPLE.TEST ',
    viewMode: 'list'
  });

  assert.equal(vm.runInContext('authToken', client), token.toLowerCase());
  assert.equal(vm.runInContext('currentName', client), 'Demo User');
  assert.equal(vm.runInContext('currentEmail', client), 'demo@example.test');
  assert.equal(vm.runInContext('currentView', client), 'list');
  assert.deepEqual(client.__removedStorageKeys, []);
});

test('client rejects malformed authentication responses before storing them', () => {
  const client = loadClientScriptContext();

  assert.throws(
    () => vm.runInContext("setAuth('bad-token', 'Demo User', 'demo@example.test')", client),
    /Invalid authentication response\./
  );
  assert.equal(vm.runInContext('authToken', client), null);
  assert.equal(client.__sessionStorageData.token, undefined);
});

test('client rejects authentication responses with unusable names', () => {
  const token = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
  const client = loadClientScriptContext();

  assert.throws(
    () => vm.runInContext(`setAuth('${token}', '\\u0000\\u0007', 'demo@example.test')`, client),
    /Invalid authentication response\./
  );
  assert.equal(vm.runInContext('authToken', client), null);
  assert.equal(client.__sessionStorageData.name, undefined);
});

test('client storage writes normalize values and discard invalid ones', () => {
  const token = 'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789';
  const client = loadClientScriptContext();

  vm.runInContext(`setStoredAuth('token', ' ${token} ')`, client);
  assert.equal(client.__sessionStorageData.token, token.toLowerCase());

  vm.runInContext("setStoredAuth('name', ' Demo\\u0000 User ')", client);
  assert.equal(client.__sessionStorageData.name, 'Demo User');

  vm.runInContext("setStoredAuth('viewMode', 'columns')", client);
  assert.equal(client.__sessionStorageData.viewMode, undefined);
  assert.equal(client.__removedStorageKeys.includes('viewMode'), true);
});

test('client response parser normalizes unsafe API error payloads', async () => {
  const client = loadClientScriptContext();

  await assert.rejects(
    vm.runInContext(`parseJsonResponse({
      ok: false,
      status: 500,
      json: async () => ({ error: { nested: 'bad' } })
    })`, client),
    /Request failed with status 500\./
  );

  await assert.rejects(
    vm.runInContext(`parseJsonResponse({
      ok: false,
      status: 400,
      json: async () => ({ error: ' Bad\\u0000\\n message ' })
    })`, client),
    /Bad message/
  );

  await assert.rejects(
    vm.runInContext(`parseJsonResponse({
      ok: false,
      status: 400,
      json: async () => ({ error: 'x'.repeat(250) })
    })`, client),
    (error) => error.message.length === 200
  );
});

test('client response parser rejects invalid JSON on successful API responses', async () => {
  const client = loadClientScriptContext();

  await assert.rejects(
    vm.runInContext(`parseJsonResponse({
      ok: true,
      status: 200,
      json: async () => { throw new Error('Invalid JSON'); }
    })`, client),
    /Invalid server response\./
  );

  const noContent = await vm.runInContext(`parseJsonResponse({
    ok: true,
    status: 204,
    json: async () => { throw new Error('No content'); }
  })`, client);
  assert.deepEqual(fromClient(noContent), {});
});

test('client toast normalizes unsafe message and action metadata', async () => {
  const client = loadClientScriptContext();
  const children = [];
  const classChanges = [];
  let timeoutDelay = null;

  const toast = {
    _innerHTML: '',
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(value) {
      this._innerHTML = value;
      children.length = 0;
    },
    appendChild(child) {
      children.push(child);
    },
    classList: {
      add(value) {
        classChanges.push(`add:${value}`);
      },
      remove(value) {
        classChanges.push(`remove:${value}`);
      }
    }
  };
  client.document.getElementById = (id) => (id === 'toast' ? toast : null);
  client.document.createElement = (tagName) => ({
    tagName,
    textContent: '',
    className: '',
    type: '',
    onclick: null
  });
  client.setTimeout = (callback, delay) => {
    timeoutDelay = delay;
    return 1;
  };
  client.clearTimeout = () => {};

  vm.runInContext(`
    globalThis.__toastRunCount = 0;
    showToast(' Bad\\u0000\\n message ', {
      label: '\\u0000',
      duration: 999999,
      run: () => {
        globalThis.__toastRunCount += 1;
      }
    });
  `, client);

  assert.equal(children[0].textContent, 'Bad message');
  assert.equal(children[1].textContent, 'Undo');
  assert.equal(timeoutDelay, 10000);
  assert.equal(classChanges.includes('add:visible'), true);

  await children[1].onclick();
  assert.equal(vm.runInContext('globalThis.__toastRunCount', client), 1);
  assert.equal(classChanges.includes('remove:visible'), true);

  vm.runInContext("showToast({ nested: 'bad' }, { label: 'Ignored' });", client);
  assert.equal(children.length, 1);
  assert.equal(children[0].textContent, 'Something went wrong.');
});

test('client inline messages normalize unsafe values without blocking clears', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'task-form-error': {},
    'auth-error': {}
  });

  vm.runInContext("setFormError(' Bad\\u0000\\n message ');", client);
  assert.equal(elements['task-form-error'].textContent, 'Bad message');
  assert.equal(elements['task-form-error'].hidden, false);

  vm.runInContext("setAuthMessage({ nested: 'bad' });", client);
  assert.equal(elements['auth-error'].textContent, 'Something went wrong.');
  assert.equal(elements['auth-error'].hidden, false);

  vm.runInContext("setFormError(''); setAuthMessage('');", client);
  assert.equal(elements['task-form-error'].textContent, '');
  assert.equal(elements['task-form-error'].hidden, true);
  assert.equal(elements['auth-error'].textContent, '');
  assert.equal(elements['auth-error'].hidden, true);
});

test('client auth clearing resets workspace modal and filter state', () => {
  const token = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
  const client = loadClientScriptContext({ token, name: 'Demo User', email: 'demo@example.test' });
  const elements = attachClientElements(client, {
    'edit-title': { value: 'Draft title' },
    'edit-desc': { value: 'Draft description' },
    'edit-completed': { checked: false },
    'edit-due-date': { value: '' },
    'edit-priority': { value: 'medium' },
    'task-form-error': { textContent: 'Draft error', hidden: false },
    'save-edit-btn': { disabled: false, textContent: 'Save' },
    'search-input': { value: 'secret search' },
    'filter-select': { value: 'completed' },
    'priority-filter-select': { value: 'high' },
    'sort-select': { value: 'priority' },
    'filter-sort-feedback': { hidden: false, childElementCount: 1 },
    'stat-total': {},
    'stat-active': {},
    'stat-completed': {},
    'stat-overdue': {},
    'stat-due-soon': {},
    'stat-progress-label': {},
    'stat-progress-bar': { style: {} },
    'tab-count-all': {},
    'tab-count-active': {},
    'tab-count-completed': {},
    'tab-count-overdue': {},
    'tab-count-due-soon': {},
    'focus-task-card': { disabled: false },
    'focus-task-title': {},
    'focus-task-meta': {},
    'focus-task-action': {},
    'priority-high-bar': { style: {} },
    'priority-medium-bar': { style: {} },
    'priority-low-bar': { style: {} },
    'priority-summary-text': {},
    'visible-count': {},
    'view-context': {},
    'edit-modal': { style: {}, setAttribute(name, value) { this[name] = value; } },
    'delete-modal': { style: {}, setAttribute(name, value) { this[name] = value; } },
    'discard-modal': { style: {}, setAttribute(name, value) { this[name] = value; } }
  });
  const output = { innerHTML: 'task cards' };
  const taskControls = { hidden: false };
  const taskBoard = { hidden: false, setAttribute() {} };
  const bodyClasses = [];
  client.document.body = {
    classList: {
      add(value) { bodyClasses.push(`add:${value}`); },
      remove(value) { bodyClasses.push(`remove:${value}`); }
    }
  };
  client.document.querySelector = (selector) => {
    if (selector === '.outputData') return output;
    if (selector === '.task-controls') return taskControls;
    if (selector === '.task-board') return taskBoard;
    return null;
  };

  vm.runInContext(`
    currentSearch = 'secret search';
    currentFilter = 'completed';
    currentPriorityFilter = 'high';
    currentSort = 'priority';
    editingTaskId = 42;
    isEditMode = true;
    taskFormInitialSnapshot = 'dirty';
    openModalStack.push('edit-modal', 'delete-modal');
    activeModalId = 'delete-modal';
    clearAuth();
  `, client);

  assert.equal(vm.runInContext('authToken', client), null);
  assert.equal(vm.runInContext('currentSearch', client), '');
  assert.equal(vm.runInContext('currentFilter', client), 'all');
  assert.equal(vm.runInContext('currentPriorityFilter', client), 'all');
  assert.equal(vm.runInContext('currentSort', client), 'createdAt');
  assert.equal(vm.runInContext('editingTaskId', client), null);
  assert.equal(vm.runInContext('isEditMode', client), false);
  assert.equal(vm.runInContext('activeModalId', client), null);
  assert.equal(elements['search-input'].value, '');
  assert.equal(elements['filter-select'].value, 'all');
  assert.equal(elements['priority-filter-select'].value, 'all');
  assert.equal(elements['sort-select'].value, 'createdAt');
  assert.equal(output.innerHTML, '');
  assert.equal(elements['task-form-error'].textContent, '');
  assert.equal(bodyClasses.includes('remove:modal-open'), true);
});

test('client task URL uses normalized search text', () => {
  const client = loadClientScriptContext();

  vm.runInContext("currentSearch = ' Launch\\u0000 plan '; currentFilter = 'all'; currentPriorityFilter = 'all'; currentSort = 'createdAt';", client);
  assert.equal(
    vm.runInContext('buildTasksUrl()', client),
    'http://localhost/tasks?search=Launch+plan&sort=createdAt'
  );

  vm.runInContext("currentSearch = '\\u0000\\u0007';", client);
  assert.equal(vm.runInContext('buildTasksUrl()', client), 'http://localhost/tasks?sort=createdAt');
});

test('client task URL normalizes filter controls before requesting tasks', () => {
  const client = loadClientScriptContext();

  vm.runInContext("currentSearch = ''; currentFilter = 'due-soon'; currentPriorityFilter = ' High '; currentSort = 'PRIORITY';", client);
  assert.equal(
    vm.runInContext('buildTasksUrl()', client),
    'http://localhost/tasks?filter=dueSoon&priority=high&sort=priority'
  );

  vm.runInContext("currentFilter = 'waiting'; currentPriorityFilter = 'urgent'; currentSort = 'random';", client);
  assert.equal(vm.runInContext('buildTasksUrl()', client), 'http://localhost/tasks?sort=createdAt');
});

test('client task view state normalizes filter controls for display', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'filter-select': { value: 'waiting' },
    'priority-filter-select': { value: 'urgent' },
    'sort-select': {
      value: 'random',
      options: [
        { value: 'createdAt', text: 'Newest first' },
        { value: 'priority', text: 'Priority' }
      ],
      selectedOptions: [{ text: 'Random' }]
    }
  });

  vm.runInContext("currentSearch = ''; currentFilter = 'due-soon'; currentPriorityFilter = ' High '; currentSort = 'PRIORITY';", client);
  assert.equal(vm.runInContext('getViewContext()', client), 'Due soon status, High priority, priority.');
  assert.equal(vm.runInContext('hasActiveFilters()', client), true);

  vm.runInContext("currentFilter = 'waiting'; currentPriorityFilter = 'urgent'; currentSort = 'random'; syncControlState();", client);
  assert.equal(elements['filter-select'].value, 'all');
  assert.equal(elements['priority-filter-select'].value, 'all');
  assert.equal(elements['sort-select'].value, 'createdAt');
  assert.equal(vm.runInContext('getViewContext()', client), 'All tasks, newest first.');
  assert.equal(vm.runInContext('hasActiveFilters()', client), false);
});

test('client normalizes malformed task API records before rendering', () => {
  const client = loadClientScriptContext();

  const normalized = fromClient(vm.runInContext(`normalizeClientTask({
    id: '42',
    title: '\\u0000\\u0007',
    description: ' Review\\u0007 notes. ',
    completed: 'true',
    priority: 'urgent',
    dueDate: '2026-02-30',
    createdAt: 'not-a-date',
    updatedAt: '2026-05-12T10:00:00.000Z'
  })`, client));

  assert.deepEqual(normalized, {
    id: 42,
    title: 'Untitled task',
    description: 'Review notes.',
    completed: false,
    priority: 'medium',
    dueDate: null,
    createdAt: '',
    updatedAt: '2026-05-12T10:00:00.000Z'
  });

  assert.equal(vm.runInContext("normalizeClientTask({ id: '42e0' }).id", client), null);
  assert.equal(vm.runInContext("normalizeClientTask({ id: 1, createdAt: '2026-05-12' }).createdAt", client), '');
  assert.equal(
    vm.runInContext("normalizeClientTask({ id: 1, createdAt: '2026-05-12T10:00+09:00' }).createdAt", client),
    '2026-05-12T01:00:00.000Z'
  );
  assert.equal(
    vm.runInContext("normalizeClientTask({ id: 1, dueDate: '2026-05-12T10:00+09:00' }).dueDate", client),
    '2026-05-12T01:00:00.000Z'
  );
});

test('client task card lookup only accepts normalized positive ids', () => {
  const client = loadClientScriptContext();
  const selectors = [];
  const card = {
    classList: { add() {}, remove() {}, toggle() {} },
    focus() {},
    querySelectorAll() {
      return [];
    },
    scrollIntoView() {},
    setAttribute() {}
  };
  client.document.querySelector = (selector) => {
    selectors.push(selector);
    return selector === '[data-task-id="42"]' ? card : null;
  };

  assert.equal(vm.runInContext("scrollToTask('42')", client), true);
  assert.equal(vm.runInContext("scrollToTask('42e0')", client), false);
  vm.runInContext("setTaskActionPending('42\\\"] .other', true)", client);
  assert.deepEqual(selectors, ['[data-task-id="42"]']);
});

test('client normalizes malformed stats API records before rendering', () => {
  const client = loadClientScriptContext();

  const normalized = fromClient(vm.runInContext(`normalizeClientStats({
    total: '4',
    completed: '2',
    active: '9',
    overdue: null,
    dueSoon: 2.5,
    byPriority: {
      high: '3',
      medium: 'bad',
      low: -1
    },
    focusTask: {
      id: '7',
      title: ' Focus\\u0000 task ',
      priority: 'urgent',
      dueDate: '2026-02-30'
    }
  })`, client));

  assert.deepEqual(normalized, {
    total: 4,
    completed: 2,
    active: 2,
    overdue: 0,
    dueSoon: 0,
    byPriority: {
      low: 0,
      medium: 0,
      high: 3
    },
    focusTask: {
      id: 7,
      title: 'Focus task',
      priority: 'medium',
      dueDate: null
    }
  });

  assert.equal(fromClient(vm.runInContext("normalizeClientStats({ focusTask: { id: '7e0' } })", client)).focusTask, null);
  assert.equal(fromClient(vm.runInContext("normalizeClientStats({ total: 1, active: 0, focusTask: { id: '7' } })", client)).focusTask, null);
});

test('client normalized stats keep aggregate counts internally consistent', () => {
  const client = loadClientScriptContext();

  const normalized = fromClient(vm.runInContext(`normalizeClientStats({
    total: 4,
    completed: 3,
    active: 3,
    overdue: 5,
    dueSoon: 5,
    byPriority: {
      high: 3,
      medium: 3,
      low: 3
    }
  })`, client));

  assert.deepEqual(normalized, {
    total: 4,
    completed: 3,
    active: 1,
    overdue: 1,
    dueSoon: 1,
    byPriority: {
      low: 0,
      medium: 1,
      high: 3
    },
    focusTask: null
  });
});

test('client task form validates and submits normalized text fields', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'edit-title': { value: ' Launch\u0000 plan ' },
    'edit-desc': { value: ' Review\u0007 notes. ' },
    'edit-completed': { checked: true },
    'edit-due-date': { value: '2026-05-12' },
    'edit-priority': { value: 'high' }
  });

  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), { ok: true, message: '' });
  assert.deepEqual(fromClient(vm.runInContext('buildTaskFormPayload()', client)), {
    title: 'Launch plan',
    description: 'Review notes.',
    completed: true,
    dueDate: '2026-05-12',
    priority: 'high'
  });

  elements['edit-title'].value = '\u0000\u0007';
  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), {
    ok: false,
    message: 'Title is required.'
  });
});

test('client task form rejects invalid calendar due dates', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'edit-title': { value: 'Calendar check' },
    'edit-desc': { value: 'The date should be a real calendar day.' },
    'edit-completed': { checked: false },
    'edit-due-date': { value: '2026-02-30' },
    'edit-priority': { value: 'medium' }
  });

  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), {
    ok: false,
    message: 'Invalid due date.'
  });

  elements['edit-due-date'].value = ' 2026-02-28 ';
  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), { ok: true, message: '' });
  assert.equal(fromClient(vm.runInContext('buildTaskFormPayload()', client)).dueDate, '2026-02-28');
});

test('client due date sync refreshes task form validity', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'edit-title': { value: 'Calendar check' },
    'edit-desc': { value: 'Invalid dates should disable saving.' },
    'edit-completed': { checked: false },
    'edit-due-date': { value: '2026-02-30' },
    'edit-priority': { value: 'medium' },
    'task-form-error': { textContent: 'Invalid due date.', hidden: false },
    'save-edit-btn': { disabled: false, textContent: 'Save' }
  });

  vm.runInContext('syncDatePresets()', client);
  assert.equal(elements['save-edit-btn'].disabled, true);
  assert.equal(elements['task-form-error'].textContent, 'Invalid due date.');

  elements['edit-due-date'].value = '2026-02-28';
  vm.runInContext('syncDatePresets()', client);
  assert.equal(elements['save-edit-btn'].disabled, false);
  assert.equal(elements['task-form-error'].textContent, '');
});

test('client task form rejects invalid priority values', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'edit-title': { value: 'Priority check' },
    'edit-desc': { value: 'The priority should match the server allowlist.' },
    'edit-completed': { checked: false },
    'edit-due-date': { value: '' },
    'edit-priority': { value: 'urgent' }
  });

  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), {
    ok: false,
    message: 'Invalid priority.'
  });

  elements['edit-priority'].value = ' High ';
  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), { ok: true, message: '' });
  assert.equal(fromClient(vm.runInContext('buildTaskFormPayload()', client)).priority, 'high');

  elements['edit-priority'].value = '';
  assert.deepEqual(fromClient(vm.runInContext('getTaskFormValidation()', client)), { ok: true, message: '' });
  assert.equal(fromClient(vm.runInContext('buildTaskFormPayload()', client)).priority, 'medium');
});

test('client priority sync refreshes task form validity', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'edit-title': { value: 'Priority check' },
    'edit-desc': { value: 'Priority sync should refresh saving state.' },
    'edit-completed': { checked: false },
    'edit-due-date': { value: '' },
    'edit-priority': { value: 'urgent' },
    'task-form-error': { textContent: 'Invalid priority.', hidden: false },
    'save-edit-btn': { disabled: true, textContent: 'Save' }
  });

  vm.runInContext('syncPriorityPicker()', client);
  assert.equal(elements['edit-priority'].value, 'medium');
  assert.equal(elements['save-edit-btn'].disabled, false);
  assert.equal(elements['task-form-error'].textContent, '');
});

test('client CSV cells escape every value consistently', () => {
  const client = loadClientScriptContext();

  assert.equal(vm.runInContext("csvCell('=1+1')", client), "\"'=1+1\"");
  assert.equal(vm.runInContext("csvCell(' leading')", client), "\"' leading\"");
  assert.equal(vm.runInContext("csvCell('He said \"go\"')", client), '"He said ""go"""');
  assert.equal(vm.runInContext("csvCell(42)", client), '"42"');
});

test('client signup validation rejects names that normalize to empty', () => {
  const client = loadClientScriptContext();
  const elements = attachClientElements(client, {
    'auth-name': { value: '\u0000\u0007' },
    'auth-email': { value: 'demo@example.test' },
    'auth-password': { value: 'password123' }
  });
  vm.runInContext('isSignupMode = true', client);

  assert.deepEqual(fromClient(vm.runInContext('getAuthFormValidation()', client)), {
    ok: false,
    message: 'Name is required.'
  });

  elements['auth-name'].value = ' Demo\u0000 User ';
  assert.deepEqual(fromClient(vm.runInContext('getAuthFormValidation()', client)), { ok: true, message: '' });
});
