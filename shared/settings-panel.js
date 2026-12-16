/**
 * SettingsPanel — compact, collapsible settings tiles with live summary chips.
 *
 * SettingsPanel.mount({
 *   grid: element | id,                       // where the tiles are built (2 columns on wide screens)
 *   storageKey: 'name',                       // optional: remembers which tiles are open
 *   panels: [{
 *     key, title, icon, body,                 // body: existing element (moved, so ids and values are kept)
 *     summary: () => [{ text, tone }],        // tone: on | off | info | warn
 *     onOpen: () => {}                        // optional
 *   }]
 * })
 *
 * Summaries are recomputed on any input/change inside the grid; call SettingsPanel.refresh()
 * after populating fields programmatically.
 */
const SettingsPanel = (() => {
  const TONES = {
    on: 'bg-green-900/60 text-green-300 border-green-700/60',
    off: 'bg-gray-700/60 text-gray-400 border-gray-600/60',
    info: 'bg-blue-900/50 text-blue-200 border-blue-700/50',
    warn: 'bg-yellow-900/50 text-yellow-300 border-yellow-700/50'
  };
  const tiles = new Map();
  let storageKey = null;
  let root = null;

  function escapeText(t) {
    return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function readStored() {
    try { return JSON.parse(localStorage.getItem(storageKey) || '[]'); } catch (e) { return []; }
  }

  function persist() {
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify([...tiles.values()].filter(t => t.open).map(t => t.cfg.key))); } catch (e) { /* storage unavailable */ }
  }

  function setOpen(key, open) {
    const tile = tiles.get(key);
    if (!tile || tile.open === open) return;
    tile.open = open;
    tile.section.classList.toggle('sp-open', open);
    tile.button.setAttribute('aria-expanded', String(open));
    tile.bodyWrap.hidden = !open;
    if (open && typeof tile.cfg.onOpen === 'function') tile.cfg.onOpen();
    persist();
  }

  function renderChips(tile) {
    let chips = [];
    try { chips = tile.cfg.summary ? tile.cfg.summary() : []; } catch (e) { console.error('SettingsPanel summary failed:', tile.cfg.key, e); }
    tile.chips.innerHTML = chips.map(c =>
      `<span class="sp-chip border ${TONES[c.tone] || TONES.info}">${escapeText(c.text)}</span>`).join('');
  }

  function refresh() { tiles.forEach(renderChips); }

  function mount(options) {
    root = typeof options.grid === 'string' ? document.getElementById(options.grid) : options.grid;
    storageKey = options.storageKey || null;
    const stored = new Set(storageKey ? readStored() : []);
    root.innerHTML = '';

    const bar = document.createElement('div');
    bar.className = 'sp-bar';
    bar.innerHTML = `<h2 class="sp-heading">Assignment Settings</h2>
      <div class="flex gap-2">
        <button type="button" class="sp-link" data-sp-all="open">Expand all</button>
        <button type="button" class="sp-link" data-sp-all="close">Collapse all</button>
      </div>`;
    bar.addEventListener('click', e => {
      const mode = e.target.dataset && e.target.dataset.spAll;
      if (!mode) return;
      tiles.forEach((_, key) => setOpen(key, mode === 'open'));
    });
    root.appendChild(bar);

    const grid = document.createElement('div');
    grid.className = 'sp-grid';
    root.appendChild(grid);

    options.panels.forEach(cfg => {
      const body = typeof cfg.body === 'string' ? document.getElementById(cfg.body) : cfg.body;
      if (!body) return;
      // The pre-redesign sections animated max-height; the tile now controls visibility.
      body.classList.remove('collapsible-content');
      body.style.maxHeight = 'none';
      body.style.overflow = 'visible';
      body.classList.remove('hidden');
      body.querySelectorAll(':scope > .px-6').forEach(el => { el.classList.remove('px-6', 'pb-6'); el.classList.add('px-4', 'pb-4', 'pt-2'); });

      const section = document.createElement('section');
      section.className = 'sp-tile';
      section.dataset.key = cfg.key;
      const bodyId = `sp-body-${cfg.key}`;
      section.innerHTML = `
        <h3 class="sp-title-row">
          <button type="button" class="sp-head" aria-expanded="false" aria-controls="${bodyId}">
            <span class="sp-icon" aria-hidden="true">${cfg.icon || ''}</span>
            <span class="sp-title">${escapeText(cfg.title)}</span>
            <span class="sp-chev" aria-hidden="true">▶</span>
            <span class="sp-chips"></span>
          </button>
        </h3>
        <div class="sp-body" id="${bodyId}" hidden></div>`;
      const bodyWrap = section.querySelector('.sp-body');
      bodyWrap.appendChild(body);
      grid.appendChild(section);

      const tile = { cfg, section, bodyWrap, open: false, button: section.querySelector('.sp-head'), chips: section.querySelector('.sp-chips') };
      tiles.set(cfg.key, tile);
      tile.button.addEventListener('click', () => setOpen(cfg.key, !tile.open));
      if (stored.has(cfg.key)) setOpen(cfg.key, true);
    });

    root.addEventListener('input', refresh);
    root.addEventListener('change', refresh);
    root.addEventListener('click', () => setTimeout(refresh, 0));
    refresh();
  }

  return { mount, refresh, open: key => setOpen(key, true), close: key => setOpen(key, false), toggle: key => setOpen(key, !(tiles.get(key) || {}).open) };
})();
