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
    'quick-add-btn',
    'view-list-btn',
    'tab-count-all',
    'tab-count-overdue',
    'demo-login-btn',
    'export-btn',
    'auth-modal',
    'delete-modal'
  ].forEach((id) => {
    assert.match(html, new RegExp(`id="${id}"`));
  });
  assert.match(html, /class="status-tabs"/);
  assert.match(html, /data-view="grid"/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /tabindex="-1"/);
});

test('client script keeps modal keyboard behavior and safe CSV export', () => {
  const script = readProjectFile('public/script.js');

  assert.match(script, /function trapModalFocus/);
  assert.match(script, /function setViewMode/);
  assert.match(script, /function requestDeleteConfirmation/);
  assert.match(script, /delete-modal-description/);
  assert.match(script, /tab-count-all/);
  assert.match(script, /function renderErrorState/);
  assert.match(script, /function isTypingTarget/);
  assert.match(script, /lastFocusedElement/);
  assert.match(script, /if \(!authToken\) return;/);
  assert.match(script, /sessionStorage\.getItem/);
  assert.doesNotMatch(script, /localStorage\.(getItem|setItem)/);
  assert.doesNotMatch(script, /\bconfirm\(/);
  assert.match(script, /function csvCell/);
  assert.ok(script.includes('/^[=+\\-@]/'));
});

test('styles include presentation states for the prototype workflow', () => {
  const styles = readProjectFile('public/styles.css');

  [
    '.stats-summary',
    '.status-tabs',
    '.view-toggle',
    '.progress-summary',
    '.skeleton-card',
    '.danger-btn',
    '.toast',
    '.empty-state',
    '.search-clear-btn',
    '.modal-open'
  ].forEach((selector) => {
    assert.match(styles, new RegExp(selector.replace('.', '\\.')));
  });
  assert.match(styles, /body\[data-view="list"\]/);
  assert.doesNotMatch(styles, /letter-spacing:\s*-/);
});
