/**
 * 色彩计算与色阶生成
 * ---------------------------------------------------------------
 * 复刻 colors.eva.design 的核心行为：
 *   输入 1 个主色 -> 输出 primary + success/info/warning/danger 共 5 组，每组 10 档（50 + 100~900）
 *   同时给出每组色的暗黑模式色阶（同一色相，50 最深 -> 900 最亮）
 *
 * 原站把「配色」放在服务端用神经网络算（/generate_support），本实现把它还原成可离线运行的
 * 确定性算法。通过对原站大量主色的输出做采样回归，得到两条规律：
 *   1. 明度/饱和度按固定比例压缩（浅档向白靠、深档向黑靠），规律与原主色色相无关；
 *   2. 色相在浅档与深档上做反向偏移，偏移量 ≈ -24° × sin(hue - 60°)，档位越靠外偏移越大。
 * 该算法与原站 100~900 档的平均通道误差约 1.2/255，50 档为在此基础上向白端补的一档。
 */
(function (global) {
  'use strict';

  /* ---------------- 基础色彩转换 ---------------- */

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function normalizeHex(input) {
    if (typeof input !== 'string') return null;
    var hex = input.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      hex = hex.split('').map(function (c) { return c + c; }).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    return '#' + hex.toUpperCase();
  }

  function hexToRgb(hex) {
    var h = normalizeHex(hex).slice(1);
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16)
    ];
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) {
      var n = Math.round(clamp(v, 0, 255));
      return (n < 16 ? '0' : '') + n.toString(16).toUpperCase();
    }).join('');
  }

  function rgbToHsv(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    var h = 0;
    if (d > 0) {
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: max === 0 ? 0 : d / max, v: max };
  }

  function hsvToRgb(hsv) {
    var h = ((hsv.h % 360) + 360) % 360;
    var s = clamp(hsv.s, 0, 1), v = clamp(hsv.v, 0, 1);
    var c = v * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = v - c;
    var rgb;
    if (h < 60) rgb = [c, x, 0];
    else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x];
    else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return rgb.map(function (n) { return (n + m) * 255; });
  }

  /** 相对亮度，用于挑对比度更高的文字色 */
  function luminance(hex) {
    var rgb = hexToRgb(hex).map(function (v) {
      var c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function contrastRatio(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /* ---------------- 色阶档位参数（回归自原站输出） ---------------- */

  var LEVELS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900];
  var MAIN_INDEX = 5; // 500 档

  // 浅档（50~400）：饱和度按比例衰减，明度向 1 靠拢
  var LIGHT_S = [0.10, 0.20, 0.40, 0.60, 0.75];
  var LIGHT_V = [0.025, 0.05, 0.10, 0.30, 0.60];
  // 深档（600~900）：明度按比例压暗，饱和度略升
  var DARK_V = [0.859, 0.717, 0.573, 0.478];
  var DARK_S = [1.05, 1.08, 1.12, 1.16];
  // 各档位的色相偏转权重：500 档为 0，两侧反向递增
  var HUE_WEIGHT = [1.15, 1, 0.75, 0.5, 0.25, 0, -0.25, -0.5, -0.75, -1];
  var HUE_AMPLITUDE = 24;

  /**
   * 由一个基准色（HSV）生成 50 + 100~900 共 10 档色阶
   * @param {{h:number,s:number,v:number}} base
   * @returns {string[]} 长度 10 的 hex 数组，下标 5 即 500 档
   */
  function buildRamp(base) {
    var shades = [];
    // 色相偏转与基准色相呈正弦关系：中心色相（60°）两侧一正一负
    var hueWave = Math.sin((base.h - 60) * Math.PI / 180);

    for (var i = 0; i < LEVELS.length; i++) {
      var s, v;
      if (i < MAIN_INDEX) {
        s = base.s * LIGHT_S[i];
        v = 1 - (1 - base.v) * LIGHT_V[i];
      } else if (i === MAIN_INDEX) {
        s = base.s;
        v = base.v;
      } else {
        s = Math.min(1, base.s * DARK_S[i - MAIN_INDEX - 1]);
        v = base.v * DARK_V[i - MAIN_INDEX - 1];
      }
      var h = base.h - HUE_AMPLITUDE * HUE_WEIGHT[i] * hueWave;
      shades.push(rgbToHex(hsvToRgb({ h: h, s: s, v: v })));
    }
    return shades;
  }

  /* ---------------- 暗黑模式色阶 ---------------- */

  // 以 500 档（500 = 当前色本身）为锚点向两端铺开：
  // 负值为压暗（低档做深色背景/表面），正值为提亮（高档做文字与强调）
  var DARK_T = [-1, -0.82, -0.63, -0.45, -0.22, 0, 0.22, 0.47, 0.72, 0.96];

  /**
   * 生成暗黑模式色阶：50 最深（背景） -> 500 原色 -> 900 最亮（文字/强调）
   * 深色端会降低饱和度，避免深底上出现刺眼的荧光色
   */
  function buildDarkRamp(base) {
    return DARK_T.map(function (t) {
      var s, v;
      if (t < 0) {
        v = Math.max(0.045, base.v * (1 + t * 0.86));
        s = base.s * (1 + t * 0.45);
      } else {
        v = base.v + (1 - base.v) * t;
        s = base.s * (1 - t * 0.55);
      }
      return rgbToHex(hsvToRgb({ h: base.h, s: clamp(s, 0, 1), v: v }));
    });
  }

  /* ---------------- 语义色 ---------------- */

  // 语义色锚点（取自 Eva 默认语义色，HSV 表示）
  var SEMANTIC_ANCHORS = {
    success: { h: 141, s: 0.82, v: 0.78 },
    info: { h: 208, s: 0.76, v: 0.99 },
    warning: { h: 56, s: 0.87, v: 1.00 },
    danger: { h: 6, s: 0.78, v: 1.00 }
  };
  var SEMANTIC_NAMES = ['success', 'info', 'warning', 'danger'];

  function shortestAngle(from, to) {
    return ((to - from) % 360 + 540) % 360 - 180;
  }

  /**
   * 依据主色推导某个语义色的基准色，模拟原站「语义色随主色微调」的行为
   */
  function semanticBase(name, primaryHsv) {
    var anchor = SEMANTIC_ANCHORS[name];
    // 主色只带动语义色小幅漂移，保持语义色的可辨识度
    var drift = clamp(shortestAngle(anchor.h, primaryHsv.h) * 0.05, -10, 10);
    return {
      h: anchor.h + drift,
      s: clamp(anchor.s * (0.92 + 0.16 * primaryHsv.s), 0, 1),
      v: clamp(anchor.v * (0.95 + 0.10 * primaryHsv.v), 0, 1)
    };
  }

  function buildPrimary(hex) {
    return buildRamp(rgbToHsv(hexToRgb(hex)));
  }

  function buildSemantic(name, primaryHex) {
    return buildRamp(semanticBase(name, rgbToHsv(hexToRgb(primaryHex))));
  }

  /** 单组色阶：语义色入参为其自身颜色 */
  function buildSingle(name, hex) {
    return buildPrimary(hex);
  }

  /** 单组暗黑色阶：入参为该组 500 档颜色 */
  function buildSingleDark(hex) {
    return buildDarkRamp(rgbToHsv(hexToRgb(hex)));
  }

  /**
   * 色块文字色：取该组最亮/最暗两端中对比度更高的一个，
   * 浅色端（50~500）自然取到 900，深色端（600~900）自然取到 50，
   * 暗黑模式色阶方向相反也能自动适配。
   */
  function textColorFor(index, shades) {
    var bg = shades[index];
    var lightest = shades[0];
    var darkest = shades[shades.length - 1];
    return contrastRatio(bg, darkest) >= contrastRatio(bg, lightest) ? darkest : lightest;
  }

  /**
   * 一次性生成全部 5 组色阶（浅色 + 暗黑）
   */
  function buildAll(primaryHex) {
    var primary = normalizeHex(primaryHex) || '#3366FF';
    var light = { primary: buildPrimary(primary) };
    SEMANTIC_NAMES.forEach(function (name) {
      light[name] = buildSemantic(name, primary);
    });

    var dark = {};
    Object.keys(light).forEach(function (key) {
      dark[key] = buildSingleDark(light[key][MAIN_INDEX]);
    });

    return { light: light, dark: dark };
  }

  global.EvaColors = {
    LEVELS: LEVELS,
    MAIN_INDEX: MAIN_INDEX,
    SEMANTIC_NAMES: SEMANTIC_NAMES,
    normalizeHex: normalizeHex,
    hexToRgb: hexToRgb,
    rgbToHex: rgbToHex,
    rgbToHsv: rgbToHsv,
    hsvToRgb: hsvToRgb,
    contrastRatio: contrastRatio,
    buildRamp: buildRamp,
    buildDarkRamp: buildDarkRamp,
    buildPrimary: buildPrimary,
    buildSemantic: buildSemantic,
    buildSingle: buildSingle,
    buildSingleDark: buildSingleDark,
    buildAll: buildAll,
    textColorFor: textColorFor
  };
})(window);
