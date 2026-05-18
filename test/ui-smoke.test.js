const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.join(__dirname, '..');

function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('main page is self-contained and exposes demo-ready controls', () => {
  const html = readProjectFile('index.html');

  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css"/);
  assert.match(html, /<script src="\.\/script\.js" defer><\/script>/);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i);

  [
    'search-input',
    'stats-summary',
    'progress-summary',
    'workload-summary',
    'quick-add-btn',
    'view-list-btn',
    'tab-count-all',
    'tab-count-overdue',
    'tab-count-due-soon',
    'stat-due-soon',
    'focus-task-card',
    'focus-task-title',
    'focus-task-action',
    'priority-high-bar',
    'visible-count',
    'title-count',
    'description-count',
    'priority-field-label',
    'edit-due-date',
    'demo-login-btn',
    'export-btn',
    'auth-modal',
    'delete-modal',
    'discard-modal',
    'cancel-discard-btn',
    'confirm-discard-btn'
  ].forEach((id) => {
    assert.match(html, new RegExp(`id="${id}"`));
  });
  assert.match(html, /class="status-tabs"/);
  assert.match(html, /class="stat-card stat-filter"/);
  assert.match(html, /data-filter="dueSoon"/);
  assert.match(html, /data-view="grid"/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /aria-busy="false"/);
  assert.match(html, /class="toggle-switch" for="edit-completed"/);
  assert.match(html, /id="search-input"[^>]+maxlength="120"/);
  assert.match(html, /id="auth-email"[^>]+maxlength="254"/);
  assert.match(html, /id="auth-password"[^>]+maxlength="512"/);
  assert.match(html, /tabindex="-1"/);
});

test('client script keeps modal keyboard behavior and safe CSV export', () => {
  const script = readProjectFile('public/script.js');

  assert.match(script, /function trapModalFocus/);
  assert.match(script, /function setViewMode/);
  assert.match(script, /function requestDeleteConfirmation/);
  assert.match(script, /function requestDiscardConfirmation/);
  assert.match(script, /function isTaskFormDirty/);
  assert.match(script, /function getTaskFormSnapshot/);
  assert.match(script, /delete-modal-description/);
  assert.match(script, /tab-count-all/);
  assert.match(script, /function renderErrorState/);
  assert.match(script, /function setTaskBoardBusy/);
  assert.match(script, /function renderWorkloadSummary/);
  assert.match(script, /function updatePrioritySegment/);
  assert.match(script, /function normalizeToastMessage/);
  assert.match(script, /function normalizeToastAction/);
  assert.match(script, /TOAST_MAX_DURATION/);
  assert.match(script, /function getViewContext/);
  assert.match(script, /function formatFilterLabel/);
  assert.match(script, /function setTaskActionPending/);
  assert.match(script, /function restoreDeletedTask/);
  assert.match(script, /function scrollToTask/);
  assert.match(script, /function jumpToFocusTask/);
  assert.match(script, /card\.tabIndex = -1/);
  assert.match(script, /aria-busy', 'false'/);
  assert.match(script, /card\.focus\(\{ preventScroll: true \}\)/);
  assert.match(script, /aria-busy', String\(isPending\)/);
  assert.match(script, /function hasActiveFilters/);
  assert.match(script, /function updateToolbarAvailability/);
  assert.match(script, /function clearFilterSortFeedback/);
  assert.match(script, /function getTaskFormValidation/);
  assert.match(script, /function updateTaskFormState/);
  assert.match(script, /function updateTaskFormCounters/);
  assert.match(script, /function getAuthFormValidation/);
  assert.match(script, /function updateAuthFormState/);
  assert.match(script, /function handleAuthInput/);
  assert.match(script, /let isDemoSubmitting = false/);
  assert.match(script, /function setDemoSubmitting/);
  assert.match(script, /demoButton\.disabled = isAuthSubmitting \|\| isDemoSubmitting/);
  assert.match(script, /const canCloseAuthModal = options\.closeWithoutToken === true \|\| Boolean\(authToken\)/);
  assert.doesNotMatch(script, /const authToken\s*=\s*authTokenForClose/);
  assert.match(script, /function parseJsonResponse\(resp, options = \{\}\)/);
  assert.match(script, /const clearOnUnauthorized = options\.clearOnUnauthorized !== false/);
  assert.match(script, /function throwResponseError/);
  assert.match(script, /function handleUnauthorizedResponse/);
  assert.match(script, /fetchController\.abort\(\)/);
  assert.match(script, /setTaskBoardBusy\(false\)/);
  assert.match(script, /err\.status === 401\) return/);
  assert.match(script, /Please log in again before saving this task\./);
  assert.match(script, /err\.status === 401/);
  assert.match(script, /parseJsonResponse\(response, \{ clearOnUnauthorized: false \}\)/);
  assert.match(script, /new-password/);
  assert.match(script, /function syncPriorityPicker/);
  assert.match(script, /function syncDatePresets/);
  assert.match(script, /function getDateOffsetInputValue/);
  assert.match(script, /function setDueDatePreset/);
  assert.match(script, /function isTypingTarget/);
  assert.match(script, /lastFocusedElement/);
  assert.match(script, /focusTask/);
  assert.match(script, /dataset\.taskId/);
  assert.match(script, /dataset\.priorityFilter/);
  assert.match(script, /chip-remove/);
  assert.match(script, /aria-label', 'Active filters'/);
  assert.match(script, /part\.clear\(\);\s+syncControlState\(\);\s+setSearchClearVisibility\(\);/);
  assert.match(script, /sessionStorage\.getItem/);
  assert.doesNotMatch(script, /localStorage\.(getItem|setItem)/);
  assert.match(script, /fetch\(\`\$\{API_BASE\}\/\$\{isSignup \? 'signup' : 'login'\}`,\s*{[\s\S]*credentials:\s*'omit'/);
  assert.match(script, /fetch\(\`\$\{API_BASE\}\/demo-login`\,\s*{[\s\S]*credentials:\s*'omit'/);
  assert.match(script, /headers\.Authorization = `Bearer/);
  assert.match(script, /credentials: 'omit'/);
  assert.doesNotMatch(script, /\bconfirm\(/);
  assert.match(script, /function csvCell/);
  assert.match(script, /exported\./);
  assert.ok(script.includes('/^[=+\\-@]/'));
  assert.ok(script.includes('/^\\s/.test(text)'));
});

test('styles include presentation states for the prototype workflow', () => {
  const styles = readProjectFile('public/styles.css');

  [
    '.stats-summary',
    '.stat-filter',
    '.workload-summary',
    '.insight-card',
    '.action-card',
    '.insight-action',
    '.priority-meter',
    '.priority-segment',
    '.priority-picker',
    '.priority-option',
    '.date-presets',
    '.date-preset',
    '.date-preset.active',
    '.field-heading',
    '.field-count',
    '.auth-brand',
    '.status-tabs',
    '.view-toggle',
    '.progress-summary',
    '.skeleton-card',
    '.task-board',
    '.danger-btn',
    '.toast',
    '.toast-action',
    '.empty-state',
    '.search-clear-btn',
    '.output.is-pending',
    '.output:focus-visible',
    '.output.spotlight',
    '.output.completed',
    '.chip-remove',
    '.modal-open'
  ].forEach((selector) => {
    assert.match(styles, new RegExp(selector.replace('.', '\\.')));
  });
  assert.ok(styles.includes('.task-board[aria-busy="true"]'));
  assert.ok(styles.includes('.output[aria-busy="true"]'));
  assert.match(styles, /body\[data-view="list"\]/);
  assert.doesNotMatch(styles, /letter-spacing:\s*-/);
});
