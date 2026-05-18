const API_BASE = window.location.origin;
const TASK_TITLE_MAX_LENGTH = 120;
const TASK_DESCRIPTION_MAX_LENGTH = 1200;
const TASK_PRIORITIES = ['low', 'medium', 'high'];
const TASK_FILTERS = ['all', 'active', 'completed', 'overdue', 'dueSoon'];
const TASK_SORTS = ['createdAt', 'updatedAt', 'title', 'dueDate', 'priority'];
const SEARCH_MAX_LENGTH = 120;
const AUTH_NAME_MAX_LENGTH = 80;
const AUTH_EMAIL_MAX_LENGTH = 254;
const AUTH_PASSWORD_MIN_LENGTH = 8;
const AUTH_PASSWORD_MAX_LENGTH = 512;
const RESPONSE_ERROR_MAX_LENGTH = 200;
const TOAST_MESSAGE_MAX_LENGTH = 200;
const TOAST_ACTION_LABEL_MAX_LENGTH = 40;
const TOAST_MIN_DURATION = 1000;
const TOAST_MAX_DURATION = 10000;
const EMAIL_VALIDATION_REGEX = /^[^\s@\u0000-\u001F\u007F]+@[^\s@\u0000-\u001F\u007F]+\.[^\s@\u0000-\u001F\u007F]+$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

let authToken = getStoredAuth('token');
let currentName = getStoredAuth('name');
let currentEmail = getStoredAuth('email');
let currentTasks = [];
let currentFilter = 'all';
let currentPriorityFilter = 'all';
let currentSort = 'createdAt';
let currentSearch = '';
let currentView = getStoredAuth('viewMode') || 'grid';
let editingTaskId = null;
let isEditMode = false;
let toastTimer = null;
let fetchController = null;
let searchDebounceTimer = null;
let activeModalId = null;
const openModalStack = [];
let lastFocusedElement = null;
let isSignupMode = false;
let isAuthSubmitting = false;
let pendingDeleteResolve = null;
let pendingDiscardResolve = null;
let currentFocusTaskId = null;
let pendingScrollTaskId = null;
let isTaskFormSubmitting = false;
let isDemoSubmitting = false;
let taskFormInitialSnapshot = '';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function byId(id) {
  return document.getElementById(id);
}

function getStoredAuth(key) {
  try {
    const normalized = normalizeStoredAuthValue(key, sessionStorage.getItem(key));
    if (normalized === null) removeStoredAuth(key);
    return normalized;
  } catch (err) {
    return null;
  }
}

function normalizeStoredAuthValue(key, value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (key === 'token') return SESSION_TOKEN_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
  if (key === 'viewMode') return ['grid', 'list'].includes(trimmed) ? trimmed : null;
  if (key === 'name') {
    const name = normalizeClientText(trimmed);
    return name && name.length <= AUTH_NAME_MAX_LENGTH ? name : null;
  }
  if (key === 'email') {
    const email = trimmed.toLowerCase();
    return email.length <= AUTH_EMAIL_MAX_LENGTH && EMAIL_VALIDATION_REGEX.test(email) ? email : null;
  }
  return trimmed;
}

function normalizeClientText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function normalizeSearchQuery(value) {
  return normalizeClientText(value).slice(0, SEARCH_MAX_LENGTH);
}

function normalizeStatusFilter(value) {
  const normalized = String(value ?? '').trim();
  const lower = normalized.toLowerCase();
  if (['duesoon', 'due-soon', 'due_soon', 'due soon'].includes(lower)) return 'dueSoon';
  return TASK_FILTERS.find((filter) => filter.toLowerCase() === lower) || 'all';
}

function normalizePriorityFilter(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return TASK_PRIORITIES.includes(normalized) ? normalized : 'all';
}

function normalizeTaskSort(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return TASK_SORTS.find((sort) => sort.toLowerCase() === normalized) || 'createdAt';
}

function normalizePositiveId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeClientDueDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (DATE_ONLY_PATTERN.test(text)) return isValidDateOnlyValue(text) ? text : null;
  const date = parseDateValue(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeClientDateTime(value) {
  const text = String(value ?? '').trim();
  if (!ISO_DATE_TIME_PATTERN.test(text) || !isValidDateOnlyValue(text.slice(0, 10))) return '';
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function normalizeClientTask(task) {
  const source = task && typeof task === 'object' ? task : {};
  const priority = normalizeTaskPriority(source.priority) || 'medium';
  return {
    id: normalizePositiveId(source.id),
    title: (normalizeClientText(source.title) || 'Untitled task').slice(0, TASK_TITLE_MAX_LENGTH),
    description: normalizeClientText(source.description).slice(0, TASK_DESCRIPTION_MAX_LENGTH),
    completed: source.completed === true,
    priority,
    dueDate: normalizeClientDueDate(source.dueDate),
    createdAt: normalizeClientDateTime(source.createdAt),
    updatedAt: normalizeClientDateTime(source.updatedAt)
  };
}

function normalizeStatCount(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : 0;
  }
  return 0;
}

function normalizeBoundedStatCount(value, max) {
  return Math.min(normalizeStatCount(value), Math.max(0, max));
}

function normalizePriorityStats(byPrioritySource, total) {
  const high = normalizeBoundedStatCount(byPrioritySource.high, total);
  const medium = normalizeBoundedStatCount(byPrioritySource.medium, total - high);
  const low = normalizeBoundedStatCount(byPrioritySource.low, total - high - medium);
  return { low, medium, high };
}

function normalizeClientStats(stats = {}) {
  const source = stats && typeof stats === 'object' ? stats : {};
  const total = normalizeStatCount(source.total);
  const completed = normalizeBoundedStatCount(source.completed, total);
  const active = normalizeBoundedStatCount(source.active, total - completed);
  const byPrioritySource = source.byPriority && typeof source.byPriority === 'object'
    ? source.byPriority
    : {};
  const focusTask = normalizeClientTask(source.focusTask);
  const normalizedFocusTask = active > 0 && focusTask.id !== null
    ? {
      id: focusTask.id,
      title: focusTask.title,
      priority: focusTask.priority,
      dueDate: focusTask.dueDate
    }
    : null;
  return {
    total,
    completed,
    active,
    overdue: normalizeBoundedStatCount(source.overdue, active),
    dueSoon: normalizeBoundedStatCount(source.dueSoon, active),
    byPriority: normalizePriorityStats(byPrioritySource, total),
    focusTask: normalizedFocusTask
  };
}

function setStoredAuth(key, value) {
  try {
    const normalized = normalizeStoredAuthValue(key, value);
    if (normalized === null) {
      removeStoredAuth(key);
      return;
    }
    sessionStorage.setItem(key, normalized);
    localStorage.removeItem(key);
  } catch (err) {
    // Authentication still works for the current page load if browser storage is blocked.
  }
}

function removeStoredAuth(key) {
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
  } catch (err) {
    // Ignore storage failures; the in-memory auth state is already cleared.
  }
}

function fetchWithAuth(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (typeof authToken === 'string') {
    const trimmed = authToken.trim();
    if (trimmed) headers.Authorization = `Bearer ${trimmed}`;
  }
  return fetch(url, { ...options, headers, mode: 'cors', credentials: 'omit' });
}

async function parseJsonResponse(resp, options = {}) {
  const clearOnUnauthorized = options.clearOnUnauthorized !== false;
  const data = await readResponseJson(resp);
  if (resp.status === 401 && clearOnUnauthorized) {
    handleUnauthorizedResponse();
    throwResponseError('Please log in again.', resp.status, data);
  }
  if (!resp.ok) {
    throwResponseError(
      normalizeResponseErrorMessage(data.error, `Request failed with status ${resp.status}.`),
      resp.status,
      data
    );
  }
  return data;
}

async function readResponseJson(resp) {
  try {
    return await resp.json();
  } catch (err) {
    if (resp.ok && resp.status !== 204) {
      throwResponseError('Invalid server response.', resp.status);
    }
    return {};
  }
}

function normalizeResponseErrorMessage(value, fallback = 'Request failed.') {
  if (typeof value !== 'string') return fallback;
  const normalized = normalizeClientText(value)
    .replace(/\s+/g, ' ')
    .slice(0, RESPONSE_ERROR_MAX_LENGTH);
  return normalized || fallback;
}

function throwResponseError(message, status, data = {}) {
  const error = new Error(normalizeResponseErrorMessage(message));
  error.status = status;
  error.data = data;
  throw error;
}

function handleUnauthorizedResponse() {
  clearAuth();
  showAuthModal(false);
}

function showToast(message, action = null) {
  const toast = byId('toast');
  if (!toast) return;
  const normalizedAction = normalizeToastAction(action);
  toast.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = normalizeToastMessage(message);
  toast.appendChild(text);
  if (normalizedAction) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = normalizedAction.label;
    button.onclick = async () => {
      clearTimeout(toastTimer);
      toast.classList.remove('visible');
      await normalizedAction.run();
    };
    toast.appendChild(button);
  }
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  const toastDuration = normalizedAction?.duration ?? 2800;
  toastTimer = setTimeout(() => toast.classList.remove('visible'), toastDuration);
}

function normalizeToastMessage(value) {
  return normalizeUiMessage(value, 'Something went wrong.');
}

function normalizeUiMessage(value, fallback = '') {
  const normalized = normalizeClientText(getToastTextSource(value))
    .replace(/\s+/g, ' ')
    .slice(0, TOAST_MESSAGE_MAX_LENGTH);
  if (normalized) return normalized;
  return value === '' || value === null || value === undefined ? '' : fallback;
}

function normalizeToastAction(action) {
  if (!action || typeof action.run !== 'function') return null;
  const label = normalizeClientText(getToastTextSource(action.label))
    .replace(/\s+/g, ' ')
    .slice(0, TOAST_ACTION_LABEL_MAX_LENGTH) || 'Undo';
  const requestedDuration = Number(action.duration);
  const duration = Number.isFinite(requestedDuration)
    ? Math.min(TOAST_MAX_DURATION, Math.max(TOAST_MIN_DURATION, requestedDuration))
    : 6500;
  return { label, run: action.run, duration };
}

function getToastTextSource(value) {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value && typeof value.message === 'string') return value.message;
  return '';
}

function setLoading(loading) {
  const outputContainer = document.querySelector('.outputData');
  if (!outputContainer) return;
  if (loading) {
    outputContainer.innerHTML = '';
    for (let i = 0; i < 3; i += 1) {
      outputContainer.appendChild(createSkeletonCard());
    }
  }
}

function createSkeletonCard() {
  const skeleton = document.createElement('article');
  skeleton.className = 'output skeleton-card';
  skeleton.setAttribute('aria-hidden', 'true');
  ['title', '', 'short'].forEach((modifier) => {
    const line = document.createElement('div');
    line.className = `skeleton-line${modifier ? ` ${modifier}` : ''}`;
    skeleton.appendChild(line);
  });
  const actions = document.createElement('div');
  actions.className = 'skeleton-actions';
  for (let i = 0; i < 3; i += 1) {
    actions.appendChild(document.createElement('span'));
  }
  skeleton.appendChild(actions);
  return skeleton;
}

function setTaskBoardBusy(isBusy) {
  const taskBoard = document.querySelector('.task-board');
  if (taskBoard) taskBoard.setAttribute('aria-busy', String(isBusy));
}

function setTaskShellVisibility(isVisible) {
  document.querySelector('.task-controls').hidden = !isVisible;
  byId('stats-summary').hidden = !isVisible;
  byId('progress-summary').hidden = !isVisible;
  byId('workload-summary').hidden = !isVisible;
  document.querySelector('.task-board').hidden = !isVisible;
  byId('add-task-btn').hidden = !isVisible;
  byId('quick-add-btn').hidden = !isVisible;
  const feedback = byId('filter-sort-feedback');
  if (feedback) feedback.hidden = !isVisible || feedback.childElementCount === 0;
  byId('workspace-subtitle').textContent = isVisible
    ? `${currentName || 'Your'} workspace is ready.`
    : 'Sign in to load your workspace.';
}

function buildTasksUrl() {
  const params = new URLSearchParams();
  const search = normalizeSearchQuery(currentSearch);
  const filter = normalizeStatusFilter(currentFilter);
  const priorityFilter = normalizePriorityFilter(currentPriorityFilter);
  const sort = normalizeTaskSort(currentSort);
  if (filter !== 'all') params.set('filter', filter);
  if (priorityFilter !== 'all') params.set('priority', priorityFilter);
  if (search) params.set('search', search);
  params.set('sort', sort);
  return `${API_BASE}/tasks?${params.toString()}`;
}

async function fetchAndRenderTasks({ showLoading = true } = {}) {
  if (!checkAuth()) {
    setTaskBoardBusy(false);
    return;
  }
  if (fetchController) {
    fetchController.abort();
  }
  const controller = new AbortController();
  fetchController = controller;
  setTaskBoardBusy(true);
  if (showLoading) setLoading(true);
  try {
    const [tasks, stats] = await Promise.all([
      fetchWithAuth(buildTasksUrl(), { signal: controller.signal }).then(parseJsonResponse),
      fetchWithAuth(`${API_BASE}/tasks/stats`, { signal: controller.signal }).then(parseJsonResponse)
    ]);
    if (controller !== fetchController) return;
    renderTasks(tasks);
    renderStats(stats);
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (err.status === 401) return;
    renderErrorState(err.message || 'Unable to load tasks.');
    showToast(err.message || 'Unable to load tasks.');
  } finally {
    if (controller === fetchController) {
      fetchController = null;
      setTaskBoardBusy(false);
    }
  }
}

function renderErrorState(message) {
  const outputContainer = document.querySelector('.outputData');
  outputContainer.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  const title = document.createElement('strong');
  title.textContent = 'Unable to load tasks';
  const detail = document.createElement('span');
  detail.textContent = normalizeUiMessage(message, 'Unable to load tasks.');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'primary-btn compact';
  retry.textContent = 'Retry';
  retry.onclick = () => fetchAndRenderTasks();
  empty.append(title, detail, retry);
  outputContainer.appendChild(empty);
}

function scheduleFetchAndRenderTasks(delay = 250) {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => fetchAndRenderTasks({ showLoading: false }), delay);
}

function renderTasks(data = []) {
  currentTasks = Array.isArray(data)
    ? data.map(normalizeClientTask).filter((task) => task.id !== null)
    : [];
  const outputContainer = document.querySelector('.outputData');
  outputContainer.innerHTML = '';
  updateFilterSortFeedback();
  updateToolbarAvailability();

  if (!currentTasks.length) {
    renderEmptyState(outputContainer);
    return;
  }

  currentTasks.forEach((task) => {
    const card = document.createElement('article');
    const isOverdue = task.dueDate && !task.completed && getDueDateTime(task.dueDate) < Date.now();
    const priorityValue = task.priority || 'medium';
    card.className = `output ${task.completed ? 'completed' : ''} ${isOverdue ? 'overdue' : ''}`.trim();
    card.dataset.priority = priorityValue;
    card.dataset.taskId = task.id;
    card.tabIndex = -1;
    card.setAttribute('aria-busy', 'false');
    card.setAttribute(
      'aria-label',
      `${task.title}. ${capitalize(priorityValue)} priority. ${getDueDateLabel(task.dueDate, isOverdue)}. ${task.completed ? 'Completed' : isOverdue ? 'Overdue' : 'Active'} task.`
    );

    const badge = document.createElement('span');
    badge.className = `status-badge ${task.completed ? 'completed' : 'active'}`;
    badge.textContent = task.completed ? 'Completed' : isOverdue ? 'Overdue' : 'Active';

    const header = document.createElement('div');
    header.className = 'task-card-header';

    const title = document.createElement('h2');
    title.className = 'task-title';
    title.textContent = task.title;
    header.append(title, badge);

    const desc = document.createElement('p');
    desc.className = 'task-description';
    desc.textContent = task.description;

    const priority = document.createElement('div');
    priority.className = `task-priority priority-${priorityValue}`;
    priority.textContent = `${capitalize(priorityValue)} priority`;

    const dueDate = document.createElement('div');
    dueDate.className = 'task-due-date';
    dueDate.textContent = getDueDateLabel(task.dueDate, isOverdue);
    if (isOverdue) dueDate.classList.add('overdue');
    if (!isOverdue && isDueSoon(task.dueDate)) dueDate.classList.add('due-soon');

    const timestamps = document.createElement('div');
    timestamps.className = 'task-timestamp';
    timestamps.textContent = `Created ${formatDateTime(task.createdAt)} | Updated ${formatDateTime(task.updatedAt)}`;

    const actions = document.createElement('div');
    actions.className = 'task-actions';
    actions.append(
      buildTaskButton(
        task.completed ? 'Reopen' : 'Complete',
        'toggle',
        () => toggleComplete(task.id),
        `${task.completed ? 'Reopen' : 'Complete'} ${task.title}`
      ),
      buildTaskButton('Edit', 'edit', () => openEditModal(task), `Edit ${task.title}`),
      buildTaskButton('Delete', 'delete', () => confirmDelete(task), `Delete ${task.title}`)
    );

    const meta = document.createElement('div');
    meta.className = 'task-meta';
    meta.append(priority, dueDate);

    card.append(header, desc, meta, timestamps, actions);
    outputContainer.appendChild(card);
  });

  if (pendingScrollTaskId) {
    const taskId = pendingScrollTaskId;
    pendingScrollTaskId = null;
    requestAnimationFrame(() => scrollToTask(taskId));
  }
}

function renderEmptyState(container) {
  const hasFilters = normalizeSearchQuery(currentSearch) ||
    normalizeStatusFilter(currentFilter) !== 'all' ||
    normalizePriorityFilter(currentPriorityFilter) !== 'all';
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  const title = document.createElement('strong');
  title.textContent = hasFilters ? 'No matching tasks' : 'No tasks yet';
  const message = document.createElement('span');
  message.textContent = hasFilters ? 'Try clearing filters or searching for a different term.' : 'Create the first task for this workspace.';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = hasFilters ? 'ghost-btn compact' : 'primary-btn compact';
  button.textContent = hasFilters ? 'Clear filters' : '+ New task';
  button.onclick = hasFilters ? clearFilters : openCreateModal;
  empty.append(title, message, button);
  container.appendChild(empty);
}

function buildTaskButton(label, className, onClick, ariaLabel = label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `task-btn ${className}`;
  button.setAttribute('aria-label', ariaLabel);
  button.textContent = label;
  button.onclick = onClick;
  return button;
}

function formatDate(value) {
  if (!value) return 'Not set';
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function formatDateTime(value) {
  if (!value) return 'Not set';
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(date);
}

function parseDateValue(value, endOfDay = false) {
  const text = String(value ?? '').trim();
  if (!text) return new Date(Number.NaN);
  if (DATE_ONLY_PATTERN.test(text)) {
    if (!isValidDateOnlyValue(text)) return new Date(Number.NaN);
    const [year, month, day] = text.split('-').map(Number);
    return new Date(year, month - 1, day, endOfDay ? 23 : 12, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  }
  if (!ISO_DATE_TIME_PATTERN.test(text)) return new Date(Number.NaN);
  if (!isValidDateOnlyValue(text.slice(0, 10))) return new Date(Number.NaN);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? new Date(Number.NaN) : parsed;
}

function isValidDateOnlyValue(value) {
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year &&
    parsed.getMonth() === month - 1 &&
    parsed.getDate() === day;
}

function getDueDateTime(value) {
  if (!value) return Number.MAX_SAFE_INTEGER;
  return parseDateValue(value, true).getTime();
}

function getDueDateLabel(value, isOverdue = false) {
  if (!value) return 'No due date';
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return 'No due date';
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfDue = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDelta = Math.round((startOfDue - startOfToday) / (24 * 60 * 60 * 1000));
  if (dayDelta === 0) return 'Due today';
  if (dayDelta === 1) return 'Due tomorrow';
  if (isOverdue) return `Overdue by ${Math.abs(dayDelta)}d`;
  if (dayDelta > 1 && dayDelta <= 7) return `Due in ${dayDelta}d`;
  return `Due ${formatDate(value)}`;
}

function isDueSoon(value) {
  if (!value) return false;
  const dueTime = getDueDateTime(value);
  const now = Date.now();
  return dueTime >= now && dueTime <= now + 3 * 24 * 60 * 60 * 1000;
}

function getDateInputValue(value) {
  if (!value) return '';
  const text = String(value).trim();
  if (DATE_ONLY_PATTERN.test(text)) return isValidDateOnlyValue(text) ? text : '';
  const date = parseDateValue(text);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function getDateOffsetInputValue(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function setDueDatePreset(offsetDays = null) {
  byId('edit-due-date').value = Number.isInteger(offsetDays)
    ? getDateOffsetInputValue(offsetDays)
    : '';
  syncDatePresets();
}

function getSelectedDueDatePreset() {
  const value = byId('edit-due-date').value;
  if (!value) return 'clear';
  return [0, 1, 7].find((offset) => value === getDateOffsetInputValue(offset)) ?? null;
}

function syncDatePresets() {
  const selectedPreset = getSelectedDueDatePreset();
  document.querySelectorAll('.date-preset').forEach((button) => {
    const preset = button.dataset.dateClear === 'true'
      ? 'clear'
      : Number(button.dataset.dateOffset);
    const isActive = preset === selectedPreset;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  updateTaskFormState({ showErrors: Boolean(byId('task-form-error').textContent) });
}

function renderStats(stats = {}) {
  const normalizedStats = normalizeClientStats(stats);
  const total = normalizedStats.total;
  const completed = normalizedStats.completed;
  const progress = total ? Math.round((completed / total) * 100) : 0;
  byId('stat-total').textContent = total;
  byId('stat-active').textContent = normalizedStats.active;
  byId('stat-completed').textContent = completed;
  byId('stat-overdue').textContent = normalizedStats.overdue;
  byId('stat-due-soon').textContent = normalizedStats.dueSoon;
  byId('stat-progress-label').textContent = `${progress}%`;
  byId('stat-progress-bar').style.width = `${progress}%`;
  byId('tab-count-all').textContent = total;
  byId('tab-count-active').textContent = normalizedStats.active;
  byId('tab-count-completed').textContent = completed;
  byId('tab-count-overdue').textContent = normalizedStats.overdue;
  byId('tab-count-due-soon').textContent = normalizedStats.dueSoon;
  renderWorkloadSummary(normalizedStats);
}

function clearStats() {
  renderStats({ total: 0, active: 0, completed: 0, overdue: 0, dueSoon: 0, byPriority: {}, focusTask: null });
}

function renderWorkloadSummary(stats = {}) {
  const normalizedStats = normalizeClientStats(stats);
  const total = normalizedStats.total;
  const active = normalizedStats.active;
  const overdue = normalizedStats.overdue;
  const dueSoon = normalizedStats.dueSoon;
  const focusTask = normalizedStats.focusTask;
  const focusCard = byId('focus-task-card');

  if (authToken) {
    byId('workspace-subtitle').textContent = total
      ? `${active} active, ${overdue} overdue, ${dueSoon} due soon.`
      : 'Your workspace is clear.';
  }

  if (focusTask) {
    const isOverdue = focusTask.dueDate && getDueDateTime(focusTask.dueDate) < Date.now();
    currentFocusTaskId = focusTask.id;
    byId('focus-task-title').textContent = focusTask.title;
    byId('focus-task-meta').textContent = `${capitalize(focusTask.priority || 'medium')} priority / ${getDueDateLabel(focusTask.dueDate, isOverdue)}`;
    byId('focus-task-action').textContent = 'Jump to task';
    focusCard.disabled = false;
    focusCard.setAttribute('aria-label', `Jump to focus task: ${focusTask.title}`);
  } else {
    currentFocusTaskId = null;
    byId('focus-task-title').textContent = 'No active tasks';
    byId('focus-task-meta').textContent = total ? 'Everything is complete.' : 'Your workspace is clear.';
    byId('focus-task-action').textContent = 'No task selected';
    focusCard.disabled = true;
    focusCard.setAttribute('aria-label', 'No focus task available');
  }

  const byPriority = normalizedStats.byPriority;
  const high = byPriority.high;
  const medium = byPriority.medium;
  const low = byPriority.low;
  const priorityTotal = high + medium + low;
  const highWidth = priorityTotal ? (high / priorityTotal) * 100 : 0;
  const mediumWidth = priorityTotal ? (medium / priorityTotal) * 100 : 0;
  const lowWidth = priorityTotal ? (low / priorityTotal) * 100 : 0;

  updatePrioritySegment('priority-high-bar', 'high', high, highWidth);
  updatePrioritySegment('priority-medium-bar', 'medium', medium, mediumWidth);
  updatePrioritySegment('priority-low-bar', 'low', low, lowWidth);
  byId('priority-summary-text').textContent = priorityTotal
    ? `${high} high / ${medium} medium / ${low} low`
    : 'No tasks yet.';

  byId('visible-count').textContent = formatCount(currentTasks.length, 'task');
  byId('view-context').textContent = getViewContext();
}

function updatePrioritySegment(id, priority, count, width) {
  const button = byId(id);
  button.style.width = `${width}%`;
  button.title = `${count} ${priority} priority ${count === 1 ? 'task' : 'tasks'}`;
  button.setAttribute('aria-label', `Filter ${priority} priority tasks (${count})`);
}

function formatCount(value, singular, plural = `${singular}s`) {
  return `${value} ${value === 1 ? singular : plural}`;
}

function getSortLabel(sort) {
  const sortValue = normalizeTaskSort(sort);
  const sortSelect = byId('sort-select');
  const matchingOption = Array.from(sortSelect?.options || []).find((option) => option.value === sortValue);
  return matchingOption?.text || sortSelect?.selectedOptions?.[0]?.text || 'newest first';
}

function getViewContext() {
  const parts = [];
  const search = normalizeSearchQuery(currentSearch);
  const filter = normalizeStatusFilter(currentFilter);
  const priorityFilter = normalizePriorityFilter(currentPriorityFilter);
  const sort = normalizeTaskSort(currentSort);
  if (filter !== 'all') parts.push(`${formatFilterLabel(filter)} status`);
  if (priorityFilter !== 'all') parts.push(`${capitalize(priorityFilter)} priority`);
  if (search) parts.push(`matching "${search}"`);
  if (!parts.length) parts.push('All tasks');
  return `${parts.join(', ')}, ${getSortLabel(sort).toLowerCase()}.`;
}

function openCreateModal() {
  isEditMode = false;
  editingTaskId = null;
  byId('modal-title').textContent = 'Add Task';
  byId('save-edit-btn').textContent = 'Add';
  byId('edit-title').value = '';
  byId('edit-desc').value = '';
  byId('edit-completed').checked = false;
  byId('edit-due-date').value = '';
  byId('edit-priority').value = 'medium';
  byId('completed-checkbox-field').hidden = true;
  syncPriorityPicker();
  syncDatePresets();
  updateTaskFormCounters();
  setFormError('');
  updateTaskFormState();
  taskFormInitialSnapshot = getTaskFormSnapshot();
  showModal('edit-modal', { focusSelector: 'edit-title' });
}

function openEditModal(task) {
  isEditMode = true;
  editingTaskId = task.id;
  byId('modal-title').textContent = 'Edit Task';
  byId('save-edit-btn').textContent = 'Save';
  byId('edit-title').value = task.title;
  byId('edit-desc').value = task.description;
  byId('edit-completed').checked = task.completed;
  byId('edit-due-date').value = getDateInputValue(task.dueDate);
  byId('edit-priority').value = task.priority || 'medium';
  byId('completed-checkbox-field').hidden = false;
  syncPriorityPicker();
  syncDatePresets();
  updateTaskFormCounters();
  setFormError('');
  updateTaskFormState();
  taskFormInitialSnapshot = getTaskFormSnapshot();
  showModal('edit-modal', { focusSelector: 'edit-title' });
}

function closeEditModal(options = {}) {
  const force = options?.force === true;
  if (!force && isTaskFormDirty()) {
    requestDiscardConfirmation().then((confirmed) => {
      if (confirmed) {
        closeEditModal({ force: true });
      } else {
        reactivateEditModal();
      }
    });
    return;
  }
  hideModal('edit-modal');
  editingTaskId = null;
  isEditMode = false;
  taskFormInitialSnapshot = '';
  setFormSubmitting(false);
  setFormError('');
}

function focusInModal(modalId, options = {}) {
  const modal = byId(modalId);
  if (!modal) return;
  const target = options.focusSelector ? byId(options.focusSelector) : null;
  const focusTarget = target && isVisibleElement(target)
    ? target
    : getFocusableElements(modal)[0];

  requestAnimationFrame(() => {
    if (focusTarget && isVisibleElement(focusTarget)) {
      focusTarget.focus();
      return;
    }
    modal.querySelector('.modal-content')?.focus();
  });
}

function showModal(id, options = {}) {
  const modal = byId(id);
  if (!document.querySelector('.modal[aria-hidden="false"]')) {
    const activeElement = document.activeElement;
    lastFocusedElement = activeElement instanceof HTMLElement && isVisibleElement(activeElement)
      ? activeElement
      : null;
  }
  if (!openModalStack.includes(id)) {
    openModalStack.push(id);
  } else {
    openModalStack.splice(openModalStack.lastIndexOf(id), 1);
    openModalStack.push(id);
  }
  activeModalId = id;
  modal.setAttribute('aria-hidden', 'false');
  modal.style.display = 'flex';
  document.body.classList.add('modal-open');
  focusInModal(id, options);
}

function hideModal(id, { restoreFocus = true } = {}) {
  const modal = byId(id);
  if (!modal) return;
  modal.setAttribute('aria-hidden', 'true');
  modal.style.display = 'none';
  const stackIndex = openModalStack.lastIndexOf(id);
  if (stackIndex !== -1) {
    openModalStack.splice(stackIndex, 1);
  }
  activeModalId = openModalStack[openModalStack.length - 1] || null;
  if (!openModalStack.length) {
    document.body.classList.remove('modal-open');
    if (restoreFocus && isVisibleElement(lastFocusedElement)) {
      lastFocusedElement.focus();
    }
    lastFocusedElement = null;
  }
}

function getFocusableElements(container) {
  return [...container.querySelectorAll(FOCUSABLE_SELECTOR)].filter(isVisibleElement);
}

function isVisibleElement(element) {
  if (!element || !(element instanceof HTMLElement)) return false;
  return !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
}

function trapModalFocus(event) {
  if (event.key !== 'Tab' || !activeModalId) return;
  const modal = byId(activeModalId);
  if (!modal || modal.getAttribute('aria-hidden') === 'true') return;

  const focusableElements = getFocusableElements(modal);
  if (!focusableElements.length) {
    event.preventDefault();
    modal.querySelector('.modal-content')?.focus();
    return;
  }

  const firstElement = focusableElements[0];
  const lastElement = focusableElements[focusableElements.length - 1];
  const isLeavingBackward = event.shiftKey && (
    document.activeElement === firstElement || !modal.contains(document.activeElement)
  );
  const isLeavingForward = !event.shiftKey && document.activeElement === lastElement;

  if (isLeavingBackward || isLeavingForward) {
    event.preventDefault();
    (isLeavingBackward ? lastElement : firstElement).focus();
  }
}

function isTypingTarget(element) {
  if (!element) return false;
  const tagName = element.tagName;
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tagName);
}

function getTaskFormSnapshot() {
  return JSON.stringify({
    title: byId('edit-title').value,
    description: byId('edit-desc').value,
    completed: byId('edit-completed').checked,
    dueDate: byId('edit-due-date').value,
    priority: byId('edit-priority').value
  });
}

function isTaskFormDirty() {
  return byId('edit-modal').getAttribute('aria-hidden') === 'false' &&
    taskFormInitialSnapshot &&
    taskFormInitialSnapshot !== getTaskFormSnapshot();
}

function setFormError(message) {
  const formError = byId('task-form-error');
  const normalizedMessage = normalizeUiMessage(message, 'Something went wrong.');
  formError.textContent = normalizedMessage;
  formError.hidden = !normalizedMessage;
}

function getTaskFormTextValues() {
  return {
    title: normalizeClientText(byId('edit-title').value),
    description: normalizeClientText(byId('edit-desc').value)
  };
}

function buildTaskFormPayload() {
  const { title, description } = getTaskFormTextValues();
  const priority = normalizeTaskPriority(byId('edit-priority').value);
  return {
    title,
    description,
    completed: byId('edit-completed').checked,
    dueDate: byId('edit-due-date').value.trim(),
    priority: priority || byId('edit-priority').value
  };
}

function normalizeTaskPriority(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!normalized) return 'medium';
  return TASK_PRIORITIES.includes(normalized) ? normalized : null;
}

function setFormSubmitting(isSubmitting) {
  isTaskFormSubmitting = isSubmitting;
  updateTaskFormState();
}

function getTaskFormValidation() {
  const { title, description } = getTaskFormTextValues();
  if (!title && !description) return { ok: false, message: 'Title and description are required.' };
  if (!title) return { ok: false, message: 'Title is required.' };
  if (!description) return { ok: false, message: 'Description is required.' };
  if (title.length > TASK_TITLE_MAX_LENGTH) {
    return { ok: false, message: `Title must be ${TASK_TITLE_MAX_LENGTH} characters or fewer.` };
  }
  if (description.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return { ok: false, message: `Description must be ${TASK_DESCRIPTION_MAX_LENGTH} characters or fewer.` };
  }
  const dueDate = byId('edit-due-date').value.trim();
  if (dueDate && (!DATE_ONLY_PATTERN.test(dueDate) || !isValidDateOnlyValue(dueDate))) {
    return { ok: false, message: 'Invalid due date.' };
  }
  if (!normalizeTaskPriority(byId('edit-priority').value)) {
    return { ok: false, message: 'Invalid priority.' };
  }
  return { ok: true, message: '' };
}

function updateTaskFormState({ showErrors = false } = {}) {
  const button = byId('save-edit-btn');
  const validation = getTaskFormValidation();
  button.disabled = isTaskFormSubmitting || !validation.ok;
  button.textContent = isTaskFormSubmitting ? 'Saving...' : isEditMode ? 'Save' : 'Add';
  if (validation.ok) {
    setFormError('');
  } else if (showErrors) {
    setFormError(validation.message);
  }
}

function updateTaskFormCounters() {
  const { title, description } = getTaskFormTextValues();
  const titleLength = title.length;
  const descriptionLength = description.length;
  const titleCount = byId('title-count');
  const descriptionCount = byId('description-count');
  titleCount.textContent = `${titleLength}/${TASK_TITLE_MAX_LENGTH}`;
  descriptionCount.textContent = `${descriptionLength}/${TASK_DESCRIPTION_MAX_LENGTH}`;
  titleCount.classList.toggle('near-limit', titleLength >= 100);
  descriptionCount.classList.toggle('near-limit', descriptionLength >= 1000);
  updateTaskFormState({ showErrors: Boolean(byId('task-form-error').textContent) });
}

function syncPriorityPicker() {
  const value = normalizeTaskPriority(byId('edit-priority').value) || 'medium';
  byId('edit-priority').value = value;
  document.querySelectorAll('.priority-option').forEach((button) => {
    const isActive = button.dataset.priority === value;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  updateTaskFormState({ showErrors: Boolean(byId('task-form-error').textContent) });
}

function showAuthModal(isSignup = false) {
  isSignupMode = isSignup;
  byId('auth-modal-title').textContent = isSignup ? 'Create account' : 'Welcome back';
  byId('auth-submit-btn').textContent = isSignup ? 'Create account' : 'Log in';
  byId('auth-toggle-link').textContent = isSignup ? 'Already have an account? Log in' : "Don't have an account? Sign up";
  byId('auth-name-field').hidden = !isSignup;
  byId('auth-password').setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
  byId('auth-name').value = '';
  byId('auth-email').value = '';
  byId('auth-password').value = '';
  setAuthMessage('');
  updateAuthFormState();
  showModal('auth-modal', {
    focusSelector: isSignup ? 'auth-name' : 'auth-email'
  });
}

function closeAuthModal(options = {}) {
  const canCloseAuthModal = options.closeWithoutToken === true || Boolean(authToken);
  if (!canCloseAuthModal) return;
  hideModal('auth-modal', options);
}

function setAuthMessage(message, type = 'error') {
  const messageEl = byId('auth-error');
  const normalizedMessage = normalizeUiMessage(message, 'Something went wrong.');
  messageEl.textContent = normalizedMessage;
  messageEl.hidden = !normalizedMessage;
  messageEl.classList.toggle('success', type === 'success');
}

function setAuthSubmitting(isSubmitting) {
  isAuthSubmitting = isSubmitting;
  updateAuthFormState();
}

function setDemoSubmitting(isSubmitting) {
  isDemoSubmitting = isSubmitting;
  const demoButton = byId('demo-login-btn');
  demoButton.textContent = isSubmitting ? 'Loading demo...' : 'Use demo workspace';
  updateAuthFormState();
}

function getAuthFormValidation() {
  const name = normalizeClientText(byId('auth-name').value);
  const email = byId('auth-email').value.trim();
  const password = byId('auth-password').value;
  if (isSignupMode && !name) return { ok: false, message: 'Name is required.' };
  if (isSignupMode && name.length > AUTH_NAME_MAX_LENGTH) {
    return { ok: false, message: `Name must be ${AUTH_NAME_MAX_LENGTH} characters or fewer.` };
  }
  if (!email) return { ok: false, message: 'Email is required.' };
  if (!EMAIL_VALIDATION_REGEX.test(email)) return { ok: false, message: 'Valid email required.' };
  if (email.length > AUTH_EMAIL_MAX_LENGTH) return { ok: false, message: `Email must be ${AUTH_EMAIL_MAX_LENGTH} characters or fewer.` };
  if (!password) return { ok: false, message: 'Password is required.' };
  if (password.length < AUTH_PASSWORD_MIN_LENGTH) {
    return { ok: false, message: `Password must be at least ${AUTH_PASSWORD_MIN_LENGTH} characters.` };
  }
  if (password.length > AUTH_PASSWORD_MAX_LENGTH) {
    return { ok: false, message: `Password must be ${AUTH_PASSWORD_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, message: '' };
}

function updateAuthFormState() {
  const submitButton = byId('auth-submit-btn');
  const demoButton = byId('demo-login-btn');
  const validation = getAuthFormValidation();
  submitButton.disabled = isAuthSubmitting || isDemoSubmitting || !validation.ok;
  demoButton.disabled = isAuthSubmitting || isDemoSubmitting;
  submitButton.textContent = isAuthSubmitting ? 'Working...' : isSignupMode ? 'Create account' : 'Log in';
}

function handleAuthInput() {
  const messageEl = byId('auth-error');
  if (messageEl.textContent && !messageEl.classList.contains('success')) {
    setAuthMessage('');
  }
  updateAuthFormState();
}

function setAuth(token, name, email) {
  const normalizedToken = normalizeStoredAuthValue('token', token);
  const normalizedName = normalizeStoredAuthValue('name', name);
  const normalizedEmail = normalizeStoredAuthValue('email', email);
  if (!normalizedToken || !normalizedName || !normalizedEmail) {
    throwResponseError('Invalid authentication response.', 0);
  }

  authToken = normalizedToken;
  currentName = normalizedName;
  currentEmail = normalizedEmail;
  setStoredAuth('token', normalizedToken);
  setStoredAuth('name', normalizedName);
  setStoredAuth('email', normalizedEmail);
  byId('user-info').textContent = `${normalizedName} (${normalizedEmail})`;
  hideAuthButtons();
  closeAuthModal({ restoreFocus: false });
  fetchAndRenderTasks();
}

function showAuthButtons() {
  byId('login-btn').hidden = false;
  byId('register-btn').hidden = false;
  byId('logout-btn').hidden = true;
  byId('user-info').textContent = '';
  setTaskShellVisibility(false);
}

function hideAuthButtons() {
  byId('login-btn').hidden = true;
  byId('register-btn').hidden = true;
  byId('logout-btn').hidden = false;
  setTaskShellVisibility(true);
}

function clearAuth() {
  if (fetchController) {
    fetchController.abort();
    fetchController = null;
  }
  resetWorkspaceModals();
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;
  authToken = null;
  currentName = null;
  currentEmail = null;
  currentSearch = '';
  currentFilter = 'all';
  currentPriorityFilter = 'all';
  currentSort = 'createdAt';
  pendingScrollTaskId = null;
  removeStoredAuth('token');
  removeStoredAuth('name');
  removeStoredAuth('email');
  currentTasks = [];
  clearStats();
  setTaskBoardBusy(false);
  document.querySelector('.outputData').innerHTML = '';
  byId('search-input').value = '';
  byId('filter-select').value = 'all';
  byId('priority-filter-select').value = 'all';
  byId('sort-select').value = 'createdAt';
  syncControlState();
  setSearchClearVisibility();
  clearFilterSortFeedback();
  showAuthButtons();
}

function resetWorkspaceModals() {
  if (pendingDeleteResolve) {
    pendingDeleteResolve(false);
    pendingDeleteResolve = null;
  }
  if (pendingDiscardResolve) {
    pendingDiscardResolve(false);
    pendingDiscardResolve = null;
  }
  ['edit-modal', 'delete-modal', 'discard-modal'].forEach((id) => {
    hideModal(id, { restoreFocus: false });
  });
  editingTaskId = null;
  isEditMode = false;
  taskFormInitialSnapshot = '';
  setFormSubmitting(false);
  setFormError('');
}

function checkAuth() {
  if (!authToken) {
    clearAuth();
    showAuthModal(false);
    return false;
  }
  hideAuthButtons();
  return true;
}

async function submitTaskForm(event) {
  event.preventDefault();
  const payload = buildTaskFormPayload();

  const validation = getTaskFormValidation();
  if (!validation.ok) {
    updateTaskFormState({ showErrors: true });
    return;
  }

  const url = isEditMode && editingTaskId ? `${API_BASE}/tasks/${editingTaskId}` : `${API_BASE}/tasks`;
  const method = isEditMode && editingTaskId ? 'PUT' : 'POST';
  const body = method === 'POST' ? { ...payload, completed: false } : payload;

  setFormError('');
  setFormSubmitting(true);
  try {
    await fetchWithAuth(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then((response) => parseJsonResponse(response, { clearOnUnauthorized: false }));
    closeEditModal({ force: true });
    await fetchAndRenderTasks();
    showToast(method === 'POST' ? 'Task created.' : 'Task updated.');
  } catch (err) {
    if (err.status === 401) {
      handleUnauthorizedResponse();
      setFormError('Please log in again before saving this task.');
      return;
    }
    setFormError(err.message || 'Failed to save task.');
  } finally {
    setFormSubmitting(false);
  }
}

async function submitAuthForm(event) {
  event.preventDefault();
  const isSignup = isSignupMode;
  const name = isSignup ? normalizeClientText(byId('auth-name').value) : undefined;
  const email = byId('auth-email').value.trim();
  const password = byId('auth-password').value;
  const validation = getAuthFormValidation();

  if (!validation.ok) {
    return setAuthMessage(validation.message);
  }

  setAuthMessage('');
  setAuthSubmitting(true);
  try {
    const data = await fetch(`${API_BASE}/${isSignup ? 'signup' : 'login'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(isSignup ? { name, email, password } : { email, password })
    }).then((response) => parseJsonResponse(response, { clearOnUnauthorized: false }));

    if (isSignup) {
      showAuthModal(false);
      byId('auth-email').value = email;
      setAuthMessage('Signup successful. Please log in.', 'success');
    } else {
      setAuth(data.token, data.name, data.email);
    }
  } catch (err) {
    setAuthMessage(err.message || 'Authentication failed.');
  } finally {
    setAuthSubmitting(false);
  }
}

async function loginDemoWorkspace() {
  setDemoSubmitting(true);
  setAuthMessage('');
  try {
    const data = await fetch(`${API_BASE}/demo-login`, { method: 'POST', credentials: 'omit' })
      .then((response) => parseJsonResponse(response, { clearOnUnauthorized: false }));
    setAuth(data.token, data.name, data.email);
    showToast('Demo workspace loaded.');
  } catch (err) {
    setAuthMessage(err.message || 'Unable to load demo workspace.');
  } finally {
    setDemoSubmitting(false);
  }
}

async function toggleComplete(id) {
  setTaskActionPending(id, true);
  try {
    await fetchWithAuth(`${API_BASE}/tasks/${id}/toggle`, { method: 'PATCH' }).then(parseJsonResponse);
    await fetchAndRenderTasks();
  } catch (err) {
    showToast(err.message || 'Failed to update task.');
    setTaskActionPending(id, false);
  }
}

async function confirmDelete(task) {
  if (!(await requestDeleteConfirmation(task.title))) return;
  setTaskActionPending(task.id, true);
  try {
    await fetchWithAuth(`${API_BASE}/tasks/${task.id}`, { method: 'DELETE' }).then(parseJsonResponse);
    await fetchAndRenderTasks();
    showToast('Task deleted.', {
      label: 'Undo',
      run: () => restoreDeletedTask(task)
    });
  } catch (err) {
    showToast(err.message || 'Failed to delete task.');
    setTaskActionPending(task.id, false);
  }
}

async function restoreDeletedTask(task) {
  try {
    await fetchWithAuth(`${API_BASE}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: task.title,
        description: task.description,
        completed: task.completed,
        priority: task.priority || 'medium',
        dueDate: task.dueDate || null
      })
    }).then(parseJsonResponse);
    await fetchAndRenderTasks();
    showToast('Task restored.');
  } catch (err) {
    showToast(err.message || 'Failed to restore task.');
  }
}

function getTaskCardById(id) {
  const taskId = normalizePositiveId(id);
  if (taskId === null) return null;
  return document.querySelector(`[data-task-id="${taskId}"]`);
}

function setTaskActionPending(id, isPending) {
  const card = getTaskCardById(id);
  if (!card) return;
  card.classList.toggle('is-pending', isPending);
  card.setAttribute('aria-busy', String(isPending));
  card.querySelectorAll('.task-btn').forEach((button) => {
    button.disabled = isPending;
  });
}

function scrollToTask(id) {
  const card = getTaskCardById(id);
  if (!card) return false;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.focus({ preventScroll: true });
  card.classList.add('spotlight');
  window.setTimeout(() => card.classList.remove('spotlight'), 1500);
  return true;
}

async function jumpToFocusTask() {
  if (!currentFocusTaskId) return;
  if (scrollToTask(currentFocusTaskId)) return;

  pendingScrollTaskId = currentFocusTaskId;
  clearTimeout(searchDebounceTimer);
  currentSearch = '';
  currentFilter = 'all';
  currentPriorityFilter = 'all';
  byId('search-input').value = '';
  byId('filter-select').value = 'all';
  byId('priority-filter-select').value = 'all';
  setSearchClearVisibility();
  syncControlState();
  await fetchAndRenderTasks();
}

function requestDeleteConfirmation(title) {
  byId('delete-modal-description').textContent = `Remove "${title}" from this workspace?`;
  showModal('delete-modal', { focusSelector: 'cancel-delete-btn' });
  return new Promise((resolve) => {
    pendingDeleteResolve = resolve;
  });
}

function closeDeleteModal(confirmed = false) {
  if (pendingDeleteResolve) {
    pendingDeleteResolve(confirmed);
    pendingDeleteResolve = null;
  }
  hideModal('delete-modal');
}

function requestDiscardConfirmation() {
  if (pendingDiscardResolve) return Promise.resolve(false);
  showModal('discard-modal', { focusSelector: 'cancel-discard-btn' });
  return new Promise((resolve) => {
    pendingDiscardResolve = resolve;
  });
}

function closeDiscardModal(confirmed = false) {
  if (pendingDiscardResolve) {
    pendingDiscardResolve(confirmed);
    pendingDiscardResolve = null;
  }
  hideModal('discard-modal', { restoreFocus: false });
  if (!confirmed && byId('edit-modal').getAttribute('aria-hidden') === 'false') {
    showModal('edit-modal', { focusSelector: 'edit-title' });
  }
}

function reactivateEditModal() {
  if (byId('edit-modal').getAttribute('aria-hidden') !== 'false') return;
  showModal('edit-modal', { focusSelector: 'edit-title' });
}

function updateFilterSortFeedback() {
  let feedback = byId('filter-sort-feedback');
  if (!feedback) {
    feedback = document.createElement('div');
    feedback.id = 'filter-sort-feedback';
    feedback.className = 'filter-sort-feedback';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    feedback.setAttribute('aria-label', 'Active filters');
    document.querySelector('.task-controls').after(feedback);
  }

  const parts = [];
  const search = normalizeSearchQuery(currentSearch);
  const filter = normalizeStatusFilter(currentFilter);
  const priorityFilter = normalizePriorityFilter(currentPriorityFilter);
  const sort = normalizeTaskSort(currentSort);
  if (search) {
    parts.push({
      text: `Search: "${search}"`,
      clear() {
        currentSearch = '';
        byId('search-input').value = '';
        setSearchClearVisibility();
      }
    });
  }
  if (filter !== 'all') {
    parts.push({
      text: `Status: ${formatFilterLabel(filter)}`,
      clear() {
        currentFilter = 'all';
        byId('filter-select').value = 'all';
        syncControlState();
      }
    });
  }
  if (priorityFilter !== 'all') {
    parts.push({
      text: `Priority: ${capitalize(priorityFilter)}`,
      clear() {
        currentPriorityFilter = 'all';
        byId('priority-filter-select').value = 'all';
      }
    });
  }
  if (sort !== 'createdAt') {
    parts.push({
      text: `Sort: ${getSortLabel(sort)}`,
      clear() {
        currentSort = 'createdAt';
        byId('sort-select').value = 'createdAt';
      }
    });
  }

  feedback.innerHTML = '';
  parts.forEach((part) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'active-chip';
    chip.setAttribute('aria-label', `Remove ${part.text} filter`);
    chip.textContent = part.text;
    const remove = document.createElement('span');
    remove.className = 'chip-remove';
    remove.setAttribute('aria-hidden', 'true');
    remove.textContent = '×';
    chip.appendChild(remove);
    chip.onclick = () => {
      part.clear();
      syncControlState();
      setSearchClearVisibility();
      fetchAndRenderTasks();
    };
    feedback.appendChild(chip);
  });
  feedback.hidden = !parts.length;
  feedback.style.display = '';
  updateToolbarAvailability();
}

function clearFilterSortFeedback() {
  const feedback = byId('filter-sort-feedback');
  if (!feedback) return;
  feedback.innerHTML = '';
  feedback.hidden = true;
}

function hasActiveFilters() {
  return Boolean(
    normalizeSearchQuery(currentSearch) ||
    normalizeStatusFilter(currentFilter) !== 'all' ||
    normalizePriorityFilter(currentPriorityFilter) !== 'all' ||
    normalizeTaskSort(currentSort) !== 'createdAt'
  );
}

function updateToolbarAvailability() {
  const clearButton = byId('clear-filters-btn');
  const exportButton = byId('export-btn');
  if (clearButton) clearButton.disabled = !hasActiveFilters();
  if (exportButton) exportButton.disabled = currentTasks.length === 0;
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatFilterLabel(value) {
  const labels = {
    dueSoon: 'Due soon'
  };
  return labels[value] || capitalize(value);
}

function exportCurrentTasks() {
  if (!currentTasks.length) {
    showToast('There are no tasks to export.');
    return;
  }

  const headers = ['id', 'title', 'description', 'completed', 'priority', 'dueDate', 'createdAt', 'updatedAt'];
  const rows = [headers.join(',')];
  currentTasks.forEach((task) => {
    rows.push([
      task.id,
      task.title,
      task.description,
      task.completed ? 'yes' : 'no',
      task.priority || 'medium',
      task.dueDate || '',
      task.createdAt || '',
      task.updatedAt || ''
    ].map(csvCell).join(','));
  });

  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'tasks-export.csv';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
  showToast(`${formatCount(currentTasks.length, 'task')} exported.`);
}

function csvCell(value) {
  const text = String(value ?? '');
  const safeText = (/^[=+\-@]/.test(text) || /^\s/.test(text)) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function clearFilters() {
  clearTimeout(searchDebounceTimer);
  currentSearch = '';
  currentFilter = 'all';
  currentPriorityFilter = 'all';
  currentSort = 'createdAt';
  byId('search-input').value = '';
  byId('filter-select').value = 'all';
  byId('priority-filter-select').value = 'all';
  byId('sort-select').value = 'createdAt';
  setSearchClearVisibility();
  syncControlState();
  fetchAndRenderTasks();
}

function setStatusFilter(value) {
  currentFilter = normalizeStatusFilter(value);
  byId('filter-select').value = currentFilter;
  syncControlState();
  fetchAndRenderTasks();
}

function setViewMode(value) {
  currentView = value === 'list' ? 'list' : 'grid';
  document.body.dataset.view = currentView;
  setStoredAuth('viewMode', currentView);
  syncControlState();
}

function syncControlState() {
  currentFilter = normalizeStatusFilter(currentFilter);
  currentPriorityFilter = normalizePriorityFilter(currentPriorityFilter);
  currentSort = normalizeTaskSort(currentSort);
  byId('filter-select').value = currentFilter;
  byId('priority-filter-select').value = currentPriorityFilter;
  byId('sort-select').value = currentSort;
  document.querySelectorAll('.status-tab').forEach((button) => {
    const isActive = button.dataset.filter === currentFilter;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  document.querySelectorAll('.stat-filter').forEach((button) => {
    const isActive = button.dataset.filter === currentFilter;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  document.querySelectorAll('.priority-segment').forEach((button) => {
    const isActive = button.dataset.priorityFilter === currentPriorityFilter;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  [
    ['view-grid-btn', currentView === 'grid'],
    ['view-list-btn', currentView === 'list']
  ].forEach(([id, isActive]) => {
    const button = byId(id);
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
}

function setSearchClearVisibility() {
  const button = document.querySelector('.search-clear-btn');
  if (button) button.hidden = !normalizeSearchQuery(byId('search-input').value);
  updateToolbarAvailability();
}

function wireEvents() {
  byId('login-btn').onclick = () => showAuthModal(false);
  byId('register-btn').onclick = () => showAuthModal(true);
  byId('add-task-btn').onclick = openCreateModal;
  byId('quick-add-btn').onclick = openCreateModal;
  byId('close-modal').onclick = closeEditModal;
  byId('task-form').onsubmit = submitTaskForm;
  byId('edit-title').oninput = updateTaskFormCounters;
  byId('edit-desc').oninput = updateTaskFormCounters;
  byId('edit-due-date').oninput = syncDatePresets;
  byId('edit-due-date').onchange = syncDatePresets;
  document.querySelectorAll('.priority-option').forEach((button) => {
    button.onclick = () => {
      byId('edit-priority').value = button.dataset.priority;
      syncPriorityPicker();
    };
  });
  document.querySelectorAll('.date-preset').forEach((button) => {
    button.onclick = () => {
      const offset = Number(button.dataset.dateOffset);
      setDueDatePreset(Number.isInteger(offset) ? offset : null);
    };
  });
  byId('auth-form').onsubmit = submitAuthForm;
  byId('auth-name').oninput = handleAuthInput;
  byId('auth-email').oninput = handleAuthInput;
  byId('auth-password').oninput = handleAuthInput;
  byId('demo-login-btn').onclick = loginDemoWorkspace;
  byId('auth-toggle-link').onclick = () => showAuthModal(!isSignupMode);
  byId('focus-task-card').onclick = jumpToFocusTask;
  byId('cancel-delete-btn').onclick = () => closeDeleteModal(false);
  byId('confirm-delete-btn').onclick = () => closeDeleteModal(true);
  byId('cancel-discard-btn').onclick = () => closeDiscardModal(false);
  byId('confirm-discard-btn').onclick = () => closeDiscardModal(true);
  byId('logout-btn').onclick = async () => {
    await fetchWithAuth(`${API_BASE}/logout`, { method: 'POST' }).catch(() => {});
    clearAuth();
    showAuthModal(false);
  };

  byId('search-input').oninput = (event) => {
    currentSearch = normalizeSearchQuery(event.target.value);
    if (event.target.value !== currentSearch) event.target.value = currentSearch;
    setSearchClearVisibility();
    scheduleFetchAndRenderTasks();
  };
  byId('filter-select').onchange = (event) => {
    setStatusFilter(event.target.value);
  };
  document.querySelectorAll('.status-tab').forEach((button) => {
    button.onclick = () => setStatusFilter(button.dataset.filter);
  });
  document.querySelectorAll('.stat-filter').forEach((button) => {
    button.onclick = () => setStatusFilter(button.dataset.filter);
  });
  byId('priority-filter-select').onchange = (event) => {
    currentPriorityFilter = normalizePriorityFilter(event.target.value);
    byId('priority-filter-select').value = currentPriorityFilter;
    syncControlState();
    fetchAndRenderTasks();
  };
  byId('sort-select').onchange = (event) => {
    currentSort = normalizeTaskSort(event.target.value);
    byId('sort-select').value = currentSort;
    fetchAndRenderTasks();
  };
  byId('clear-filters-btn').onclick = clearFilters;
  byId('export-btn').onclick = exportCurrentTasks;
  byId('view-grid-btn').onclick = () => setViewMode('grid');
  byId('view-list-btn').onclick = () => setViewMode('list');
  document.querySelectorAll('.priority-segment').forEach((button) => {
    button.onclick = () => {
      const priorityFilter = normalizePriorityFilter(button.dataset.priorityFilter);
      currentPriorityFilter = currentPriorityFilter === priorityFilter
        ? 'all'
        : priorityFilter;
      byId('priority-filter-select').value = currentPriorityFilter;
      syncControlState();
      fetchAndRenderTasks();
    };
  });

  const searchInput = byId('search-input');
  const clearSearchButton = document.createElement('button');
  clearSearchButton.type = 'button';
  clearSearchButton.className = 'ghost-btn compact search-clear-btn';
  clearSearchButton.title = 'Clear search';
  clearSearchButton.setAttribute('aria-label', 'Clear search');
  clearSearchButton.textContent = '×';
  clearSearchButton.hidden = true;
  clearSearchButton.onclick = () => {
    searchInput.value = '';
    currentSearch = '';
    setSearchClearVisibility();
    clearTimeout(searchDebounceTimer);
    fetchAndRenderTasks();
  };
  searchInput.after(clearSearchButton);

  window.addEventListener('keydown', (event) => {
    trapModalFocus(event);
    if (event.key === 'Escape') {
      if (activeModalId === 'discard-modal') closeDiscardModal(false);
      else if (activeModalId === 'delete-modal') closeDeleteModal(false);
      else if (activeModalId === 'edit-modal') closeEditModal();
      else if (activeModalId === 'auth-modal') closeAuthModal({ closeWithoutToken: true });
      return;
    }
    if (activeModalId || !authToken || isTypingTarget(document.activeElement)) return;
    if (event.key === '/') {
      event.preventDefault();
      byId('search-input').focus();
    }
    if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openCreateModal();
    }
  });

  window.addEventListener('click', (event) => {
    if (event.target === byId('edit-modal') || event.target.closest('#edit-modal .modal-overlay')) closeEditModal();
    if (event.target === byId('auth-modal') || event.target.closest('#auth-modal .modal-overlay')) closeAuthModal({ closeWithoutToken: true });
    if (event.target === byId('delete-modal') || event.target.closest('#delete-modal .modal-overlay')) closeDeleteModal(false);
    if (event.target === byId('discard-modal') || event.target.closest('#discard-modal .modal-overlay')) closeDiscardModal(false);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  wireEvents();
  setViewMode(currentView);
  syncControlState();
  if (authToken && currentName && currentEmail) {
    byId('user-info').textContent = `${currentName} (${currentEmail})`;
    hideAuthButtons();
    fetchAndRenderTasks();
  } else {
    clearAuth();
    showAuthModal(false);
  }
});
