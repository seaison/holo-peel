/**
 * Compact Obsidian Frosted-Glass Studio Inspector
 * - Clean single-line horizontal sliders (label | track | value)
 * - Live die-cut border width (`模切白边`) control right in the primary design strip
 * - Sticker switcher with live material swatch dots (no duplicate top-left chips)
 * - 3 concise tabs: 光学 / 物理 / 场景 + compact 2-column switch tiles
 */

import { MATERIALS, FINISHES, HOLO_PATTERNS, BORDER_COLORS } from './presets.js';

const FINISH_SWATCH_CLASS = {
  glitter: 'swatch-dot--glitter',
  chrome: 'swatch-dot--chrome',
  clear: 'swatch-dot--clear',
  print: 'swatch-dot--print',
};

const RIM_SWATCH_CLASS = {
  white: 'swatch-dot--rim-white',
  dark: 'swatch-dot--rim-dark',
  clear: 'swatch-dot--rim-clear',
};

export class ConfigPanel {
  constructor(rootEl, { stickers, scene, audio, residue, onFinishChange, onCutChange, onBorderColorChange, onSizeChange, onReset }) {
    this.root = rootEl;
    this.stickers = stickers;
    this.scene = scene;
    this.audio = audio;
    this.residue = residue;
    this.onFinishChange = onFinishChange;
    this.onCutChange = onCutChange;
    this.onBorderColorChange = onBorderColorChange;
    this.onSizeChange = onSizeChange;
    this.onReset = onReset;

    this.selected = stickers[0];
    this.activeTab = 'optics';
    this.controls = {};
    this.dragPos = { x: 0, y: 0 };

    this._build();
    this._bindDragging();
    this.syncFromSticker();

    if (window.innerWidth <= 640) {
      this.root.classList.add('is-collapsed');
    }
  }

  selectSticker(sticker) {
    this.selected = sticker;
    this.syncFromSticker();
  }

  rebuildStickerOptions(selectedSticker = null) {
    this._renderStickerBar();
    const target = selectedSticker || this.stickers[0];
    if (target) this.selectSticker(target);
  }

  _el(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  _addInlineSlider(parent, key, label, min, max, step, fmt, onChange) {
    const row = this._el('div', 'sp-slider-inline');
    row.appendChild(this._el('span', 'sp-slider-name', label));

    const inp = this._el('input', 'sp-range');
    inp.type = 'range';
    inp.min = String(min);
    inp.max = String(max);
    inp.step = String(step);

    const valEl = this._el('span', 'sp-slider-val', '');

    const updateFill = (num) => {
      const pct = ((num - min) / Math.max(1e-6, max - min)) * 100;
      inp.style.setProperty('--pct', `${Math.max(0, Math.min(100, pct))}%`);
      valEl.textContent = fmt(num);
    };

    inp.addEventListener('input', () => {
      const num = parseFloat(inp.value);
      updateFill(num);
      onChange(num);
    });

    row.appendChild(inp);
    row.appendChild(valEl);
    parent.appendChild(row);
    this.controls[key] = { row, inp, valEl, fmt, updateFill };
    return row;
  }

  _addSwitchTile(parent, key, label, onChange) {
    const tile = this._el('label', 'sp-switch-tile');
    tile.appendChild(this._el('span', 'sp-switch-label', label));

    const sw = this._el('span', 'sp-switch');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => onChange(cb.checked));
    sw.appendChild(cb);
    sw.appendChild(this._el('span', 'sp-switch-track'));

    tile.appendChild(sw);
    parent.appendChild(tile);
    this.controls[key] = cb;
    return cb;
  }

  _renderStickerBar() {
    if (!this.stickerBarWrap) return;
    this.stickerBarWrap.innerHTML = '';

    if (this.stickers.length <= 2) {
      const seg = this._el('div', 'sp-sticker-seg');
      for (const st of this.stickers) {
        const btn = this._el('button', 'sp-sticker-btn');
        btn.type = 'button';
        btn.dataset.id = st.id;
        btn.appendChild(this._el('span', `swatch-dot ${FINISH_SWATCH_CLASS[st.finishKey] || ''}`));
        btn.appendChild(this._el('span', '', st.name));
        btn.addEventListener('click', () => this.selectSticker(st));
        seg.appendChild(btn);
      }
      this.stickerBarWrap.appendChild(seg);
    } else {
      const wrap = this._el('div', 'sp-frag-note');
      for (const st of this.stickers) {
        const btn = this._el('button', 'sp-frag-chip');
        btn.type = 'button';
        btn.dataset.id = st.id;
        btn.appendChild(this._el('span', `swatch-dot ${FINISH_SWATCH_CLASS[st.finishKey] || ''}`));
        btn.appendChild(this._el('span', '', st.name));
        btn.addEventListener('click', () => this.selectSticker(st));
        wrap.appendChild(btn);
      }
      this.stickerBarWrap.appendChild(wrap);
    }
  }

  _build() {
    this.root.innerHTML = '';

    // 1. Minimal Draggable Header (Desktop) / Swipeable Bottom-Sheet Bar (Mobile)
    const header = this._el('div', 'sp-header');
    header.title = '拖拽移动控制台 · 双击回到右上角';
    header.appendChild(this._el('span', 'sp-sheet-handle'));

    const titleGroup = this._el('div', 'sp-title-group');
    titleGroup.innerHTML = `
      <svg class="sp-grip" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
        <circle cx="3.5" cy="2.5" r="1.1"/><circle cx="8.5" cy="2.5" r="1.1"/>
        <circle cx="3.5" cy="6" r="1.1"/><circle cx="8.5" cy="6" r="1.1"/>
        <circle cx="3.5" cy="9.5" r="1.1"/><circle cx="8.5" cy="9.5" r="1.1"/>
      </svg>
      <span class="sp-title">控制台</span>
    `;

    // Live active sticker pill visible inside mobile bottom-sheet dock
    const headerPill = this._el('span', 'sp-header-pill');
    this.headerPillDot = this._el('span', 'swatch-dot');
    this.headerPillName = this._el('span', '', '');
    headerPill.appendChild(this.headerPillDot);
    headerPill.appendChild(this.headerPillName);
    titleGroup.appendChild(headerPill);

    const headerActions = this._el('div', 'sp-header-actions');

    // Quick bubble button directly accessible on the collapsed mobile dock bar
    const mobileBubbleBtn = this._el('button', 'sp-mobile-bubble-btn', '+ 气泡');
    mobileBubbleBtn.type = 'button';
    mobileBubbleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.selected && this.selected.mode === 'stuck') {
        this.selected.spawnBubbles(2);
      }
    });

    const collapseBtn = this._el('button', 'sp-icon-btn');
    collapseBtn.type = 'button';
    collapseBtn.title = '折叠 / 展开控制台';
    collapseBtn.setAttribute('aria-label', '折叠或展开控制台');
    collapseBtn.innerHTML = `<svg class="sp-collapse-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l4-4 4 4"/></svg>`;
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.root.classList.toggle('is-collapsed');
    });

    headerActions.appendChild(mobileBubbleBtn);
    headerActions.appendChild(collapseBtn);
    header.appendChild(titleGroup);
    header.appendChild(headerActions);
    this.titlebar = header;

    // 2. Body
    const body = this._el('div', 'sp-body');

    // Sticker switcher (with live swatch dots)
    this.stickerBarWrap = this._el('div', '');
    this._renderStickerBar();
    body.appendChild(this.stickerBarWrap);

    // Primary Design Strip: Material + Finish + Die-Cut Border Width
    const primaryBlock = this._el('div', 'sp-block');

    const matSeg = this._el('div', 'sp-segmented');
    this.materialBtns = new Map();
    for (const [k, v] of Object.entries(MATERIALS)) {
      const btn = this._el('button', 'sp-seg-btn', v.shortLabel || v.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.selected.materialKey = k;
        this.selected.mat = { ...MATERIALS[k] };
        this.syncFromSticker();
      });
      matSeg.appendChild(btn);
      this.materialBtns.set(k, btn);
    }
    primaryBlock.appendChild(matSeg);

    const finGrid = this._el('div', 'sp-finish-grid');
    this.finishBtns = new Map();
    for (const [k, v] of Object.entries(FINISHES)) {
      const btn = this._el('button', 'sp-finish-card');
      btn.type = 'button';
      btn.appendChild(this._el('span', `swatch-dot ${FINISH_SWATCH_CLASS[k] || ''}`));
      btn.appendChild(this._el('span', '', v.label));
      btn.addEventListener('click', () => {
        this.selected.finishKey = k;
        this.onFinishChange(this.selected, k);
        this.syncFromSticker();
      });
      finGrid.appendChild(btn);
      this.finishBtns.set(k, btn);
    }
    primaryBlock.appendChild(finGrid);

    // Live Die-Cut Border Width Slider (`模切白边`, 0% to 12%)
    this._addInlineSlider(
      primaryBlock,
      'cut',
      '模切白边',
      0,
      0.12,
      0.004,
      (v) => (v <= 0.001 ? '无' : `${(v * 100).toFixed(1)}%`),
      (v) => {
        if (!this.selected.isTornPiece) {
          this.onCutChange(this.selected, v);
          this.rimRow?.classList.toggle('is-disabled', v <= 0.001);
        }
      }
    );

    // Die-Cut Border Substrate Color Switcher (`白边底色`: 经典白 / 炭黑边 / 透明边)
    const rimRow = this._el('div', 'sp-rim-row');
    rimRow.appendChild(this._el('span', 'sp-slider-name', '白边底色'));
    const rimSeg = this._el('div', 'sp-rim-seg');
    this.borderColorBtns = new Map();
    for (const [k, v] of Object.entries(BORDER_COLORS)) {
      const btn = this._el('button', 'sp-rim-btn');
      btn.type = 'button';
      btn.appendChild(this._el('span', `swatch-dot ${RIM_SWATCH_CLASS[k] || ''}`));
      btn.appendChild(this._el('span', '', v.label));
      btn.addEventListener('click', () => {
        if (this.selected.isTornPiece) return;
        this.selected.borderColor = k;
        this.onBorderColorChange(this.selected, k);
        this.syncFromSticker();
      });
      rimSeg.appendChild(btn);
      this.borderColorBtns.set(k, btn);
    }
    rimRow.appendChild(rimSeg);
    this.rimRow = rimRow;
    primaryBlock.appendChild(rimRow);

    body.appendChild(primaryBlock);
    body.appendChild(this._el('div', 'sp-divider'));

    // 3-Tab Fine-Tuning Deck (光学 / 物理 / 场景)
    const tabBar = this._el('div', 'sp-tabs');
    const tabDefs = [
      ['optics', '光学'],
      ['physics', '物理'],
      ['scene', '场景'],
    ];
    this.tabBtns = new Map();
    this.tabPanes = new Map();

    const setActiveTab = (key) => {
      this.activeTab = key;
      for (const [k, b] of this.tabBtns) b.classList.toggle('is-active', k === key);
      for (const [k, p] of this.tabPanes) p.classList.toggle('is-active', k === key);
    };

    for (const [key, label] of tabDefs) {
      const btn = this._el('button', 'sp-tab', label);
      btn.type = 'button';
      btn.addEventListener('click', () => setActiveTab(key));
      tabBar.appendChild(btn);
      this.tabBtns.set(key, btn);
    }
    body.appendChild(tabBar);

    // --- Tab 1: 光学 (Optics) ---
    const paneOptics = this._el('div', 'sp-tab-pane');
    const patSeg = this._el('div', 'sp-segmented');
    this.patternBtns = new Map();
    for (const [k, v] of Object.entries(HOLO_PATTERNS)) {
      const btn = this._el('button', 'sp-seg-btn', v.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.selected.holo.pattern = k;
        this.syncFromSticker();
      });
      patSeg.appendChild(btn);
      this.patternBtns.set(k, btn);
    }
    paneOptics.appendChild(patSeg);

    this._addInlineSlider(paneOptics, 'strength', '全息强度', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.holo.strength = v; });
    this._addInlineSlider(paneOptics, 'bands', '彩虹条纹', 0.2, 3.5, 0.05, (v) => v.toFixed(2), (v) => { this.selected.holo.bands = v; });
    this._addInlineSlider(paneOptics, 'dispersion', '色散鲜艳', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.holo.dispersion = v; });
    this._addInlineSlider(paneOptics, 'response', '指针响应', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.holo.response = v; });
    this._addInlineSlider(paneOptics, 'flake', '闪粉粒径', 0.8, 4, 0.05, (v) => v.toFixed(2), (v) => { this.selected.holo.flake = v; });
    this._addInlineSlider(paneOptics, 'ink', '油墨光泽', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.holo.ink = v; });

    const syncAllBtn = this._el('button', 'sp-btn sp-btn--subtle', '同步光学到全部贴纸');
    syncAllBtn.type = 'button';
    syncAllBtn.addEventListener('click', () => {
      for (const st of this.stickers) st.holo = { ...this.selected.holo };
    });
    paneOptics.appendChild(syncAllBtn);
    this.tabPanes.set('optics', paneOptics);
    body.appendChild(paneOptics);

    // --- Tab 2: 物理 (Physics) ---
    const panePhysics = this._el('div', 'sp-tab-pane');
    this._addInlineSlider(panePhysics, 'radius', '弯曲半径', 1.5, 45, 0.5, (v) => `${v.toFixed(1)}`, (v) => { this.selected.mat.radius = v; });
    this._addInlineSlider(panePhysics, 'angle', '撕起角度', 95, 178, 1, (v) => `${Math.round(v)}°`, (v) => { this.selected.mat.angle = v; });
    this._addInlineSlider(panePhysics, 'tack', '粘性阻力', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.mat.tack = v; });
    this._addInlineSlider(panePhysics, 'spring', '回弹力度', 0.05, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.mat.spring = v; });
    this._addInlineSlider(panePhysics, 'bounce', '弹跳幅度', 0, 0.85, 0.02, (v) => v.toFixed(2), (v) => { this.selected.mat.bounce = v; });
    this._addInlineSlider(panePhysics, 'memory', '卷曲记忆', 0, 42, 1, (v) => `${Math.round(v)}°`, (v) => { this.selected.mat.memory = v; });
    this._addInlineSlider(panePhysics, 'crease', '折痕强度', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.mat.crease = v; });
    this._addInlineSlider(panePhysics, 'tear', '撕裂易损', 0, 1, 0.05, (v) => v.toFixed(2), (v) => { this.selected.mat.tear = v; });
    this._addInlineSlider(panePhysics, 'thickness', '贴纸厚度', 0.3, 3, 0.1, (v) => v.toFixed(1), (v) => { this.selected.mat.thickness = v; });
    this._addInlineSlider(panePhysics, 'gloss', '表面光泽', 0, 1, 0.02, (v) => v.toFixed(2), (v) => { this.selected.mat.gloss = v; });
    this.tabPanes.set('physics', panePhysics);
    body.appendChild(panePhysics);

    // --- Tab 3: 场景 (Scene, Bubbles & Wear) ---
    const paneScene = this._el('div', 'sp-tab-pane');
    this._addInlineSlider(paneScene, 'size', '贴纸尺寸', 0.65, 1.8, 0.05, (v) => `${v.toFixed(2)}×`, (v) => {
      this.scene.size = v;
      this.onSizeChange(v);
    });
    this._addInlineSlider(paneScene, 'shadow', '阴影强度', 0, 1.5, 0.05, (v) => v.toFixed(2), (v) => { this.scene.shadow = v; });
    this._addInlineSlider(paneScene, 'fatigue', '粘性衰减', 0, 0.4, 0.02, (v) => v.toFixed(2), (v) => { this.scene.fatigue = v; });
    this._addInlineSlider(paneScene, 'volume', '音效音量', 0, 1, 0.05, (v) => v.toFixed(2), (v) => { this.audio.volume = v; });

    const swGrid = this._el('div', 'sp-switch-grid');
    this._addSwitchTile(swGrid, 'bubbles', '落贴气泡', (v) => { this.scene.bubbles = v; });
    this._addSwitchTile(swGrid, 'pinning', '叠压卡住', (v) => { this.scene.pinning = v; });
    this._addSwitchTile(swGrid, 'residue', '背胶残留', (v) => { this.scene.residue = v; });
    this._addSwitchTile(swGrid, 'dust', '吸附微尘', (v) => { this.scene.dust = v; });
    this._addSwitchTile(swGrid, 'pointerLight', '指针追光', (v) => { this.scene.pointerLight = v; });
    this._addSwitchTile(swGrid, 'showWear', '显示折痕', (v) => { this.scene.showWear = v; });
    this._addSwitchTile(swGrid, 'sound', '交互音效', (v) => {
      this.audio.enabled = v;
      if (v) {
        this.audio.unlock();
        this.audio.playTap(0.55, 0.8);
      } else {
        this.audio.stopPeel();
      }
    });

    const cleanBtn = this._el('button', 'sp-btn', '清理残胶');
    cleanBtn.type = 'button';
    cleanBtn.title = '清空背胶残留、微尘与气泡';
    cleanBtn.addEventListener('click', () => {
      this.residue.clear();
      for (const st of this.stickers) {
        st.dust = 0;
        st.bubbles = [];
      }
    });
    swGrid.appendChild(cleanBtn);

    paneScene.appendChild(swGrid);
    this.tabPanes.set('scene', paneScene);
    body.appendChild(paneScene);

    setActiveTab(this.activeTab);

    // 3. Pinned Quick-Action Footer
    const footer = this._el('div', 'sp-footer');
    const addBubbleBtn = this._el('button', 'sp-btn', '+ 生成气泡');
    addBubbleBtn.type = 'button';
    addBubbleBtn.title = '在当前选中贴纸内生成 2 个测试气泡';
    addBubbleBtn.addEventListener('click', () => {
      if (this.selected && this.selected.mode === 'stuck') {
        this.selected.spawnBubbles(2);
      }
    });

    const resetBtn = this._el('button', 'sp-btn sp-btn--primary', '重置全部');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      this.onReset();
      this.syncFromSticker();
    });

    footer.appendChild(addBubbleBtn);
    footer.appendChild(resetBtn);

    this.root.appendChild(header);
    this.root.appendChild(body);
    this.root.appendChild(footer);
  }

  _setSlider(key, value) {
    const c = this.controls[key];
    if (!c) return;
    c.inp.value = String(value);
    c.updateFill(value);
  }

  syncFromSticker() {
    const st = this.selected;
    if (!st) return;

    this.stickerBarWrap?.querySelectorAll('button').forEach((btn) => {
      const id = btn.dataset.id;
      const item = this.stickers.find((s) => s.id === id);
      btn.classList.toggle('is-active', id === st.id);
      if (item) {
        const dot = btn.querySelector('.swatch-dot');
        if (dot) dot.className = `swatch-dot ${FINISH_SWATCH_CLASS[item.finishKey] || ''}`;
      }
    });

    if (this.headerPillName) this.headerPillName.textContent = st.name;
    if (this.headerPillDot) {
      this.headerPillDot.className = `swatch-dot ${FINISH_SWATCH_CLASS[st.finishKey] || ''}`;
    }

    for (const [k, btn] of this.materialBtns) btn.classList.toggle('is-active', k === st.materialKey);
    for (const [k, btn] of this.finishBtns) btn.classList.toggle('is-active', k === st.finishKey);
    const pat = st.holo.pattern || 'classic';
    for (const [k, btn] of this.patternBtns) btn.classList.toggle('is-active', k === pat);

    this._setSlider('cut', st.cut ?? 0.05);
    this.controls.cut?.row?.classList.toggle('is-disabled', Boolean(st.isTornPiece));
    const bCol = st.borderColor || 'white';
    for (const [k, btn] of this.borderColorBtns) btn.classList.toggle('is-active', k === bCol);
    this.rimRow?.classList.toggle('is-disabled', Boolean(st.isTornPiece) || (st.cut ?? 0.05) <= 0.001);

    this._setSlider('radius', st.mat.radius);
    this._setSlider('angle', st.mat.angle);
    this._setSlider('tack', st.mat.tack);
    this._setSlider('spring', st.mat.spring);
    this._setSlider('bounce', st.mat.bounce);
    this._setSlider('memory', st.mat.memory);
    this._setSlider('crease', st.mat.crease);
    this._setSlider('tear', st.mat.tear ?? 0);
    this._setSlider('thickness', st.mat.thickness);
    this._setSlider('gloss', st.mat.gloss);

    this._setSlider('strength', st.holo.strength);
    this._setSlider('bands', st.holo.bands);
    this._setSlider('dispersion', st.holo.dispersion);
    this._setSlider('response', st.holo.response);
    this._setSlider('flake', st.holo.flake);
    this._setSlider('ink', st.holo.ink);

    this._setSlider('size', this.scene.size);
    this._setSlider('shadow', this.scene.shadow);
    this._setSlider('fatigue', this.scene.fatigue);
    this._setSlider('volume', this.audio.volume);

    this.controls.bubbles.checked = this.scene.bubbles;
    this.controls.pinning.checked = this.scene.pinning;
    this.controls.residue.checked = this.scene.residue;
    this.controls.dust.checked = this.scene.dust;
    this.controls.pointerLight.checked = this.scene.pointerLight;
    this.controls.showWear.checked = this.scene.showWear;
    this.controls.sound.checked = this.audio.enabled;
  }

  _bindDragging() {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let baseX = 0;
    let baseY = 0;
    let swipeStartY = 0;
    let isMobileSheet = false;

    this.titlebar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      isMobileSheet = window.innerWidth <= 640;
      startX = e.clientX;
      startY = e.clientY;
      swipeStartY = e.clientY;
      dragging = true;
      baseX = this.dragPos.x;
      baseY = this.dragPos.y;
      try { this.titlebar.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });

    this.titlebar.addEventListener('pointermove', (e) => {
      if (!dragging || isMobileSheet) return;
      this.dragPos.x = baseX + (e.clientX - startX);
      this.dragPos.y = baseY + (e.clientY - startY);
      this.root.style.transform = `translate3d(${this.dragPos.x}px, ${this.dragPos.y}px, 0)`;
    });

    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      try { this.titlebar.releasePointerCapture(e.pointerId); } catch { /* ignore */ }

      // On mobile bottom-sheet: tap header toggles open/close; swipe up opens, swipe down closes!
      if (isMobileSheet) {
        const dy = e.clientY - swipeStartY;
        if (Math.abs(dy) < 10) {
          this.root.classList.toggle('is-collapsed');
        } else if (dy < -24) {
          this.root.classList.remove('is-collapsed');
        } else if (dy > 24) {
          this.root.classList.add('is-collapsed');
        }
      }
    };
    this.titlebar.addEventListener('pointerup', end);
    this.titlebar.addEventListener('pointercancel', end);

    this.titlebar.addEventListener('dblclick', (e) => {
      if (e.target.closest('button') || window.innerWidth <= 640) return;
      this.dragPos.x = 0;
      this.dragPos.y = 0;
      this.root.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)';
      this.root.style.transform = 'translate3d(0px, 0px, 0)';
      setTimeout(() => { this.root.style.transition = ''; }, 320);
    });
  }
}
