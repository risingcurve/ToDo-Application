const API_BASE = window.location.origin;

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
let lastFocusedElement = null;
let isSignupMode = false;
let isAuthSubmitting = false;
let pendingDeleteResolve = null;
let pendingDiscardResolve = null;
let currentFocusTaskId = null;
let pendingScrollTaskId = null;
let isTaskFormSubmitting = false;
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
    return sessionStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function setStoredAuth(key, value) {
  try {
    sessionStorage.setItem(key, value);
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
  if (authToken) headers.Authorization = authToken;
  return fetch(url, { ...options, headers, mode: 'cors' });
}

async function parseJsonResponse(resp) {
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401) {
    clearAuth();
    showAuthModal(false);
    throw new Error('Please log in again.');
  }
  if (!resp.ok) {
    throw new Error(data.error || `Request failed with status ${resp.status}.`);
  }
  return data;
}

function showToast(message, action = null) {
  const toast = byId('toast');
  if (!toast) return;
  toast.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = message;
  toast.appendChild(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = action.label;
    button.onclick = async () => {
      clearTimeout(toastTimer);
      toast.classList.remove('visible');
      await action.run();
    };
    toast.appendChild(button);
  }
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  const toastDuration = action?.duration ?? (action ? 6500 : 2800);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), toastDuration);
}

function setLoading(loading) {
  const outputContainer = document.querySelector('.outputData');
  if (!outputContainer) return;
  if (loading) {
    outputContainer.innerHTML = '';
    for (let i = 0; i < 3; i += 1) {
      const skeleton = document.createElement('article');
      skeleton.className = 'output skeleton-card';
      skeleton.setAttribute('aria-hidden', 'true');
      skeleton.innerHTML = [
        '<div class="skeleton-line title"></div>',
        '<div class="skeleton-line"></div>',
        '<div class="skeleton-line short"></div>',
        '<div class="skeleton-actions"><span></span><span></span><span></span></div>'
      ].join('');
      outputContainer.appendChild(skeleton);
    }
  }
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
  if (currentFilter !== 'all') params.set('filter', currentFilter);
  if (currentPriorityFilter !== 'all') params.set('priority', currentPriorityFilter);
  if (currentSearch.trim()) params.set('search', currentSearch.trim());
  params.set('sort', currentSort);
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
  detail.textContent = message;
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
  currentTasks = Array.isArray(data) ? data : [];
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
  const hasFilters = currentSearch.trim() || currentFilter !== 'all' || currentPriorityFilter !== 'all';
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    const [year, month, day] = String(value).split('-').map(Number);
    return new Date(year, month - 1, day, endOfDay ? 23 : 12, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  }
  return new Date(value);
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return value;
  const date = new Date(value);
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
}

function renderStats(stats = {}) {
  const total = stats.total ?? 0;
  const completed = stats.completed ?? 0;
  const progress = total ? Math.round((completed / total) * 100) : 0;
  byId('stat-total').textContent = total;
  byId('stat-active').textContent = stats.active ?? 0;
  byId('stat-completed').textContent = completed;
  byId('stat-overdue').textContent = stats.overdue ?? 0;
  byId('stat-due-soon').textContent = stats.dueSoon ?? 0;
  byId('stat-progress-label').textContent = `${progress}%`;
  byId('stat-progress-bar').style.width = `${progress}%`;
  byId('tab-count-all').textContent = total;
  byId('tab-count-active').textContent = stats.active ?? 0;
  byId('tab-count-completed').textContent = completed;
  byId('tab-count-overdue').textContent = stats.overdue ?? 0;
  byId('tab-count-due-soon').textContent = stats.dueSoon ?? 0;
  renderWorkloadSummary(stats);
}

function clearStats() {
  renderStats({ total: 0, active: 0, completed: 0, overdue: 0, dueSoon: 0, byPriority: {}, focusTask: null });
}

function renderWorkloadSummary(stats = {}) {
  const total = stats.total ?? 0;
  const active = stats.active ?? 0;
  const overdue = stats.overdue ?? 0;
  const dueSoon = stats.dueSoon ?? 0;
  const focusTask = stats.focusTask;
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

  const byPriority = stats.byPriority || {};
  const high = byPriority.high ?? 0;
  const medium = byPriority.medium ?? 0;
  const low = byPriority.low ?? 0;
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

function getViewContext() {
  const parts = [];
  if (currentFilter !== 'all') parts.push(`${formatFilterLabel(currentFilter)} status`);
  if (currentPriorityFilter !== 'all') parts.push(`${capitalize(currentPriorityFilter)} priority`);
  if (currentSearch.trim()) parts.push(`matching "${currentSearch.trim()}"`);
  if (!parts.length) parts.push('All tasks');
  const sortSelect = byId('sort-select');
  const sortLabel = sortSelect?.selectedOptions?.[0]?.text || 'newest first';
  return `${parts.join(', ')}, ${sortLabel.toLowerCase()}.`;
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
  showModal('edit-modal');
  setTimeout(() => byId('edit-title').focus(), 100);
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
  showModal('edit-modal');
  setTimeout(() => byId('edit-title').focus(), 100);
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

function showModal(id) {
  const modal = byId(id);
  if (!document.querySelector('.modal[aria-hidden="false"]')) {
    lastFocusedElement = document.activeElement;
  }
  activeModalId = id;
  modal.setAttribute('aria-hidden', 'false');
  modal.style.display = 'flex';
  document.body.classList.add('modal-open');
}

function hideModal(id, { restoreFocus = true } = {}) {
  const modal = byId(id);
  modal.setAttribute('aria-hidden', 'true');
  modal.style.display = 'none';
  if (activeModalId === id) activeModalId = null;
  if (!document.querySelector('.modal[aria-hidden="false"]')) {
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
  formError.textContent = message;
  formError.hidden = !message;
}

function setFormSubmitting(isSubmitting) {
  isTaskFormSubmitting = isSubmitting;
  updateTaskFormState();
}

function getTaskFormValidation() {
  const title = byId('edit-title').value.trim();
  const description = byId('edit-desc').value.trim();
  if (!title && !description) return { ok: false, message: 'Title and description are required.' };
  if (!title) return { ok: false, message: 'Title is required.' };
  if (!description) return { ok: false, message: 'Description is required.' };
  if (title.length > 120) return { ok: false, message: 'Title must be 120 characters or fewer.' };
  if (description.length > 1200) return { ok: false, message: 'Description must be 1200 characters or fewer.' };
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
  const titleLength = byId('edit-title').value.length;
  const descriptionLength = byId('edit-desc').value.length;
  const titleCount = byId('title-count');
  const descriptionCount = byId('description-count');
  titleCount.textContent = `${titleLength}/120`;
  descriptionCount.textContent = `${descriptionLength}/1200`;
  titleCount.classList.toggle('near-limit', titleLength >= 100);
  descriptionCount.classList.toggle('near-limit', descriptionLength >= 1000);
  updateTaskFormState({ showErrors: Boolean(byId('task-form-error').textContent) });
}

function syncPriorityPicker() {
  const value = byId('edit-priority').value || 'medium';
  document.querySelectorAll('.priority-option').forEach((button) => {
    const isActive = button.dataset.priority === value;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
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
  showModal('auth-modal');
  setTimeout(() => byId(isSignup ? 'auth-name' : 'auth-email').focus(), 100);
}

function closeAuthModal(options = {}) {
  if (!authToken) return;
  hideModal('auth-modal', options);
}

function setAuthMessage(message, type = 'error') {
  const messageEl = byId('auth-error');
  messageEl.textContent = message;
  messageEl.hidden = !message;
  messageEl.classList.toggle('success', type === 'success');
}

function setAuthSubmitting(isSubmitting) {
  isAuthSubmitting = isSubmitting;
  updateAuthFormState();
}

function getAuthFormValidation() {
  const name = byId('auth-name').value.trim();
  const email = byId('auth-email').value.trim();
  const password = byId('auth-password').value;
  if (isSignupMode && !name) return { ok: false, message: 'Name is required.' };
  if (!email) return { ok: false, message: 'Email is required.' };
  if (!password) return { ok: false, message: 'Password is required.' };
  if (password.length < 8) return { ok: false, message: 'Password must be at least 8 characters.' };
  return { ok: true, message: '' };
}

function updateAuthFormState() {
  const submitButton = byId('auth-submit-btn');
  const demoButton = byId('demo-login-btn');
  const validation = getAuthFormValidation();
  submitButton.disabled = isAuthSubmitting || !validation.ok;
  demoButton.disabled = isAuthSubmitting;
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
  authToken = token;
  currentName = name;
  currentEmail = email;
  setStoredAuth('token', token);
  setStoredAuth('name', name);
  setStoredAuth('email', email);
  byId('user-info').textContent = `${name} (${email})`;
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
  authToken = null;
  currentName = null;
  currentEmail = null;
  removeStoredAuth('token');
  removeStoredAuth('name');
  removeStoredAuth('email');
  currentTasks = [];
  clearStats();
  document.querySelector('.outputData').innerHTML = '';
  clearFilterSortFeedback();
  showAuthButtons();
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
  const title = byId('edit-title').value.trim();
  const description = byId('edit-desc').value.trim();
  const payload = {
    title,
    description,
    completed: byId('edit-completed').checked,
    dueDate: byId('edit-due-date').value,
    priority: byId('edit-priority').value
  };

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
    }).then(parseJsonResponse);
    closeEditModal({ force: true });
    await fetchAndRenderTasks();
    showToast(method === 'POST' ? 'Task created.' : 'Task updated.');
  } catch (err) {
    setFormError(err.message || 'Failed to save task.');
  } finally {
    setFormSubmitting(false);
  }
}

async function submitAuthForm(event) {
  event.preventDefault();
  const isSignup = isSignupMode;
  const name = isSignup ? byId('auth-name').value.trim() : undefined;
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
      body: JSON.stringify(isSignup ? { name, email, password } : { email, password })
    }).then(parseJsonResponse);

    if (isSignup) {
      showAuthModal(false);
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
  const demoButton = byId('demo-login-btn');
  demoButton.disabled = true;
  demoButton.textContent = 'Loading demo...';
  setAuthMessage('');
  try {
    const data = await fetch(`${API_BASE}/demo-login`, { method: 'POST' }).then(parseJsonResponse);
    setAuth(data.token, data.name, data.email);
    showToast('Demo workspace loaded.');
  } catch (err) {
    setAuthMessage(err.message || 'Unable to load demo workspace.');
  } finally {
    demoButton.disabled = false;
    demoButton.textContent = 'Use demo workspace';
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

function setTaskActionPending(id, isPending) {
  const card = document.querySelector(`[data-task-id="${id}"]`);
  if (!card) return;
  card.classList.toggle('is-pending', isPending);
  card.setAttribute('aria-busy', String(isPending));
  card.querySelectorAll('.task-btn').forEach((button) => {
    button.disabled = isPending;
  });
}

function scrollToTask(id) {
  const card = document.querySelector(`[data-task-id="${id}"]`);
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
  showModal('delete-modal');
  setTimeout(() => byId('cancel-delete-btn').focus(), 80);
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
  showModal('discard-modal');
  setTimeout(() => byId('cancel-discard-btn').focus(), 80);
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
}

function reactivateEditModal() {
  if (byId('edit-modal').getAttribute('aria-hidden') !== 'false') return;
  activeModalId = 'edit-modal';
  byId('close-modal').focus();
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
  if (currentSearch.trim()) {
    parts.push({
      text: `Search: "${currentSearch.trim()}"`,
      clear() {
        currentSearch = '';
        byId('search-input').value = '';
        setSearchClearVisibility();
      }
    });
  }
  if (currentFilter !== 'all') {
    parts.push({
      text: `Status: ${formatFilterLabel(currentFilter)}`,
      clear() {
        currentFilter = 'all';
        byId('filter-select').value = 'all';
        syncControlState();
      }
    });
  }
  if (currentPriorityFilter !== 'all') {
    parts.push({
      text: `Priority: ${capitalize(currentPriorityFilter)}`,
      clear() {
        currentPriorityFilter = 'all';
        byId('priority-filter-select').value = 'all';
      }
    });
  }
  if (currentSort !== 'createdAt') {
    parts.push({
      text: `Sort: ${byId('sort-select').selectedOptions[0].text}`,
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
    currentSearch.trim() ||
    currentFilter !== 'all' ||
    currentPriorityFilter !== 'all' ||
    currentSort !== 'createdAt'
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
      csvCell(task.title),
      csvCell(task.description),
      task.completed ? 'yes' : 'no',
      task.priority || 'medium',
      task.dueDate || '',
      task.createdAt || '',
      task.updatedAt || ''
    ].join(','));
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
  const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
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
  currentFilter = value;
  byId('filter-select').value = value;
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
  if (button) button.hidden = !byId('search-input').value.trim();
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
    currentSearch = event.target.value;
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
    currentPriorityFilter = event.target.value;
    syncControlState();
    fetchAndRenderTasks();
  };
  byId('sort-select').onchange = (event) => {
    currentSort = event.target.value;
    fetchAndRenderTasks();
  };
  byId('clear-filters-btn').onclick = clearFilters;
  byId('export-btn').onclick = exportCurrentTasks;
  byId('view-grid-btn').onclick = () => setViewMode('grid');
  byId('view-list-btn').onclick = () => setViewMode('list');
  document.querySelectorAll('.priority-segment').forEach((button) => {
    button.onclick = () => {
      currentPriorityFilter = currentPriorityFilter === button.dataset.priorityFilter
        ? 'all'
        : button.dataset.priorityFilter;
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
      else if (activeModalId === 'auth-modal') closeAuthModal();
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
    if (event.target === byId('auth-modal') || event.target.closest('#auth-modal .modal-overlay')) closeAuthModal();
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
