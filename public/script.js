const API_BASE = window.location.origin;

let authToken = getStoredAuth('token');
let currentName = getStoredAuth('name');
let currentEmail = getStoredAuth('email');
let currentTodos = [];
let currentFilter = 'all';
let currentPriorityFilter = 'all';
let currentSort = 'createdAt';
let currentSearch = '';
let currentView = getStoredAuth('viewMode') || 'grid';
let editingTodoId = null;
let isEditMode = false;
let toastTimer = null;
let fetchController = null;
let searchDebounceTimer = null;
let activeModalId = null;
let lastFocusedElement = null;
let isSignupMode = false;
let pendingDeleteResolve = null;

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

function showToast(message) {
  const toast = byId('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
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

function setTodoShellVisibility(isVisible) {
  document.querySelector('.todo-controls').hidden = !isVisible;
  byId('stats-summary').hidden = !isVisible;
  byId('progress-summary').hidden = !isVisible;
  document.querySelector('.todo-board').hidden = !isVisible;
  byId('add-todo-btn').hidden = !isVisible;
  byId('quick-add-btn').hidden = !isVisible;
  byId('workspace-subtitle').textContent = isVisible
    ? `${currentName || 'Your'} workspace is ready.`
    : 'Sign in to load your workspace.';
}

function buildTodosUrl() {
  const params = new URLSearchParams();
  if (currentFilter !== 'all') params.set('filter', currentFilter);
  if (currentPriorityFilter !== 'all') params.set('priority', currentPriorityFilter);
  if (currentSearch.trim()) params.set('search', currentSearch.trim());
  params.set('sort', currentSort);
  return `${API_BASE}/todos?${params.toString()}`;
}

async function fetchAndRenderTodos({ showLoading = true } = {}) {
  if (!checkAuth()) return;
  if (fetchController) {
    fetchController.abort();
  }
  const controller = new AbortController();
  fetchController = controller;
  if (showLoading) setLoading(true);
  try {
    const [todos, stats] = await Promise.all([
      fetchWithAuth(buildTodosUrl(), { signal: controller.signal }).then(parseJsonResponse),
      fetchWithAuth(`${API_BASE}/todos/stats`, { signal: controller.signal }).then(parseJsonResponse)
    ]);
    if (controller !== fetchController) return;
    renderTodos(todos);
    renderStats(stats);
  } catch (err) {
    if (err.name === 'AbortError') return;
    renderErrorState(err.message || 'Unable to load todos.');
    showToast(err.message || 'Unable to load todos.');
  } finally {
    if (controller === fetchController) {
      fetchController = null;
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
  retry.onclick = () => fetchAndRenderTodos();
  empty.append(title, detail, retry);
  outputContainer.appendChild(empty);
}

function scheduleFetchAndRenderTodos(delay = 250) {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => fetchAndRenderTodos({ showLoading: false }), delay);
}

function renderTodos(data = []) {
  currentTodos = Array.isArray(data) ? data : [];
  const outputContainer = document.querySelector('.outputData');
  outputContainer.innerHTML = '';
  updateFilterSortFeedback();

  if (!currentTodos.length) {
    renderEmptyState(outputContainer);
    return;
  }

  currentTodos.forEach((todo) => {
    const card = document.createElement('article');
    const isOverdue = todo.dueDate && !todo.completed && getDueDateTime(todo.dueDate) < Date.now();
    card.className = `output ${todo.completed ? 'completed' : ''} ${isOverdue ? 'overdue' : ''}`.trim();
    card.dataset.priority = todo.priority || 'medium';

    const badge = document.createElement('span');
    badge.className = `status-badge ${todo.completed ? 'completed' : 'active'}`;
    badge.textContent = todo.completed ? 'Completed' : isOverdue ? 'Overdue' : 'Active';

    const header = document.createElement('div');
    header.className = 'todo-card-header';

    const title = document.createElement('h2');
    title.className = 'todo-title';
    title.textContent = todo.title;
    header.append(title, badge);

    const desc = document.createElement('p');
    desc.className = 'todo-description';
    desc.textContent = todo.description;

    const priority = document.createElement('div');
    const priorityValue = todo.priority || 'medium';
    priority.className = `todo-priority priority-${priorityValue}`;
    priority.textContent = `Priority: ${priorityValue.toUpperCase()}`;

    const dueDate = document.createElement('div');
    dueDate.className = 'todo-due-date';
    dueDate.textContent = getDueDateLabel(todo.dueDate, isOverdue);
    if (isOverdue) dueDate.classList.add('overdue');
    if (!isOverdue && isDueSoon(todo.dueDate)) dueDate.classList.add('due-soon');

    const timestamps = document.createElement('div');
    timestamps.className = 'todo-timestamp';
    timestamps.textContent = `Created ${formatDateTime(todo.createdAt)} | Updated ${formatDateTime(todo.updatedAt)}`;

    const actions = document.createElement('div');
    actions.className = 'todo-actions';
    actions.append(
      buildTodoButton(
        todo.completed ? 'Reopen' : 'Complete',
        'toggle',
        () => toggleComplete(todo.id),
        `${todo.completed ? 'Reopen' : 'Complete'} ${todo.title}`
      ),
      buildTodoButton('Delete', 'delete', () => confirmDelete(todo), `Delete ${todo.title}`),
      buildTodoButton('Edit', 'edit', () => openEditModal(todo), `Edit ${todo.title}`)
    );

    const meta = document.createElement('div');
    meta.className = 'todo-meta';
    meta.append(priority, dueDate);

    card.append(header, desc, meta, timestamps, actions);
    outputContainer.appendChild(card);
  });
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

function buildTodoButton(label, className, onClick, ariaLabel = label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `todo-btn ${className}`;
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

function renderStats(stats = {}) {
  const total = stats.total ?? 0;
  const completed = stats.completed ?? 0;
  const progress = total ? Math.round((completed / total) * 100) : 0;
  byId('stat-total').textContent = total;
  byId('stat-active').textContent = stats.active ?? 0;
  byId('stat-completed').textContent = completed;
  byId('stat-overdue').textContent = stats.overdue ?? 0;
  byId('stat-progress-label').textContent = `${progress}%`;
  byId('stat-progress-bar').style.width = `${progress}%`;
  byId('tab-count-all').textContent = total;
  byId('tab-count-active').textContent = stats.active ?? 0;
  byId('tab-count-completed').textContent = completed;
  byId('tab-count-overdue').textContent = stats.overdue ?? 0;
}

function clearStats() {
  renderStats({ total: 0, active: 0, completed: 0, overdue: 0 });
}

function openCreateModal() {
  isEditMode = false;
  editingTodoId = null;
  byId('modal-title').textContent = 'Add To-Do';
  byId('save-edit-btn').textContent = 'Add';
  byId('edit-title').value = '';
  byId('edit-desc').value = '';
  byId('edit-completed').checked = false;
  byId('edit-due-date').value = '';
  byId('edit-priority').value = 'medium';
  byId('completed-checkbox-field').hidden = true;
  setFormError('');
  showModal('edit-modal');
  setTimeout(() => byId('edit-title').focus(), 100);
}

function openEditModal(todo) {
  isEditMode = true;
  editingTodoId = todo.id;
  byId('modal-title').textContent = 'Edit To-Do';
  byId('save-edit-btn').textContent = 'Save';
  byId('edit-title').value = todo.title;
  byId('edit-desc').value = todo.description;
  byId('edit-completed').checked = todo.completed;
  byId('edit-due-date').value = getDateInputValue(todo.dueDate);
  byId('edit-priority').value = todo.priority || 'medium';
  byId('completed-checkbox-field').hidden = false;
  setFormError('');
  showModal('edit-modal');
  setTimeout(() => byId('edit-title').focus(), 100);
}

function closeEditModal() {
  hideModal('edit-modal');
  editingTodoId = null;
  isEditMode = false;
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

function setFormError(message) {
  const formError = byId('todo-form-error');
  formError.textContent = message;
  formError.hidden = !message;
}

function setFormSubmitting(isSubmitting) {
  const button = byId('save-edit-btn');
  button.disabled = isSubmitting;
  button.textContent = isSubmitting ? 'Saving...' : isEditMode ? 'Save' : 'Add';
}

function showAuthModal(isSignup = false) {
  byId('auth-modal-title').textContent = isSignup ? 'Sign Up' : 'Login';
  byId('auth-submit-btn').textContent = isSignup ? 'Sign Up' : 'Login';
  byId('auth-toggle-link').textContent = isSignup ? 'Already have an account? Login' : "Don't have an account? Sign up";
  byId('auth-name-field').hidden = !isSignup;
  byId('auth-name').value = '';
  byId('auth-email').value = '';
  byId('auth-password').value = '';
  setAuthMessage('');
  showModal('auth-modal');
  isSignupMode = isSignup;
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
  const submitButton = byId('auth-submit-btn');
  const demoButton = byId('demo-login-btn');
  submitButton.disabled = isSubmitting;
  demoButton.disabled = isSubmitting;
  submitButton.textContent = isSubmitting ? 'Working...' : isSignupMode ? 'Sign Up' : 'Login';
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
  fetchAndRenderTodos();
}

function showAuthButtons() {
  byId('login-btn').hidden = false;
  byId('register-btn').hidden = false;
  byId('logout-btn').hidden = true;
  byId('user-info').textContent = '';
  setTodoShellVisibility(false);
}

function hideAuthButtons() {
  byId('login-btn').hidden = true;
  byId('register-btn').hidden = true;
  byId('logout-btn').hidden = false;
  setTodoShellVisibility(true);
}

function clearAuth() {
  authToken = null;
  currentName = null;
  currentEmail = null;
  removeStoredAuth('token');
  removeStoredAuth('name');
  removeStoredAuth('email');
  currentTodos = [];
  clearStats();
  document.querySelector('.outputData').innerHTML = '';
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

async function submitTodoForm(event) {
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

  if (!title || !description) return setFormError('Title and description are required.');
  if (title.length > 120) return setFormError('Title must be 120 characters or fewer.');
  if (description.length > 1200) return setFormError('Description must be 1200 characters or fewer.');

  const url = isEditMode && editingTodoId ? `${API_BASE}/todos/${editingTodoId}` : `${API_BASE}/todos`;
  const method = isEditMode && editingTodoId ? 'PUT' : 'POST';
  const body = method === 'POST' ? { ...payload, completed: false } : payload;

  setFormError('');
  setFormSubmitting(true);
  try {
    await fetchWithAuth(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(parseJsonResponse);
    closeEditModal();
    await fetchAndRenderTodos();
    showToast(method === 'POST' ? 'Todo created.' : 'Todo updated.');
  } catch (err) {
    setFormError(err.message || 'Failed to save todo.');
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

  if (isSignup && (!name || !email || !password)) {
    return setAuthMessage('Name, email, and password required.');
  }
  if (isSignup && password.length < 8) {
    return setAuthMessage('Password must be at least 8 characters.');
  }
  if (!isSignup && (!email || !password)) {
    return setAuthMessage('Email and password required.');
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
  setLoading(true);
  try {
    await fetchWithAuth(`${API_BASE}/todos/${id}/toggle`, { method: 'PATCH' }).then(parseJsonResponse);
    await fetchAndRenderTodos();
  } catch (err) {
    showToast(err.message || 'Failed to update todo.');
  }
}

async function confirmDelete(todo) {
  if (!(await requestDeleteConfirmation(todo.title))) return;
  setLoading(true);
  try {
    await fetchWithAuth(`${API_BASE}/todos/${todo.id}`, { method: 'DELETE' }).then(parseJsonResponse);
    await fetchAndRenderTodos();
    showToast('Todo deleted.');
  } catch (err) {
    showToast(err.message || 'Failed to delete todo.');
  }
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

function updateFilterSortFeedback() {
  let feedback = byId('filter-sort-feedback');
  if (!feedback) {
    feedback = document.createElement('div');
    feedback.id = 'filter-sort-feedback';
    feedback.className = 'filter-sort-feedback';
    document.querySelector('.todo-controls').after(feedback);
  }

  const parts = [];
  if (currentSearch.trim()) parts.push(`Search: "${currentSearch.trim()}"`);
  if (currentFilter !== 'all') parts.push(`Status: ${capitalize(currentFilter)}`);
  if (currentPriorityFilter !== 'all') parts.push(`Priority: ${capitalize(currentPriorityFilter)}`);
  if (currentSort !== 'createdAt') parts.push(`Sort: ${byId('sort-select').selectedOptions[0].text}`);

  feedback.innerHTML = '';
  parts.forEach((part) => {
    const chip = document.createElement('span');
    chip.className = 'active-chip';
    chip.textContent = part;
    feedback.appendChild(chip);
  });
  feedback.style.display = parts.length ? 'block' : 'none';
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function exportCurrentTodos() {
  if (!currentTodos.length) {
    showToast('There are no todos to export.');
    return;
  }

  const headers = ['id', 'title', 'description', 'completed', 'priority', 'dueDate', 'createdAt', 'updatedAt'];
  const rows = [headers.join(',')];
  currentTodos.forEach((todo) => {
    rows.push([
      todo.id,
      csvCell(todo.title),
      csvCell(todo.description),
      todo.completed ? 'yes' : 'no',
      todo.priority || 'medium',
      todo.dueDate || '',
      todo.createdAt || '',
      todo.updatedAt || ''
    ].join(','));
  });

  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'todos-export.csv';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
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
  fetchAndRenderTodos();
}

function setStatusFilter(value) {
  currentFilter = value;
  byId('filter-select').value = value;
  syncControlState();
  fetchAndRenderTodos();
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
}

function wireEvents() {
  byId('login-btn').onclick = () => showAuthModal(false);
  byId('register-btn').onclick = () => showAuthModal(true);
  byId('add-todo-btn').onclick = openCreateModal;
  byId('quick-add-btn').onclick = openCreateModal;
  byId('close-modal').onclick = closeEditModal;
  byId('todo-form').onsubmit = submitTodoForm;
  byId('auth-form').onsubmit = submitAuthForm;
  byId('demo-login-btn').onclick = loginDemoWorkspace;
  byId('auth-toggle-link').onclick = () => showAuthModal(!isSignupMode);
  byId('cancel-delete-btn').onclick = () => closeDeleteModal(false);
  byId('confirm-delete-btn').onclick = () => closeDeleteModal(true);
  byId('logout-btn').onclick = async () => {
    await fetchWithAuth(`${API_BASE}/logout`, { method: 'POST' }).catch(() => {});
    clearAuth();
    showAuthModal(false);
  };

  byId('search-input').oninput = (event) => {
    currentSearch = event.target.value;
    setSearchClearVisibility();
    scheduleFetchAndRenderTodos();
  };
  byId('filter-select').onchange = (event) => {
    setStatusFilter(event.target.value);
  };
  document.querySelectorAll('.status-tab').forEach((button) => {
    button.onclick = () => setStatusFilter(button.dataset.filter);
  });
  byId('priority-filter-select').onchange = (event) => {
    currentPriorityFilter = event.target.value;
    fetchAndRenderTodos();
  };
  byId('sort-select').onchange = (event) => {
    currentSort = event.target.value;
    fetchAndRenderTodos();
  };
  byId('clear-filters-btn').onclick = clearFilters;
  byId('export-btn').onclick = exportCurrentTodos;
  byId('view-grid-btn').onclick = () => setViewMode('grid');
  byId('view-list-btn').onclick = () => setViewMode('list');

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
    fetchAndRenderTodos();
  };
  searchInput.after(clearSearchButton);

  window.addEventListener('keydown', (event) => {
    trapModalFocus(event);
    if (event.key === 'Escape') {
      if (byId('edit-modal').style.display === 'flex') closeEditModal();
      if (byId('auth-modal').style.display === 'flex') closeAuthModal();
      if (byId('delete-modal').style.display === 'flex') closeDeleteModal(false);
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
  });
}

document.addEventListener('DOMContentLoaded', () => {
  wireEvents();
  setViewMode(currentView);
  syncControlState();
  if (authToken && currentName && currentEmail) {
    byId('user-info').textContent = `${currentName} (${currentEmail})`;
    hideAuthButtons();
    fetchAndRenderTodos();
  } else {
    clearAuth();
    showAuthModal(false);
  }
});
