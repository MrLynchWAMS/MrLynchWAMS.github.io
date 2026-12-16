/**
 * FocusWidget — shared Focus Mode settings UI for the assignment editors.
 *
 * Usage:
 *   1. Add <div id="focus-widget-container"></div> in the HTML
 *   2. Load ./shared/focus-policy.js and ./shared/focus-widget.js
 *   3. FocusWidget.render() once the DOM is ready, then FocusWidget.populate(assignmentData)
 *   4. FocusWidget.read() during save -> { focusModeEnabled, focusModeAction, focusSettings }
 */
const FocusWidget = (() => {
  const P = FocusPolicy;
  const NUMERIC = ['ignoreUnderSeconds', 'briefLeaveSeconds', 'briefLeavesAllowed', 'freeStrikes', 'pointsPerStrike', 'maxPointsOff', 'auraPerStrike', 'maxAuraLoss', 'lockAfterStrikes'];
  const SELECTS = ['rightClick', 'dragDrop', 'shortcuts', 'warn', 'auraMode'];
  const id = key => `fw-${key}`;
  let container = null;
  let currentPreset = P.DEFAULTS.preset;
  let embedded = false;

  function eventSelect(key, label, hint) {
    return `
      <div>
        <label class="block text-sm font-semibold text-white mb-1" for="${id(key)}">${label}</label>
        <select id="${id(key)}" class="fw-field w-full p-2 bg-gray-700 rounded border border-gray-600 text-sm">
          <option value="allow">Allow (do nothing)</option>
          <option value="block">Block it, don't count</option>
          <option value="block_count">Block it and count as a violation</option>
        </select>
        <p class="text-xs text-gray-500 mt-1">${hint}</p>
      </div>`;
  }

  function numberField(key, label, { min = 0, max = 1000, step = 1, hint = '' } = {}) {
    return `
      <div>
        <label class="block text-sm text-gray-300 mb-1" for="${id(key)}">${label}</label>
        <input type="number" id="${id(key)}" min="${min}" max="${max}" step="${step}"
          class="fw-field w-full p-2 bg-gray-700 rounded border border-gray-600 text-sm">
        ${hint ? `<p class="text-xs text-gray-500 mt-1">${hint}</p>` : ''}
      </div>`;
  }

  function buildHTML() {
    // Embedded: the host supplies the card, title and summary; only the controls are rendered.
    const head = embedded ? '' : `
      <div class="flex items-center gap-3 mb-2">
        <span class="text-2xl">🔒</span>
        <h2 class="text-2xl font-bold text-yellow-400">Focus Mode</h2>
      </div>`;
    const presetCards = Object.entries(P.PRESETS).map(([key, preset]) => `
      <label class="fw-preset-card cursor-pointer bg-gray-900/60 border border-gray-600 rounded-lg p-3 hover:border-yellow-400 transition-colors" data-preset="${key}">
        <input type="radio" name="fw-preset" value="${key}" class="sr-only">
        <div class="font-semibold text-white">${preset.icon} ${preset.label}</div>
        <p class="text-xs text-gray-400 mt-1">${preset.description}</p>
      </label>`).join('');

    return `
    <div class="${embedded ? 'px-4 pb-4 pt-1' : 'bg-gray-800 p-6 rounded-lg mb-8 border border-red-900/30'}">
      ${head}
      <p class="text-gray-400 ${embedded ? 'text-sm' : ''} mb-4">Monitors students for leaving the assignment (tab switches, side panels, other windows)
        and optionally blocks right-click and shortcuts. Every event is recorded with how long the student was away,
        and <em>you</em> decide what counts and what it costs.</p>

      <label class="flex items-center cursor-pointer mb-4">
        <input type="checkbox" id="focusModeEnabled" class="w-5 h-5 text-red-500 rounded focus:ring-red-500 bg-gray-700 border-gray-500">
        <span class="ml-3 text-lg font-semibold text-white">Enable Focus Mode</span>
      </label>

      <div id="fw-options" class="hidden space-y-6">
        <div>
          <h3 class="font-semibold text-white mb-2">Start from a preset</h3>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-3" id="fw-presets">
            ${presetCards}
          </div>
          <p id="fw-legacy-note" class="hidden text-xs text-yellow-300 mt-2">This assignment uses the original Focus Mode rules (every event counts, no grace).
            Pick a preset or adjust the options below to update it.</p>
        </div>

        <div class="bg-gray-700/30 p-4 rounded-lg border border-gray-700">
          <h3 class="font-semibold text-white mb-1">1. What counts as a violation?</h3>
          <p class="text-xs text-gray-400 mb-3">Browsers can't tell a Chromebook notification from a student opening another tab,
            but they can tell <strong>how long</strong> the student was gone. Short absences are ignored or forgiven; long ones count.</p>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
            ${numberField('ignoreUnderSeconds', 'Ignore absences shorter than (sec)', { max: 60, hint: 'Pop-ups and focus flickers. Not even logged.' })}
            ${numberField('briefLeaveSeconds', 'Brief absence is up to (sec)', { max: 600, hint: 'Longer than this always counts.' })}
            ${numberField('briefLeavesAllowed', 'Brief absences forgiven', { max: 100, hint: 'First N brief absences are free.' })}
          </div>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            ${eventSelect('rightClick', 'Right-click', 'Right-clicks are often accidental, so "Allow" or "Block, don\'t count" is recommended.')}
            ${eventSelect('dragDrop', 'Drag and drop', 'Stops dragging images to a side panel or search tool.')}
            ${eventSelect('shortcuts', 'Dev-tools, print, save, view-source shortcuts', 'F12, Ctrl+Shift+I/J, Ctrl+P/S/U.')}
          </div>
        </div>

        <div class="bg-gray-700/30 p-4 rounded-lg border border-gray-700">
          <h3 class="font-semibold text-white mb-1">2. What happens when something counts?</h3>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
            <div>
              <label class="block text-sm text-gray-300 mb-1" for="${id('warn')}">Tell the student</label>
              <select id="${id('warn')}" class="fw-field w-full p-2 bg-gray-700 rounded border border-gray-600 text-sm">
                <option value="none">Silently (teacher sees it)</option>
                <option value="toast">Small reminder</option>
                <option value="overlay">Full-screen warning</option>
              </select>
            </div>
            ${numberField('freeStrikes', 'Free violations first', { max: 100, hint: 'Warned and logged, but no penalty yet.' })}
            ${numberField('lockAfterStrikes', 'Auto-submit & lock after (violations)', { max: 100, hint: '0 = never lock. Most low-stakes work should use 0.' })}
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div class="bg-gray-800 p-3 rounded border border-gray-600">
              <p class="text-sm font-semibold text-white mb-2">Score deduction</p>
              <div class="grid grid-cols-2 gap-3">
                ${numberField('pointsPerStrike', 'Points off per violation', { max: 100, step: 0.5, hint: '0 = none. Percentage points off the overall score.' })}
                ${numberField('maxPointsOff', 'Never more than', { max: 100, step: 0.5, hint: 'Cap on total points off.' })}
              </div>
            </div>
            <div class="bg-gray-800 p-3 rounded border border-gray-600">
              <p class="text-sm font-semibold text-white mb-2">Aura penalty</p>
              <select id="${id('auraMode')}" class="fw-field w-full p-2 mb-3 bg-gray-700 rounded border border-gray-600 text-sm">
                <option value="none">No Aura penalty</option>
                <option value="per_strike">Lose Aura per violation</option>
                <option value="forfeit">Forfeit this assignment's Aura</option>
              </select>
              <div id="fw-aura-fields" class="grid grid-cols-2 gap-3">
                ${numberField('auraPerStrike', 'Aura lost per violation', { max: 10000 })}
                ${numberField('maxAuraLoss', 'Never more than', { max: 100000, hint: '0 = no cap.' })}
              </div>
            </div>
          </div>
          <p class="text-xs text-gray-500 mt-3">Penalties are recalculated live. If you excuse a violation on the dashboard,
            the student's score and Aura are restored automatically.</p>
        </div>

        <div class="bg-gray-900/60 p-4 rounded-lg border border-yellow-900/40">
          <h3 class="font-semibold text-yellow-300 mb-2">What students will experience</h3>
          <ul id="fw-summary" class="list-disc list-inside text-sm text-gray-300 space-y-1"></ul>
        </div>
      </div>
    </div>`;
  }

  function el(key) { return container.querySelector(`#${id(key)}`); }
  function enabledBox() { return container.querySelector('#focusModeEnabled'); }

  function writeSettings(s) {
    SELECTS.forEach(k => { el(k).value = s[k]; });
    NUMERIC.forEach(k => { el(k).value = s[k]; });
    currentPreset = s.preset;
    container.querySelectorAll('input[name="fw-preset"]').forEach(r => { r.checked = r.value === currentPreset; });
    refresh();
  }

  function readSettings() {
    const raw = { preset: currentPreset };
    SELECTS.forEach(k => { raw[k] = el(k).value; });
    NUMERIC.forEach(k => { raw[k] = el(k).value; });
    return P.sanitize(raw);
  }

  function refresh() {
    container.querySelector('#fw-options').classList.toggle('hidden', !enabledBox().checked);
    container.querySelector('#fw-aura-fields').classList.toggle('hidden', el('auraMode').value !== 'per_strike');
    const preset = currentPreset;
    container.querySelectorAll('.fw-preset-card').forEach(card => {
      const active = card.dataset.preset === preset;
      card.classList.toggle('border-yellow-400', active);
      card.classList.toggle('bg-yellow-900/20', active);
      card.classList.toggle('border-gray-600', !active);
    });
    container.querySelector('#fw-legacy-note').classList.toggle('hidden', preset !== 'legacy');
    container.querySelector('#fw-summary').innerHTML = P.describe(readSettings()).map(line => `<li>${line}</li>`).join('');
  }

  function render(containerId = 'focus-widget-container', options = {}) {
    embedded = !!options.embedded;
    container = document.getElementById(containerId);
    container.innerHTML = buildHTML();
    enabledBox().addEventListener('change', refresh);
    container.querySelectorAll('input[name="fw-preset"]').forEach(radio => {
      radio.addEventListener('change', () => writeSettings(P.fromPreset(radio.value)));
    });
    // Editing any field by hand means the settings no longer match a preset.
    container.querySelectorAll('.fw-field').forEach(field => {
      field.addEventListener('input', () => {
        currentPreset = 'custom';
        container.querySelectorAll('input[name="fw-preset"]').forEach(r => { r.checked = false; });
        refresh();
      });
    });
    writeSettings(P.fromPreset(P.DEFAULTS.preset));
  }

  function populate(assignmentData) {
    const settings = P.fromAssignment(assignmentData);
    enabledBox().checked = !!settings;
    writeSettings(settings || P.fromPreset(P.DEFAULTS.preset));
  }

  function read() {
    const settings = readSettings();
    return {
      focusModeEnabled: enabledBox().checked,
      focusModeAction: P.legacyAction(settings),
      focusSettings: settings
    };
  }

  // Short status for host UIs that show a collapsed summary.
  function summary() {
    if (!container || !enabledBox()) return [];
    if (!enabledBox().checked) return [{ text: 'Off', tone: 'off' }];
    const preset = P.PRESETS[currentPreset];
    const settings = readSettings();
    const chips = [{ text: 'On', tone: 'on' }, { text: preset ? preset.label : 'Custom', tone: 'info' }];
    if (settings.lockAfterStrikes > 0) chips.push({ text: `Locks after ${settings.lockAfterStrikes}`, tone: 'warn' });
    return chips;
  }

  return { render, populate, read, summary };
})();
