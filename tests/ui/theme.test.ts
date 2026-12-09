import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampBackground, contrastRatio, createTheme, createDesktopStroke, createDesktopTranslation, DEFAULT_PALETTE, extractPalette, hexToRgb,
  MAX_BACKGROUND_LIGHTNESS, relativeLuminance, rgbToHex, rgbToHsl, createHostTheme, interpolateHostTheme, normalizeHostThemeColors, DEFAULT_HOST_THEME,
  ensureContrast, interpolateColor, createSpectrumPalette } from '../../web/src/ui/theme';

const rgba = (colors: string[]) => new Uint8ClampedArray(colors.flatMap(color => [...hexToRgb(color), 255]));

test('纯白、亮黄、浅粉和纯色封面全部在 HSL 深色上限内且保留色相', () => {
  for (const cover of ['#ffffff', '#ffff66', '#ffd2e1', '#ff0000', '#00ff00', '#0000ff', '#000000']) {
    const theme = createTheme(extractPalette(rgba(Array(64).fill(cover))));
    assert.equal(theme.backgroundColors.length, 4);
    for (const background of theme.backgroundColors) {
      assert.ok(rgbToHsl(hexToRgb(background))[2] <= MAX_BACKGROUND_LIGHTNESS, `${cover} → ${background}`);
      assert.ok(relativeLuminance(background) < .07, `${cover} produced a bright background`);
    }
    if (cover === '#ffff66' || cover === '#ffd2e1') {
      const h0 = rgbToHsl(hexToRgb(cover))[0], h1 = rgbToHsl(hexToRgb(theme.backgroundColors[0]))[0];
      assert.ok(Math.abs(h0 - h1) < 3, `hue drift ${h0} → ${h1}`);
    }
    assert.ok(theme.contrast >= 7, `${cover}: ${theme.contrast}`);
  }
});

test('对比度采用 WCAG sRGB 线性化，黑白为 21:1', () => {
  assert.equal(relativeLuminance('#000000'), 0);
  assert.equal(relativeLuminance('#ffffff'), 1);
  assert.equal(contrastRatio('#ffffff', '#000000'), 21);
  assert.ok(Math.abs(relativeLuminance('#808080') - .21586) < .00001);
  assert.equal(contrastRatio('#123456', '#123456'), 1);
});

test('多色流光按逐通道最坏峰值校验，每个采样混合与手动深色高亮均≥4.5:1', () => {
  const source = ['#ffff66', '#ff3366', '#66ffcc', '#4488ff'];
  for (const manual of [undefined, '#000000', '#334400', '#770033', '#ffffff', '#abcdef']) {
    const theme = createTheme(source, manual);
    assert.ok(theme.contrast >= 7);
    const backgrounds = theme.backgroundColors.map(hexToRgb);
    for (let step = 0; step <= 100; step++) {
      const mixed = backgrounds[0].map((n, i) => n * step / 100 + backgrounds[1][i] * (1 - step / 100)) as [number, number, number];
      assert.ok(contrastRatio(theme.accent, rgbToHex(mixed)) >= 4.5);
    }
    for (const color of theme.backgroundColors) assert.ok(contrastRatio(theme.accent, color) >= 4.5);
  }
  assert.equal(createTheme(source, '#ffffff').accent, '#ffffff');
});

test('确定性随机 RGB 封面与随机手动高亮在最坏背景上持续满足强制对比度', () => {
  let seed = 15731;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; };
  for (let sample = 0; sample < 500; sample++) {
    const palette = Array.from({ length: 4 }, () => rgbToHex([random(), random(), random()]));
    const theme = createTheme(palette, rgbToHex([random(), random(), random()]));
    assert.ok(theme.contrast >= 7, `sample ${sample}: ${theme.contrast}`);
    assert.ok(theme.backgroundColors.every(color => rgbToHsl(hexToRgb(color))[2] <= MAX_BACKGROUND_LIGHTNESS));
  }
});

test('相反专辑色过渡将新旧背景同时纳入峰值，整段 crossfade 保持 WCAG≥7:1', () => {
  const opposite = [['#ff0000', '#00ffff'], ['#0000ff', '#ffff66'], ['#ff00ff', '#00ff00'], ['#ffffff', '#000000']];
  for (const [oldColor, newColor] of opposite) {
    for (const manual of [undefined, '#000000', '#008833', '#334455']) {
      const old = createTheme([oldColor], manual);
      const next = createTheme([newColor], manual, old.backgroundColors);
      assert.ok(next.contrast >= 7);
      for (const from of old.backgroundColors.map(hexToRgb)) {
        for (const to of next.backgroundColors.map(hexToRgb)) {
          for (let step = 0; step <= 100; step++) {
            const rgb = from.map((n, channel) => n * (1 - step / 100) + to[channel] * step / 100) as [number, number, number];
            assert.ok(contrastRatio(next.accent, rgbToHex(rgb)) >= 7, `${oldColor} → ${newColor}, step ${step}`);
          }
        }
      }
    }
  }
});

test('手动色按旧背景峰值重新提亮，旧色不二次压暗，损坏旧色被忽略', () => {
  const previous = createTheme(['#ffff66']);
  const withoutPrevious = createTheme(['#000000'], '#666666');
  const next = createTheme(['#000000'], '#666666', previous.backgroundColors);
  assert.ok(relativeLuminance(next.accent) > relativeLuminance(withoutPrevious.accent));
  assert.equal(next.backgroundPeak, previous.backgroundColors[0]);
  assert.ok(contrastRatio(next.accent, previous.backgroundColors[0]) >= 7);
  assert.ok(contrastRatio(next.accent, next.backgroundColors[0]) >= 7);
  assert.deepEqual(createTheme(['#000000'], '#666666', ['url(example)']), withoutPrevious);
});

test('取色保留最大色块为主色并选出三种独立辅助色，透明像素不参与', () => {
  const data = rgba([...Array(20).fill('#ff0000'), ...Array(10).fill('#00ff00'), ...Array(8).fill('#0000ff'), ...Array(4).fill('#ffff00')]);
  const palette = extractPalette({ data });
  assert.equal(palette[0], '#ff0000');
  assert.equal(new Set(palette).size, 4);
  assert.deepEqual(new Set(palette), new Set(['#ff0000', '#00ff00', '#0000ff', '#ffff00']));
  assert.deepEqual(extractPalette(new Uint8ClampedArray([255, 255, 255, 0])), [...DEFAULT_PALETTE]);
});

test('无封面、损坏调色输入与无效手动色安全回落默认深色主题', () => {
  const theme = createTheme();
  assert.deepEqual(theme.palette, [...DEFAULT_PALETTE]);
  assert.deepEqual(createTheme(['not-a-color'], 'url(example)'), theme);
  assert.deepEqual(extractPalette(new Uint8ClampedArray()), [...DEFAULT_PALETTE]);
  assert.ok(theme.contrast >= 7);
  assert.equal(clampBackground('#ffffff'), '#282828');
  assert.notEqual(createTheme(['#ff3355']).accent, createTheme(['#3355ff']).accent);
  // 暗灰底色配鲜艳主视觉色的封面，自适应高亮优先吸取鲜艳代表色并保持 WCAG >= 7:1
  const grayAndWarm = createTheme(['#222428', '#e6b84c', '#303236', '#181a1d']);
  const [, sat] = rgbToHsl(hexToRgb(grayAndWarm.accent));
  assert.ok(sat >= 0.4, `expected chromatic highlight for warm cover accent, got ${grayAndWarm.accent}`);
  assert.ok(grayAndWarm.contrast >= 7);
  // 桌面描边吸取同色系深沉暗色，无封面时回落默认色
  const warmStroke = createDesktopStroke(['#222428', '#e6b84c', '#303236', '#181a1d']);
  const coolStroke = createDesktopStroke(['#18202c', '#3388ff', '#202630', '#11161e']);
  assert.notEqual(warmStroke, coolStroke);
  assert.ok(rgbToHsl(hexToRgb(warmStroke))[2] <= 0.3 && contrastRatio('#ffffff', warmStroke) >= 6);
  assert.equal(createDesktopStroke([], '#102033'), '#102033');
  const warmTranslation = createDesktopTranslation(['#222428', '#e6b84c', '#303236', '#181a1d']);
  const coolTranslation = createDesktopTranslation(['#18202c', '#3388ff', '#202630', '#11161e']);
  assert.notEqual(warmTranslation, coolTranslation);
  assert.equal(createDesktopTranslation([], '#f1f6fc'), '#f1f6fc');
});
test('Polish-2宿主浅色深色背景保持原色，弱高亮最小修正且满足WCAG≥4.5', () => {
  for (const background of ['#ffffff', '#f0f0f0', '#0d1117', '#202020', '#777777', '#000000']) {
    for (const highlight of ['#ffffff', '#000000', '#999999', '#ffff00', '#0078d4', '#25cf8a']) {
      const theme = createHostTheme({ background, text: background === '#ffffff' ? '#000000' : '#efefef', highlight });
      assert.equal(theme.background, background);
      assert.ok(contrastRatio(theme.accent, background) >= 4.5, `${background} ${highlight} → ${theme.accent}`);
      assert.equal(theme.contrast, contrastRatio(theme.accent, background));
      if (contrastRatio(highlight, background) >= 4.5) assert.equal(theme.accent, highlight);
    }
  }
  assert.deepEqual(normalizeHostThemeColors({ background: 'url(secret)', text: '#ABCDEF', highlight: 0 }), { ...DEFAULT_HOST_THEME, text: '#abcdef' });
});
test('宿主浅粉、灰阶与深色背景自动修正正文/高亮并给已唱行保持可读对比度', () => {
  for (const background of ['#ead8d5', '#fafafa', '#777777', '#252830', '#101722']) {
    for (const text of ['#ffffff', '#000000', '#777777', '#d9c7c4']) {
      const theme = createHostTheme({ background, text, highlight: '#d8d1d0' });
      assert.ok(contrastRatio(theme.text, background) >= 4.5, `${background}/${text}: ${theme.text}`);
      assert.ok(contrastRatio(theme.accent, background) >= 4.5, `${background}: ${theme.accent}`);
      assert.ok(contrastRatio(theme.played, background) >= 3, `${background}: ${theme.played}`);
      assert.ok(theme.textContrast >= 4.5);
    }
  }
});
test('Polish-2浅深宿主配色平滑插值每帧以实际背景校验，双向切换始终WCAG≥4.5', () => {
  const a = { background: '#ffffff', text: '#000000', highlight: '#ffff00' };
  const b = { background: '#101722', text: '#efefef', highlight: '#112233' };
  for (const [from, to] of [[a, b], [b, a]]) {
    for (let step = 0; step <= 240; step++) {
      const theme = interpolateHostTheme(from, to, step / 240);
      assert.ok(contrastRatio(theme.accent, theme.background) >= 4.5, `step ${step}: ${JSON.stringify(theme)}`);
    }
    assert.equal(interpolateHostTheme(from, to, 0).background, from.background);
    assert.equal(interpolateHostTheme(from, to, 1).background, to.background);
  }
});

test('Polish-3B1面板专辑主色和手动高亮在浅粉、浅白、深色宿主背景上均满足WCAG≥4.5', () => {
  const backgrounds = ['#ead8d5', '#fafafa', '#101722'];
  const albums = ['#b17a70', '#3478bf', '#d52c75'];
  for (const background of backgrounds) {
    for (const album of albums) {
      const adaptive = ensureContrast(album, background);
      assert.ok(contrastRatio(adaptive, background) >= 4.5, `${album}/${background} → ${adaptive}`);
    }
    for (const manual of ['#c6f4e6', '#0078d4', '#772244']) {
      const selected = ensureContrast(manual, background);
      assert.ok(contrastRatio(selected, background) >= 4.5, `${manual}/${background} → ${selected}`);
      if (contrastRatio(manual, background) >= 4.5) assert.equal(selected, manual);
    }
  }
});

test('Polish-3B1频谱双色渐变保留配色方向，在浅粉/浅白/深色背景维持至少3:1且辉光克制', () => {
  for (const background of ['#ead8d5', '#fafafa', '#101722']) {
    const pink = createSpectrumPalette('#b74478', background);
    const blue = createSpectrumPalette('#3478bf', background);
    assert.ok(pink.startContrast >= 3 && pink.endContrast >= 3, `${background}: ${JSON.stringify(pink)}`);
    assert.ok(blue.startContrast >= 3 && blue.endContrast >= 3, `${background}: ${JSON.stringify(blue)}`);
    assert.notEqual(pink.end, blue.end, `${background}: album hue should affect the spectrum`);
    assert.match(pink.glow, /^rgba\(\d+, \d+, \d+, 0\.\d+\)$/);
    assert.ok(pink.glowAlpha >= .1 && pink.glowAlpha <= .16);
    assert.ok(pink.glowBlur >= 5 && pink.glowBlur <= 8);
    assert.ok(pink.barAlpha >= .84 && pink.barAlpha <= .9);
    assert.ok(pink.startContrast < 21 && pink.endContrast < 21);
  }
});

test('Polish-3B1平滑切歌的每个中间高亮色仍按当前宿主背景保持WCAG≥4.5', () => {
  assert.equal(interpolateColor('#d85080', '#1c65ba', 0), '#d85080');
  assert.equal(interpolateColor('#d85080', '#1c65ba', 1), '#1c65ba');
  for (const background of ['#ead8d5', '#fafafa', '#101722']) {
    for (let step = 0; step <= 260; step++) {
      const source = interpolateColor('#d85080', '#1c65ba', step / 260);
      const accent = ensureContrast(source, background, 4.5);
      assert.ok(contrastRatio(accent, background) >= 4.5, `${background} frame ${step}: ${source} → ${accent}`);
    }
  }
});
