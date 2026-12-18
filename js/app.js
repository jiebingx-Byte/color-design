/**
 * 页面交互：色阶渲染、浅色/暗黑切换、复制、锁定、重算、导出
 */
(function () {
  'use strict';

  var C = window.EvaColors;

  var COLUMN_DEFS = [
    { name: 'primary', title: 'Primary', brand: true },
    { name: 'success', title: 'Success' },
    { name: 'info', title: 'Info' },
    { name: 'warning', title: 'Warning' },
    { name: 'danger', title: 'Danger' }
  ];

  var MODE_NOTE = {
    light: '浅色模式 · 50 最浅 → 900 最深，500 即主色',
    dark: '暗黑模式 · 50 最深（背景 / 表面）→ 900 最亮（文字 / 强调），500 即原色'
  };

  var ICON_UNLOCKED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>';
  var ICON_LOCKED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

  var state = {
    primary: '#3366FF',
    theme: 'light',
    columns: COLUMN_DEFS.map(function (def) {
      return {
        name: def.name,
        title: def.title,
        brand: !!def.brand,
        color: null,
        locked: false,
        shades: [],
        darkShades: []
      };
    })
  };

  var boardEl = document.getElementById('boardGrid');
  var statusEl = document.getElementById('status');
  var modeNoteEl = document.getElementById('modeNote');
  var primaryPicker = document.getElementById('primaryPicker');
  var primaryHex = document.getElementById('primaryHex');

  function shadesOf(col, theme) {
    return theme === 'dark' ? col.darkShades : col.shades;
  }

  function primaryColumn() {
    return state.columns[0];
  }

  /* ---------------- 构建 DOM ---------------- */

  function buildColumn(col) {
    var el = document.createElement('section');
    el.className = 'column' + (col.brand ? ' is-brand' : '');

    var head = document.createElement('div');
    head.className = 'col-head';

    var titleRow = document.createElement('div');
    titleRow.className = 'col-title';
    titleRow.innerHTML = '<h2>' + col.title + '</h2>';

    if (!col.brand) {
      var lock = document.createElement('button');
      lock.type = 'button';
      lock.className = 'lock';
      lock.innerHTML = ICON_UNLOCKED;
      lock.addEventListener('click', function () { toggleLock(col); });
      titleRow.appendChild(lock);
      col.lockEl = lock;
    }

    var field = document.createElement('div');
    field.className = 'color-field';

    var colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.setAttribute('aria-label', col.title + ' 颜色选择器');

    var hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'hex-input';
    hexInput.spellcheck = false;
    hexInput.maxLength = 7;
    hexInput.setAttribute('aria-label', col.title + ' 十六进制色值');

    colorInput.addEventListener('input', function () {
      setColumnColor(col, colorInput.value);
    });

    hexInput.addEventListener('change', function () {
      var hex = C.normalizeHex(hexInput.value);
      if (!hex) { renderColumn(col); return; }
      setColumnColor(col, hex);
    });
    hexInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') hexInput.blur();
    });

    field.appendChild(colorInput);
    field.appendChild(hexInput);

    head.appendChild(titleRow);
    head.appendChild(field);

    var list = document.createElement('ul');
    list.className = 'shades';
    var shadeItems = [];

    C.LEVELS.forEach(function (level, index) {
      var li = document.createElement('li');
      li.className = 'shade' + (index === C.MAIN_INDEX ? ' is-main' : '');

      var num = document.createElement('span');
      num.className = 'num';
      num.textContent = level;

      var swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'swatch';

      var val = document.createElement('span');
      val.className = 'val';
      swatch.appendChild(val);

      swatch.addEventListener('click', function () { copyShade(col, index, swatch); });

      li.appendChild(num);
      li.appendChild(swatch);
      list.appendChild(li);
      shadeItems.push({ swatch: swatch, val: val, shownBg: null, shownFg: null, raf: 0 });
    });

    el.appendChild(head);
    el.appendChild(list);

    col.rootEl = el;
    col.colorInput = colorInput;
    col.hexInput = hexInput;
    col.shadeItems = shadeItems;
    return el;
  }

  function buildBoard() {
    var frag = document.createDocumentFragment();
    state.columns.forEach(function (col) {
      frag.appendChild(buildColumn(col));
    });
    boardEl.appendChild(frag);
  }

  /* ---------------- 渲染 ---------------- */

  // 颜色切换动效：逐帧插值 RGB，并按列 / 档位错开起跑，避免整屏色块生硬跳变
  var ANIM_DURATION = 440;
  var ANIM_COL_STAGGER = 26;
  var ANIM_ROW_STAGGER = 16;

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function rgbString(rgb) {
    return 'rgb(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ')';
  }

  function mixRgb(from, to, t) {
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t
    ];
  }

  function sameRgb(a, b) {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }

  /**
   * 给单个色块上色：首次直接落色，之后从当前颜色平滑过渡到目标颜色
   */
  function paintSwatch(item, hex, fgHex, delay, animate) {
    var targetBg = C.hexToRgb(hex);
    var targetFg = C.hexToRgb(fgHex);

    if (item.raf) {
      cancelAnimationFrame(item.raf);
      item.raf = 0;
    }

    if (!animate || !item.shownBg) {
      item.shownBg = targetBg;
      item.shownFg = targetFg;
      item.swatch.style.backgroundColor = hex;
      item.swatch.style.color = fgHex;
      return;
    }

    if (sameRgb(item.shownBg, targetBg) && sameRgb(item.shownFg, targetFg)) {
      return;
    }

    var fromBg = item.shownBg;
    var fromFg = item.shownFg;
    var start = performance.now() + delay;

    function frame(now) {
      var t = (now - start) / ANIM_DURATION;
      if (t < 0) t = 0;
      if (t > 1) t = 1;

      var k = easeOutCubic(t);
      item.shownBg = mixRgb(fromBg, targetBg, k);
      item.shownFg = mixRgb(fromFg, targetFg, k);
      item.swatch.style.backgroundColor = rgbString(item.shownBg);
      item.swatch.style.color = rgbString(item.shownFg);

      if (t < 1) {
        item.raf = requestAnimationFrame(frame);
      } else {
        item.raf = 0;
        item.shownBg = targetBg;
        item.shownFg = targetFg;
        item.swatch.style.backgroundColor = hex;
        item.swatch.style.color = fgHex;
      }
    }

    item.raf = requestAnimationFrame(frame);
  }

  function renderColumn(col) {
    if (!col.color) return;
    var shades = shadesOf(col, state.theme);
    var animate = col.hasRendered === true;
    var colIndex = state.columns.indexOf(col);

    col.colorInput.value = col.color.toLowerCase();
    col.hexInput.value = col.color;

    if (col.lockEl) {
      col.lockEl.innerHTML = col.locked ? ICON_LOCKED : ICON_UNLOCKED;
      col.lockEl.classList.toggle('is-locked', col.locked);
      col.lockEl.title = col.locked ? '已锁定：主色变化时不会重算' : '锁定该列，主色变化时保持不变';
      col.lockEl.setAttribute('aria-pressed', String(col.locked));
    }

    shades.forEach(function (hex, index) {
      var item = col.shadeItems[index];
      var fg = C.textColorFor(index, shades);
      var delay = colIndex * ANIM_COL_STAGGER + index * ANIM_ROW_STAGGER;
      paintSwatch(item, hex, fg, delay, animate);
      item.val.textContent = hex;
      item.swatch.title = '点击复制 ' + hex;
    });

    col.hasRendered = true;
  }

  function renderAll() {
    state.columns.forEach(renderColumn);
    primaryPicker.value = state.primary.toLowerCase();
    primaryHex.value = state.primary;
  }

  function setTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    modeNoteEl.textContent = MODE_NOTE[theme];

    Array.prototype.forEach.call(document.querySelectorAll('.seg'), function (btn) {
      var active = btn.getAttribute('data-theme') === theme;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    renderAll();
  }

  /* ---------------- 计算 ---------------- */

  function applyPrimary(hex) {
    state.primary = hex;
    document.documentElement.style.setProperty('--brand', hex.toLowerCase());
    state.columns.forEach(function (col) {
      if (col.brand) {
        col.color = hex;
        col.shades = C.buildPrimary(hex);
        col.darkShades = C.buildSingleDark(col.shades[C.MAIN_INDEX]);
      } else if (!col.locked) {
        col.shades = C.buildSemantic(col.name, hex);
        col.color = col.shades[C.MAIN_INDEX];
        col.darkShades = C.buildSingleDark(col.color);
      }
    });
    renderAll();
    setStatus('主色 ' + hex);
  }

  function rebuildColumn(col) {
    col.shades = C.buildSingle(col.name, col.color);
    col.color = col.shades[C.MAIN_INDEX];
    col.darkShades = C.buildSingleDark(col.color);
    renderColumn(col);
    primaryPicker.value = state.primary.toLowerCase();
    primaryHex.value = state.primary;
  }

  /**
   * 手动改某一列的颜色：主色列会带动其它未锁定列，语义列只影响自己
   */
  function setColumnColor(col, hex) {
    col.color = hex;
    if (col.brand) {
      applyPrimary(hex);
    } else {
      rebuildColumn(col);
      setStatus(col.title + ' ' + col.color);
    }
  }

  function toggleLock(col) {
    col.locked = !col.locked;
    renderColumn(col);
    setStatus(col.locked ? col.title + ' 已锁定' : col.title + ' 已解锁');
  }

  /* ---------------- 复制 ---------------- */

  function copyShade(col, index, swatch) {
    var hex = shadesOf(col, state.theme)[index];
    copyText(hex);
    swatch.classList.remove('is-copied');
    void swatch.offsetWidth;
    swatch.classList.add('is-copied');
    setTimeout(function () { swatch.classList.remove('is-copied'); }, 900);
    setStatus('已复制 ' + hex);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) { /* 忽略 */ }
    document.body.removeChild(area);
  }

  /* ---------------- 状态栏 ---------------- */

  var statusTimer = null;
  function setStatus(text) {
    statusEl.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { statusEl.textContent = ''; }, 2400);
  }

  /* ---------------- 导出 PNG ---------------- */

  var FONT_SANS = '"SF Pro Display", system-ui, -apple-system, "PingFang SC", sans-serif';
  var FONT_TEXT = '"SF Pro Text", system-ui, -apple-system, "PingFang SC", sans-serif';

  var EXPORT_PALETTE = {
    light: { page: '#f5f5f7', card: '#ffffff', border: '#e0e0e0', text: '#1d1d1f', muted: '#7a7a7a' },
    dark: { page: '#272729', card: '#2a2a2c', border: '#3a3a3c', text: '#ffffff', muted: '#cccccc' }
  };

  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function exportPng() {
    var scale = 2;
    var pad = 40;
    var colW = 176;
    var gap = 20;
    var cardPad = 18;
    var headH = 74;
    var rowH = 36;

    var cols = state.columns;
    var cardH = headH + rowH * C.LEVELS.length + cardPad;
    var boardW = colW * cols.length + gap * (cols.length - 1);
    var width = boardW + pad * 2;
    var height = pad * 2 + 74 + cardH + 32;

    var canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    var ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.textBaseline = 'middle';

    var pal = EXPORT_PALETTE[state.theme];

    ctx.fillStyle = pal.page;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = pal.text;
    ctx.font = '600 24px ' + FONT_SANS;
    ctx.fillText('Color Design', pad, pad + 14);

    ctx.fillStyle = pal.muted;
    ctx.font = '13px ' + FONT_TEXT;
    ctx.fillText((state.theme === 'dark' ? '暗黑模式 · ' : '浅色模式 · ') + '主色 ' + state.primary, pad + 176, pad + 15);

    var y0 = pad + 74;

    cols.forEach(function (col, ci) {
      var x = pad + ci * (colW + gap);
      var shades = shadesOf(col, state.theme);

      ctx.fillStyle = pal.card;
      roundedRect(ctx, x, y0, colW, cardH, 18);
      ctx.fill();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.font = '600 15px ' + FONT_TEXT;
      ctx.fillText(col.title, x + cardPad, y0 + 24);

      ctx.fillStyle = pal.muted;
      ctx.font = '13px ' + FONT_TEXT;
      ctx.fillText(col.color, x + cardPad, y0 + 44);

      shades.forEach(function (hex, index) {
        var sy = y0 + headH + index * rowH;
        var sw = colW - cardPad * 2;
        var sh = index === C.MAIN_INDEX ? 40 : 32;
        var sy2 = sy + (rowH - sh) / 2 - 4;

        ctx.fillStyle = hex;
        roundedRect(ctx, x + cardPad, sy2, sw, sh, 8);
        ctx.fill();

        ctx.fillStyle = C.textColorFor(index, shades);
        ctx.font = '11px ' + FONT_TEXT;
        ctx.textAlign = 'center';
        ctx.fillText(hex, x + cardPad + sw / 2, sy2 + sh / 2);
        ctx.textAlign = 'left';
      });
    });

    ctx.fillStyle = pal.muted;
    ctx.font = '12px ' + FONT_TEXT;
    ctx.fillText(MODE_NOTE[state.theme], pad, height - pad - 4);

    canvas.toBlob(function (blob) {
      if (!blob) return;
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'color-design-' + state.theme + '-' + state.primary.slice(1) + '.png';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      setStatus('已导出 ' + a.download);
    }, 'image/png');
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('theme') === 'dark') state.theme = 'dark';
    buildBoard();
    applyPrimary(state.primary);
    setTheme(state.theme);

    Array.prototype.forEach.call(document.querySelectorAll('.seg'), function (btn) {
      btn.addEventListener('click', function () { setTheme(btn.getAttribute('data-theme')); });
    });

    primaryPicker.addEventListener('input', function () {
      setColumnColor(primaryColumn(), primaryPicker.value);
    });

    primaryHex.addEventListener('change', function () {
      var hex = C.normalizeHex(primaryHex.value);
      if (!hex) { renderAll(); return; }
      setColumnColor(primaryColumn(), hex);
    });
    primaryHex.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') primaryHex.blur();
    });

    document.getElementById('refreshBtn').addEventListener('click', function () {
      applyPrimary(state.primary);
      setStatus('已按主色 ' + state.primary + ' 重新生成');
    });

    document.getElementById('exportBtn').addEventListener('click', exportPng);
  }

  init();
})();
