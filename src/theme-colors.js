// Converts VS Code color themes (window.VSCODE_THEMES) to Monaco themes and
// to the CSS variables used by the app's own UI.

// Monaco's built-in tokenizers emit generic token names. Each one is colored
// with what the theme gives to a representative TextMate scope.
const TOKEN_SCOPES = {
  'comment': 'comment',
  'string': 'string',
  'string.escape': 'constant.character.escape',
  'string.key.json': 'support.type.property-name.json',
  'string.value.json': 'string.quoted.double.json',
  'keyword': 'keyword',
  'keyword.json': 'constant.language.json',
  'number': 'constant.numeric',
  'regexp': 'string.regexp',
  'type': 'entity.name.type',
  'type.identifier': 'entity.name.type',
  'tag': 'entity.name.tag',
  'metatag': 'entity.name.tag',
  'attribute.name': 'entity.other.attribute-name',
  'attribute.value': 'string',
  'constant': 'constant.language',
  'predefined': 'support.function',
  'variable': 'variable',
  'variable.predefined': 'variable.language',
  'annotation': 'meta.decorator',
  'emphasis': 'markup.italic',
  'strong': 'markup.bold',
  'keyword.md': 'markup.heading',
};

// Defaults VS Code uses when a theme does not set the editor colors.
const BASE_DEFAULTS = {
  'vs-dark': { bg: '#1e1e1e', fg: '#d4d4d4' },
  'vs': { bg: '#ffffff', fg: '#000000' },
  'hc-black': { bg: '#000000', fg: '#ffffff' },
  'hc-light': { bg: '#ffffff', fg: '#292929' },
};

function isDarkTheme(theme) {
  return theme.uiTheme === 'vs-dark' || theme.uiTheme === 'hc-black';
}

// TextMate rule selection: the longest matching selector wins, later rules win ties.
function resolveScope(tokenColors, scope) {
  let fg, fgLen = -1, fs, fsLen = -1;
  for (const rule of tokenColors) {
    const s = rule.settings || {};
    let selectors = rule.scope == null ? [''] : rule.scope;
    if (typeof selectors === 'string') selectors = selectors.split(',');
    for (let sel of selectors) {
      sel = sel.trim();
      if (sel.includes(' ')) continue; // descendant selectors don't apply to a single scope
      if (sel !== '' && scope !== sel && !scope.startsWith(sel + '.')) continue;
      if (s.foreground && sel.length >= fgLen) { fg = s.foreground; fgLen = sel.length; }
      if (s.fontStyle !== undefined && sel.length >= fsLen) { fs = s.fontStyle; fsLen = sel.length; }
    }
  }
  return { foreground: fg, fontStyle: fs };
}

function hex(c) {
  return typeof c === 'string' && /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c) ? c : undefined;
}

function toMonacoTheme(theme) {
  const def = BASE_DEFAULTS[theme.uiTheme];
  const colors = {};
  for (const [k, v] of Object.entries(theme.colors)) if (hex(v)) colors[k] = v;
  const bg = colors['editor.background'] || def.bg;
  const fg = colors['editor.foreground'] || colors['foreground'] || def.fg;
  colors['editor.background'] = bg;
  colors['editor.foreground'] = fg;
  const rules = [{ token: '', foreground: fg.slice(1), background: bg.slice(1) }];
  for (const [token, scope] of Object.entries(TOKEN_SCOPES)) {
    const r = resolveScope(theme.tokenColors, scope);
    const rule = { token };
    if (hex(r.foreground)) rule.foreground = r.foreground.slice(1);
    if (r.fontStyle !== undefined) rule.fontStyle = r.fontStyle;
    rules.push(rule);
  }
  return { base: theme.uiTheme, inherit: false, rules, colors };
}

// CSS variables for the app UI, with fallbacks for colors a theme leaves out.
function uiVariables(theme) {
  const c = theme.colors;
  const def = BASE_DEFAULTS[theme.uiTheme];
  const dark = isDarkTheme(theme);
  const hc = theme.uiTheme.startsWith('hc');
  const bg = c['editor.background'] || def.bg;
  const fg = c['foreground'] || c['editor.foreground'] || def.fg;
  const sideBg = c['sideBar.background'] || bg;
  const tabsBg = c['editorGroupHeader.tabsBackground'] || sideBg;
  const border = c['contrastBorder'] || 'transparent';
  const hover = c['list.hoverBackground'] || (dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)');
  const focus = c['focusBorder'] || (dark ? '#007fd4' : '#0090f1');
  return {
    '--bg': bg,
    '--fg': fg,
    '--side-bg': sideBg,
    '--side-fg': c['sideBar.foreground'] || fg,
    '--side-title-fg': c['sideBarTitle.foreground'] || c['sideBar.foreground'] || fg,
    '--side-border': c['sideBar.border'] || border,
    '--tabs-bg': tabsBg,
    '--tabs-border': c['editorGroupHeader.tabsBorder'] || border,
    '--tab-bg': c['tab.inactiveBackground'] || tabsBg,
    '--tab-fg': c['tab.inactiveForeground'] || (dark ? 'rgba(255,255,255,0.5)' : 'rgba(51,51,51,0.7)'),
    '--tab-active-bg': c['tab.activeBackground'] || bg,
    '--tab-active-fg': c['tab.activeForeground'] || (dark ? '#ffffff' : '#333333'),
    '--tab-border': c['tab.border'] || (hc ? border : 'transparent'),
    '--tab-active-top': c['tab.activeBorderTop'] || (hc ? focus : 'transparent'),
    '--tab-active-bottom': c['tab.activeBorder'] || 'transparent',
    '--title-bg': c['titleBar.activeBackground'] || tabsBg,
    '--title-fg': c['titleBar.activeForeground'] || fg,
    '--status-bg': c['statusBar.background'] || (hc ? bg : '#007acc'),
    '--status-fg': c['statusBar.foreground'] || (hc ? fg : '#ffffff'),
    '--status-border': c['statusBar.border'] || border,
    '--hover': hover,
    '--hover-fg': c['list.hoverForeground'] || 'inherit',
    '--select': c['list.activeSelectionBackground'] || (dark ? '#04395e' : '#0060c0'),
    '--select-fg': c['list.activeSelectionForeground'] || (dark ? '#ffffff' : '#ffffff'),
    '--select-inactive': c['list.inactiveSelectionBackground'] || hover,
    '--select-inactive-fg': c['list.inactiveSelectionForeground'] || 'inherit',
    '--focus': focus,
    '--button-bg': c['button.background'] || '#0e639c',
    '--button-fg': c['button.foreground'] || '#ffffff',
    '--button-hover': c['button.hoverBackground'] || c['button.background'] || '#1177bb',
    '--input-bg': c['input.background'] || c['dropdown.background'] || (dark ? '#3c3c3c' : '#ffffff'),
    '--input-fg': c['input.foreground'] || c['dropdown.foreground'] || fg,
    '--input-border': c['dropdown.border'] || c['input.border'] || border,
    '--desc-fg': c['descriptionForeground'] || (dark ? 'rgba(204,204,204,0.7)' : 'rgba(97,97,97,0.9)'),
    '--scheme': dark ? 'dark' : 'light',
  };
}
