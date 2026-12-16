const { contextBridge, ipcRenderer } = require('electron');

// Configuração visual (paleta, estilos padrão, CSS do tema) vem do processo principal
const setup = ipcRenderer.sendSync('pm:drawio-setup');

// "Salvar" disparado dentro do draw.io é tratado pelo app (menu Arquivo), assim como
// o salvamento automático de quem já tem arquivo em disco
contextBridge.exposeInMainWorld('pmHost', {
  save: (saveAs) => ipcRenderer.sendToHost('pm:save', !!saveAs),
  changed: () => ipcRenderer.sendToHost('pm:changed'),
  // Botões da pré-visualização de uma versão do histórico: 'restore' ou 'close'
  preview: (action) => ipcRenderer.sendToHost('pm:preview', String(action)),
});

// Roda no mundo principal da página do draw.io, antes dos scripts dela.
// App.main() é chamado sem callback pelo bootstrap do draw.io, então a instância
// do EditorUi nunca fica acessível. Envolvemos App.main assim que ele é definido
// para capturar a instância e expor uma API estável em window.__pm.
contextBridge.executeInMainWorld({
  args: [setup],
  func: (setup) => {
    let uiReady;
    const uiPromise = new Promise((resolve) => { uiReady = resolve; });
    // Ligado enquanto o diagrama tem arquivo em disco (o app salva a cada alteração)
    let autosave = false;

    function wrapMain() {
      const App = window.App;
      if (typeof App !== 'function' || typeof App.main !== 'function' || App.main.__pmWrapped) return;
      const orig = App.main;

      App.main = function (callback, createUi) {
        // PreConfig.js zera DRAWIO_CONFIG; App.main é o último ponto antes de ela ser lida
        window.DRAWIO_CONFIG = setup.config;
        return orig.call(this, (ui) => {
          onUiReady(ui);
          uiReady(ui);
          if (callback) callback(ui);
        }, createUi);
      };
      App.main.__pmWrapped = true;
    }

    // Captura o load de cada <script>, antes do onload do próprio elemento
    document.addEventListener('load', wrapMain, true);

    // Fonte e ajustes de tema entram depois do CSS do draw.io para ter precedência
    document.addEventListener('DOMContentLoaded', () => {
      for (const href of setup.cssUrls) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
      }
    });

    function onUiReady(ui) {
      const graph = ui.editor.graph;
      // Editor.configure() redefine a cor de fundo padrão, então ela só pode ser trocada aqui
      Graph.prototype.defaultPageBackgroundColor = setup.canvasColor;
      graph.view.defaultGridColor = setup.gridColor.light;
      graph.view.defaultDarkGridColor = setup.gridColor.dark;
      graph.view.gridColor = `light-dark(${setup.gridColor.light}, ${setup.gridColor.dark})`;
      graph.view.validateBackground();

      // Roda do mouse aproxima/afasta no ponto do cursor, como no Miro; Shift + roda rola na
      // horizontal. Ctrl + roda (o que a pinça do touchpad envia) continua dando zoom.
      const isZoomWheelEvent = graph.isZoomWheelEvent;
      graph.isZoomWheelEvent = function (evt) {
        return !mxEvent.isShiftDown(evt) || isZoomWheelEvent.apply(this, arguments);
      };

      addPanelToggles(ui);

      // "Ajustar à janela" enquadra o diagrama na área que as barras e janelas deixam livre
      const fitDiagramToWindow = ui.fitDiagramToWindow;
      ui.fitDiagramToWindow = function (maxScale, borders, zoomOutOnly) {
        return fitDiagramToWindow.call(this, maxScale, borders ?? freeAreaBorders(ui, maxScale), zoomOutOnly);
      };

      for (const name of ['save', 'saveAs']) {
        const action = ui.actions.get(name);
        if (action) action.funct = () => window.pmHost.save(name === 'saveAs');
      }

      // Cada alteração avisa o app, que registra o histórico de versões. Com arquivo em
      // disco o app também grava o arquivo, e o aviso "Mudanças não salvas" não aparece;
      // ele fica só para diagramas ainda sem arquivo
      const addUnsavedStatus = DrawioFile.prototype.addUnsavedStatus;
      DrawioFile.prototype.addUnsavedStatus = function (err) {
        if (err == null && this === ui.getCurrentFile()) {
          window.pmHost.changed();
          if (autosave) return;
        }
        return addUnsavedStatus.apply(this, arguments);
      };
    }

    // ── janelas Formas e Formatar ──────────────────────────────────
    // As duas flutuam sobre o quadro, então começam fechadas e abrem pelos botões de
    // liga/desliga da barra superior esquerda, que mostram o estado (aberta/fechada).
    function addPanelToggles(ui) {
      const bar = ui.sketchMainMenuElt;
      if (!bar) return;

      const toggles = [
        { name: 'shapes', icon: Editor.shapesImage, title: 'Formas: biblioteca completa (Ctrl+Shift+K)',
          action: 'toggleShapes', wnd: () => ui.sidebarWindow },
        { name: 'format', icon: Editor.formatImage, title: 'Formatar: estilo, texto e organização',
          action: 'format', wnd: () => ui.formatWindow },
      ];

      // O draw.io fecha todas as janelas ao iniciar (e sempre que o editor fica sem diagrama) e
      // grava isso como o estado delas; quem lembra o que o usuário deixou aberto é o app.
      const WINDOWS_KEY = 'pm.windows';
      let wanted = {};
      try { wanted = JSON.parse(localStorage.getItem(WINDOWS_KEY)) || {}; } catch { /* começa fechado */ }
      let recording = false;   // só o que o usuário abre ou fecha entra em "wanted"

      const applyWanted = () => {
        const before = recording;
        recording = false;
        for (const toggle of toggles) {
          const wnd = toggle.wnd()?.window;
          if (!wnd) continue;
          wnd.setVisible(!!wanted[toggle.name]);
          if (wnd.isVisible()) slideClearOf(ui, wnd);
        }
        recording = before;
      };

      const remember = (wnd) => {
        if (!recording) return;
        const toggle = toggles.find((item) => item.wnd()?.window === wnd);
        if (!toggle) return;
        wanted[toggle.name] = wnd.isVisible();
        try { localStorage.setItem(WINDOWS_KEY, JSON.stringify(wanted)); } catch { /* vale só nesta sessão */ }
      };

      const separator = document.createElement('div');
      separator.className = 'pmSeparator';
      bar.appendChild(separator);

      for (const toggle of toggles) {
        const btn = ui.createToolbarButton(toggle.icon, toggle.title, () => ui.actions.get(toggle.action)?.funct());
        btn.classList.add('pmToggle');
        btn.setAttribute('role', 'button');
        btn.setAttribute('tabindex', '0');
        btn.setAttribute('aria-label', toggle.title);
        btn.addEventListener('keydown', (evt) => {
          if (evt.key === 'Enter' || evt.key === ' ') { evt.preventDefault(); btn.click(); }
        });
        toggle.btn = btn;
        bar.appendChild(btn);
      }

      const sync = () => {
        for (const toggle of toggles) {
          toggle.btn.setAttribute('aria-pressed', String(!!toggle.wnd()?.window.isVisible()));
        }
      };

      // As janelas também fecham pelo X e por atalho: o estado do botão acompanha qualquer caminho
      for (const method of ['show', 'hide']) {
        const original = mxWindow.prototype[method];
        mxWindow.prototype[method] = function () {
          const result = original.apply(this, arguments);
          remember(this);
          sync();
          if (method === 'show' && recording && toggles.some((item) => item.wnd()?.window === this)) slideClearOf(ui, this);
          return result;
        };
      }

      // Quando o draw.io esconde as janelas por conta própria, isso não é escolha do usuário;
      // ao reativar o editor, elas voltam como estavam
      const setGraphEnabled = ui.setGraphEnabled;
      ui.setGraphEnabled = function (enabled) {
        const before = recording;
        recording = false;
        try { setGraphEnabled.apply(this, arguments); } finally { recording = before; }
        if (enabled && before) applyWanted();
      };

      // Depois dos temporizadores de inicialização do draw.io (um deles abre a janela Formatar)
      setTimeout(() => {
        applyWanted();
        recording = true;
        sync();
      }, 0);
      sync();
    }

    // ── área livre do quadro ───────────────────────────────────────
    // Espaço (em pixels) ocupado nas bordas do quadro pelas barras e janelas flutuantes
    const FREE_GAP = 16;

    function coveredInsets(ui) {
      const box = ui.editor.graph.container.getBoundingClientRect();
      const bars = { left: 0, top: 0, right: 0, bottom: 0 };
      const windows = { left: 0, top: 0, right: 0, bottom: 0 };
      const visible = (el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetWidth > 0;
      };
      const reserve = (target, side, size) => { target[side] = Math.max(target[side], size + FREE_GAP); };

      for (const el of ui.container.querySelectorAll(':scope > .geToolbarContainer')) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        const centerX = (r.left + r.right) / 2, centerY = (r.top + r.bottom) / 2;
        if (r.height > r.width) {
          if (centerX < box.left + box.width / 2) reserve(bars, 'left', r.right - box.left);
          else reserve(bars, 'right', box.right - r.left);
        } else if (centerY < box.top + box.height / 2) reserve(bars, 'top', r.bottom - box.top);
        else reserve(bars, 'bottom', box.bottom - r.top);
      }

      // Janelas contam só quando estão encostadas numa borda; soltas no meio, não há o que reservar
      const NEAR = 90;
      for (const el of document.querySelectorAll('div.mxWindow')) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.height >= box.height * 0.4) {
          if (r.left - box.left <= NEAR) reserve(windows, 'left', r.right - box.left);
          else if (box.right - r.right <= NEAR) reserve(windows, 'right', box.right - r.left);
        } else if (r.width >= box.width * 0.4) {
          if (r.top - box.top <= NEAR) reserve(windows, 'top', r.bottom - box.top);
          else if (box.bottom - r.bottom <= NEAR) reserve(windows, 'bottom', box.bottom - r.top);
        }
      }

      // Se as janelas deixarem menos de 40% do quadro livre num eixo, valem só as barras
      const inset = {};
      const pick = (a, b, size) => {
        const withWindows = Math.max(bars[a], windows[a]) + Math.max(bars[b], windows[b]);
        const use = (size - withWindows >= size * 0.4) ? (side) => Math.max(bars[side], windows[side]) : (side) => bars[side];
        inset[a] = use(a);
        inset[b] = use(b);
      };
      pick('left', 'right', box.width);
      pick('top', 'bottom', box.height);
      return inset;
    }

    // Janela aberta em cima do desenho: o quadro desliza para o lado até o desenho sair de baixo
    // dela. O zoom não muda; se o desenho não couber no espaço que sobra, fica como está
    // ("Ajustar à janela" resolve reduzindo o zoom).
    function slideClearOf(ui, wnd, retry = true) {
      const graph = ui.editor.graph;
      // Zoom por botão é aplicado com atraso; até lá as medidas ainda são as do zoom antigo
      if (graph.cumulativeZoomFactor !== 1) {
        if (retry) setTimeout(() => { if (wnd.isVisible()) slideClearOf(ui, wnd, false); }, ui.buttonZoomDelay + 150);
        return;
      }
      const bounds = graph.getGraphBounds();
      if (!wnd.div || !bounds || !bounds.width || !bounds.height) return;
      const box = graph.container.getBoundingClientRect();
      const win = wnd.div.getBoundingClientRect();
      const left = box.left + bounds.x - graph.container.scrollLeft;
      const top = box.top + bounds.y - graph.container.scrollTop;
      const right = left + bounds.width, bottom = top + bounds.height;
      if (right <= win.left || left >= win.right || bottom <= win.top || top >= win.bottom) return;

      const inset = coveredInsets(ui);
      const freeLeft = box.left + inset.left, freeRight = box.right - inset.right;
      if (bounds.width > freeRight - freeLeft) return;
      const dx = left < freeLeft ? freeLeft - left : Math.min(0, freeRight - right);
      if (!dx) return;
      if (mxUtils.hasScrollbars(graph.container)) graph.container.scrollLeft -= dx;
      else graph.view.setTranslate(graph.view.translate.x + dx / graph.view.scale, graph.view.translate.y);
    }

    // Margens para EditorUi.fitDiagramToWindow, em unidades do diagrama (dependem do zoom final,
    // calculado aqui do mesmo jeito que em Graph.fitWindow). null: usa as margens do draw.io
    function freeAreaBorders(ui, maxScale) {
      const graph = ui.editor.graph;
      const bounds = graph.isSelectionEmpty() ? graph.getGraphBounds() : graph.getBoundingBox(graph.getSelectionCells());
      if (!bounds || !bounds.width || !bounds.height) return null;
      const width = bounds.width / graph.view.scale, height = bounds.height / graph.view.scale;
      const inset = coveredInsets(ui);
      const cw = graph.container.clientWidth - 10, ch = graph.container.clientHeight - 10;
      let scale = Math.floor(20 * Math.min((cw - inset.left - inset.right) / width, (ch - inset.top - inset.bottom) / height)) / 20;
      if (maxScale != null) scale = Math.min(scale, maxScale);
      if (!(scale > 0)) return null;
      // Folga mínima para o arredondamento do fitWindow não cair um degrau de zoom abaixo
      const unit = (1 - 1e-6) / scale;
      return new mxRectangle(inset.left * unit, inset.top * unit, inset.right * unit, inset.bottom * unit);
    }

    const LAYOUTS = {
      hierarchical: (g) => {
        const l = new mxHierarchicalLayout(g, mxConstants.DIRECTION_NORTH);
        l.interRankCellSpacing = 50;
        l.intraCellSpacing = 40;
        return l;
      },
      tree:         (g) => new mxCompactTreeLayout(g, false),
      organic:      (g) => new mxFastOrganicLayout(g),
      circle:       (g) => new mxCircleLayout(g),
    };

    // Centraliza o diagrama na janela sem passar de 100% de zoom
    function fit(ui) {
      ui.editor.graph.clearSelection();
      ui.fitDiagramToWindow(1);
    }

    // ── aplicar estilo padrão ──────────────────────────────────────
    const { palette, font, textColor, edgeColor } = setup;
    const DEFAULT_ENTRY = palette[0];
    const GRAY_ENTRY = palette[palette.length - 1];

    // Aceita #rgb, #rrggbb e light-dark(a, b) (usa a cor clara); devolve HSL ou null
    function toHsl(color) {
      if (!color) return null;
      const ld = /^light-dark\(\s*([^,]+),/.exec(color);
      if (ld) color = ld[1].trim();
      let hex = color.replace('#', '');
      if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
      if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const l = (max + min) / 2;
      const d = max - min;
      if (d === 0) return { h: 0, s: 0, l };
      const s = d / (1 - Math.abs(2 * l - 1));
      let h;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      return { h: (h * 60 + 360) % 360, s, l };
    }

    const chromatic = palette
      .filter((e) => e !== GRAY_ENTRY)
      .map((e) => ({ entry: e, hue: toHsl(e.stroke).h }));

    // Cor da paleta mais próxima pelo matiz; branco vira a cor padrão de tarefa
    function nearestEntry(fill) {
      if (fill == null || fill === 'default') fill = '#FFFFFF';
      const hsl = toHsl(fill);
      if (!hsl || hsl.l < 0.35) return null;        // cor escura ou não reconhecida: mantém
      if (hsl.s < 0.15) return hsl.l >= 0.99 ? DEFAULT_ENTRY : GRAY_ENTRY;
      let best = null, bestDist = Infinity;
      for (const c of chromatic) {
        const diff = Math.abs(c.hue - hsl.h);
        const dist = Math.min(diff, 360 - diff);
        if (dist < bestDist) { best = c.entry; bestDist = dist; }
      }
      return best;
    }

    function hasToken(style, token) {
      return (style || '').split(';').includes(token);
    }

    // Formas de biblioteca (ícones, nuvem etc.) mantêm as cores originais
    function isBasicShape(style, cellStyle) {
      const shape = cellStyle[mxConstants.STYLE_SHAPE] || '';
      if (shape === 'image' || hasToken(style, 'image')) return false;
      if (shape.startsWith('mxgraph.')) return shape.startsWith('mxgraph.flowchart.');
      return true;
    }

    function restylePage(ui) {
      const graph = ui.editor.graph;
      const model = graph.model;
      let count = 0;

      model.beginUpdate();
      try {
        for (const cell of Object.values(model.cells)) {
          const isEdge = model.isEdge(cell);
          if (!isEdge && !model.isVertex(cell)) continue;

          const style = model.getStyle(cell) || '';
          const cellStyle = graph.getCellStyle(cell);
          let next = style;

          if (isEdge) {
            const stroke = toHsl(cellStyle[mxConstants.STYLE_STROKECOLOR]);
            // Conectores coloridos (ex.: caminho de erro em vermelho) mantêm a cor
            if (!stroke || stroke.s < 0.15) next = mxUtils.setStyle(next, 'strokeColor', edgeColor);
            next = mxUtils.setStyle(next, 'fontFamily', font);
            next = mxUtils.setStyle(next, 'fontColor', textColor);
          } else {
            if (!isBasicShape(style, cellStyle)) continue;
            next = mxUtils.setStyle(next, 'fontFamily', font);

            // Rótulos de conector, textos soltos e grupos recebem só a fonte
            const isLabel = model.isEdge(model.getParent(cell));
            const isText = hasToken(style, 'text') || hasToken(style, 'group');
            if (!isLabel && !isText) {
              const fill = cellStyle[mxConstants.STYLE_FILLCOLOR];
              const isLane = hasToken(style, 'swimlane') || cellStyle[mxConstants.STYLE_SHAPE] === 'swimlane';
              // Raias neutras (ou sem preenchimento) ficam cinza; as coloridas seguem o matiz
              const entry = (fill === 'none')
                ? (isLane ? GRAY_ENTRY : null)
                : (isLane && (toHsl(fill)?.s ?? 0) < 0.15 ? GRAY_ENTRY : nearestEntry(fill));

              if (entry) {
                next = mxUtils.setStyle(next, 'fillColor', entry.fill);
                if (cellStyle[mxConstants.STYLE_GRADIENTCOLOR]) next = mxUtils.setStyle(next, 'gradientColor', 'none');
                if (cellStyle[mxConstants.STYLE_STROKECOLOR] !== 'none') next = mxUtils.setStyle(next, 'strokeColor', entry.stroke);
                next = mxUtils.setStyle(next, 'fontColor', textColor);
              }
            }
          }

          if (next !== style) {
            model.setStyle(cell, next);
            count++;
          }
        }
      } finally {
        model.endUpdate();
      }
      return count;
    }

    // ── histórico de versões ───────────────────────────────────────
    // FNV-1a de 32 bits: basta para notar que um elemento mudou
    function digest(text) {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return (h >>> 0).toString(36);
    }

    // Rótulo do elemento sem HTML, para o resumo das alterações e o resumo do diagrama
    function plainLabel(el, max = 40) {
      const raw = el.getAttribute('label') ?? el.getAttribute('value') ?? '';
      // Quebras de linha viram espaço: "«abstract»<br>Usuario" → "«abstract» Usuario"
      const text = /[<&]/.test(raw)
        ? (new DOMParser().parseFromString(raw.replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, ' '), 'text/html').body.textContent || '')
        : raw;
      const flat = text.replace(/\s+/g, ' ').trim();
      return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
    }

    const modelOf = (diagram) => diagram.getElementsByTagName('mxGraphModel')[0] || Editor.parseDiagramNode(diagram);

    // Atributos da página que fazem parte do diagrama (dx/dy e afins são só a posição da tela)
    const PAGE_ATTRS = ['background', 'pageWidth', 'pageHeight', 'pageScale', 'math', 'shadow'];

    // Uma página de uma versão guardada, desenhada fora do editor
    function renderPage(ui, diagram) {
      const model = modelOf(diagram);
      if (!model) return null;
      const graph = ui.createTemporaryGraph(ui.editor.graph.getStylesheet());
      const container = graph.container;   // destroy() apaga a referência
      document.body.appendChild(container);
      try {
        new mxCodec(model.ownerDocument).decode(model, graph.getModel());
        const bounds = graph.getGraphBounds();
        if (!bounds.width || !bounds.height) return null;
        const svg = document.importNode(graph.getSvg(null, 1, 24), true);
        // Ocupa o palco inteiro sem passar do tamanho real (não amplia diagramas pequenos)
        svg.style.maxWidth = svg.getAttribute('width');
        svg.style.maxHeight = svg.getAttribute('height');
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', '100%');
        return svg;
      } finally {
        graph.destroy();
        container.remove();
      }
    }

    let preview = null;
    const onPreviewKey = (evt) => {
      if (evt.key !== 'Escape') return;
      evt.stopPropagation();
      window.pmHost.preview('close');
    };

    function closePreview() {
      if (!preview) return;
      preview.remove();
      preview = null;
      document.removeEventListener('keydown', onPreviewKey, true);
    }

    // ── leitura resumida e edição pontual (get_diagram / edit_diagram) ──
    // Página pedida por nome, número (1 = primeira) ou id; sem nada, a página atual
    function findPage(ui, page) {
      const pages = ui.pages || [];
      if (page == null || page === '') return ui.currentPage || pages[0] || null;
      const wanted = String(page).trim().toLowerCase();
      const found = pages.find((p) => (p.getName() || '').toLowerCase() === wanted)
        || pages.find((p) => p.getId() === String(page))
        || (/^\d+$/.test(wanted) ? pages[Number(wanted) - 1] : null);
      if (!found) throw new Error(`Página "${page}" não existe. Páginas: ${pages.map((p) => `"${p.getName()}"`).join(', ')}.`);
      return found;
    }

    // Todas as páginas do arquivo, com o <mxGraphModel> de cada uma
    function pageModels(ui) {
      const file = ui.getXmlFileData(true, false, true);
      return Array.from(file.getElementsByTagName('diagram')).map((diagram, i) => ({
        id: diagram.getAttribute('id'),
        name: diagram.getAttribute('name') || `Página ${i + 1}`,
        model: modelOf(diagram),
      }));
    }

    // Estilo draw.io ("ellipse;html=1;fillColor=#fff;") separado em nomes soltos e pares chave=valor
    function parseStyle(style) {
      const tokens = [], pairs = new Map();
      for (const part of (style || '').split(';')) {
        const item = part.trim();
        if (!item) continue;
        const eq = item.indexOf('=');
        if (eq < 0) tokens.push(item);
        else pairs.set(item.slice(0, eq), item.slice(eq + 1));
      }
      return { tokens, pairs };
    }

    // extra por cima de base: pares substituem (valor vazio remove a chave) e nomes soltos
    // ("rhombus", "ellipse"…) trocam os que havia
    function mergeStyle(base, extra) {
      const merged = parseStyle(base);
      const changes = parseStyle(extra);
      if (changes.tokens.length) merged.tokens = changes.tokens;
      for (const [key, value] of changes.pairs) {
        if (value === '') merged.pairs.delete(key);
        else merged.pairs.set(key, value);
      }
      const parts = [...merged.tokens, ...Array.from(merged.pairs, ([key, value]) => `${key}=${value}`)];
      return parts.length ? `${parts.join(';')};` : '';
    }

    // Tipo do elemento no resumo: a forma, mais o que distingue as formas BPMN entre si
    const KIND_DETAILS = ['taskMarker', 'gwType', 'symbol', 'outline'];
    function kindOf(style) {
      const { tokens, pairs } = parseStyle(style);
      const shape = (pairs.get('shape') || '').replace(/^mxgraph\./, '');
      const kind = shape || tokens[0] || (pairs.get('rounded') === '1' ? 'rounded' : 'rect');
      const details = KIND_DETAILS.filter((key) => pairs.has(key) && pairs.get(key) !== 'none').map((key) => `${key}=${pairs.get(key)}`);
      return details.length ? `${kind}[${details.join(',')}]` : kind;
    }

    // O que muda a leitura de uma conexão: tracejado e pontas diferentes da seta comum
    function edgeLook(style) {
      const { pairs } = parseStyle(style);
      const look = [];
      if (pairs.get('dashed') === '1') look.push('dashed');
      for (const side of ['start', 'end']) {
        const arrow = pairs.get(`${side}Arrow`);
        if (!arrow || (side === 'start' ? arrow === 'none' : arrow === 'classic')) continue;
        look.push(`${side}Arrow=${arrow}${arrow !== 'none' && pairs.get(`${side}Fill`) === '0' ? ' (vazada)' : ''}`);
      }
      return look.join(', ');
    }

    // Resumo de uma página: uma linha por elemento e por conexão, sem o XML
    function outlinePage(model) {
      const quote = (text) => `"${text}"`;
      const round = (value) => Math.round(Number(value) || 0);
      const cells = [];
      const root = model?.getElementsByTagName('root')[0];
      for (const el of Array.from(root?.children || [])) {
        const cell = el.nodeName === 'mxCell' ? el : el.getElementsByTagName('mxCell')[0];
        if (!cell) continue;
        cells.push({
          id: el.getAttribute('id'), el,
          parent: cell.getAttribute('parent'),
          vertex: cell.getAttribute('vertex') === '1',
          edge: cell.getAttribute('edge') === '1',
          style: cell.getAttribute('style') || '',
          source: cell.getAttribute('source'), target: cell.getAttribute('target'),
          geo: cell.getElementsByTagName('mxGeometry')[0],
        });
      }

      const byId = new Map(cells.map((cell) => [cell.id, cell]));
      // Camadas: filhas diretas da raiz. Só aparecem no resumo quando há mais de uma
      const layers = cells.filter((cell) => !cell.vertex && !cell.edge && cell.parent != null);
      const isLayer = (id) => { const cell = byId.get(id); return !cell || (!cell.vertex && !cell.edge); };
      const where = (cell) => (isLayer(cell.parent) ? (layers.length > 1 ? ` | camada ${cell.parent}` : '') : ` | em ${cell.parent}`);

      // Rótulos presos a uma conexão (multiplicidades, papéis) entram na linha dela
      const edgeLabels = new Map();
      const elements = [], edges = [];
      for (const cell of cells) {
        if (cell.edge) { edges.push(cell); continue; }
        if (!cell.vertex) continue;
        if (byId.get(cell.parent)?.edge) {
          const at = Number(cell.geo?.getAttribute('x')) || 0;
          const side = at < -0.3 ? 'na origem' : at > 0.3 ? 'no destino' : 'no meio';
          if (!edgeLabels.has(cell.parent)) edgeLabels.set(cell.parent, []);
          edgeLabels.get(cell.parent).push(`${cell.id} ${side} ${quote(plainLabel(cell.el, 60))}`);
        } else {
          elements.push(cell);
        }
      }

      const lines = [];
      if (layers.length > 1) lines.push(`Camadas: ${layers.map((layer) => `${layer.id}${plainLabel(layer.el, 40) ? ` ${quote(plainLabel(layer.el, 40))}` : ''}`).join(', ')}`);
      if (elements.length) {
        lines.push('Elementos — id | tipo | rótulo | x,y largura x altura (relativos ao pai) | pai');
        for (const cell of elements) {
          const g = (name) => round(cell.geo?.getAttribute(name));
          lines.push(`${cell.id} | ${kindOf(cell.style)} | ${quote(plainLabel(cell.el, 120))} | ${g('x')},${g('y')} ${g('width')}x${g('height')}${where(cell)}`);
        }
      }
      if (edges.length) {
        // A aparência que mais se repete vai uma vez só, no cabeçalho; nas linhas, só o que foge dela
        const looks = edges.map((cell) => edgeLook(cell.style) || 'seta simples');
        const tally = new Map();
        for (const look of looks) tally.set(look, (tally.get(look) || 0) + 1);
        const common = Array.from(tally).sort((a, b) => b[1] - a[1])[0][0];
        lines.push(`Conexões — id | origem -> destino | rótulo | aparência (omitida quando é ${common}) | rótulos extras`);
        edges.forEach((cell, i) => {
          const parts = [cell.id, `${cell.source || '?'} -> ${cell.target || '?'}`];
          const label = plainLabel(cell.el, 120);
          const look = looks[i] === common ? '' : looks[i];
          const extra = (edgeLabels.get(cell.id) || []).join('; ');
          // Colunas vazias no fim da linha são omitidas; no meio, o rótulo vazio aparece como ""
          const tail = [label, look, extra];
          while (tail.length && !tail[tail.length - 1]) tail.pop();
          if (tail.length) tail[0] = quote(label);
          lines.push([...parts, ...tail].join(' | '));
        });
      }
      return { elements: elements.length, edges: edges.length, lines };
    }

    // Estilo das formas e conectores criados por edit_diagram, na paleta do app
    const EDIT_TEXT_STYLE = `whiteSpace=wrap;html=1;fontFamily=${font};fontSize=14;fontColor=${textColor};`;
    const EDIT_VERTEX_STYLE = `rounded=1;${EDIT_TEXT_STYLE}fillColor=${DEFAULT_ENTRY.fill};strokeColor=${DEFAULT_ENTRY.stroke};`;
    const EDIT_EDGE_STYLE = `edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=${edgeColor};strokeWidth=1.5;endArrow=classic;endFill=1;`
      + `labelBackgroundColor=${setup.canvasColor};fontFamily=${font};fontSize=12;fontColor=${textColor};`;
    const EDGE_PORT_KEYS = ['exit', 'entry'].flatMap((side) => ['X', 'Y', 'Dx', 'Dy', 'Perimeter'].map((suffix) => side + suffix));
    const EDGE_PORTS_OFF = EDGE_PORT_KEYS.map((key) => `${key}=`).join(';');
    const EDIT_SIZE = { width: 160, height: 60 };
    const EDIT_GAP = 40;
    const EDIT_OPS = ['add', 'connect', 'update', 'remove'];
    const GEOMETRY_KEYS = ['x', 'y', 'width', 'height'];

    // Texto simples vira rótulo: em estilo html=1 os sinais são escapados e \n vira <br>
    function encodeLabel(text, style) {
      const value = String(text);
      if (parseStyle(style).pairs.get('html') !== '1') return value;
      return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
    }

    // Lugar para um elemento novo sem posição: abaixo do que já existe no mesmo pai
    function freeSpot(graph, parent) {
      const model = graph.model;
      let left = Infinity, bottom = -Infinity;
      for (const child of model.getChildVertices(parent)) {
        const geo = model.getGeometry(child);
        if (!geo || geo.relative) continue;
        left = Math.min(left, geo.x);
        bottom = Math.max(bottom, geo.y + geo.height);
      }
      if (Number.isFinite(left)) return { x: left, y: bottom + EDIT_GAP };
      // Pai vazio: logo depois do título, se for uma raia
      const header = model.isVertex(parent) ? graph.getStartSize(parent) : { width: 0, height: 0 };
      return { x: header.width + EDIT_GAP, y: header.height + EDIT_GAP };
    }

    // Elemento que encostou ou passou da borda direita ou de baixo do contêiner em que está
    // (raia, sistema): o contêiner cresce para sobrar margem. tight: a posição foi escolhida
    // aqui, então a margem vale mesmo sem encostar. cellsResized leva junto os contêineres de
    // fora; onde há layout próprio (compartimentos de classe), quem arruma é o layout
    function fitParent(graph, cell, tight) {
      const model = graph.model;
      const parent = model.getParent(cell);
      if (!model.isVertex(parent) || !graph.isExtendParent(cell)) return;
      if (parseStyle(model.getStyle(parent) || '').pairs.has('childLayout')) return;
      const inner = model.getGeometry(cell), outer = model.getGeometry(parent);
      if (!inner || inner.relative || !outer) return;
      const right = inner.x + inner.width, bottom = inner.y + inner.height;
      const over = (edge, size) => (tight ? edge + EDIT_GAP > size : edge >= size);
      if (!over(right, outer.width) && !over(bottom, outer.height)) return;

      // Piscinas empilhadas com a mesma largura continuam alinhadas quando uma delas cresce
      let top = parent;
      while (model.isVertex(model.getParent(top))) top = model.getParent(top);
      const before = model.getGeometry(top);
      const peers = model.getChildVertices(model.getParent(top)).filter((peer) => {
        const geo = model.getGeometry(peer);
        return peer !== top && graph.isSwimlane(peer) && graph.isSwimlane(top)
          && geo && geo.x === before.x && geo.width === before.width;
      });

      const grown = outer.clone();
      if (over(right, outer.width)) grown.width = right + EDIT_GAP;
      if (over(bottom, outer.height)) grown.height = bottom + EDIT_GAP;
      graph.cellsResized([parent], [grown], false);

      const width = model.getGeometry(top).width;
      if (width <= before.width) return;
      for (const peer of peers) {
        const geo = model.getGeometry(peer).clone();
        geo.width = width;
        graph.cellsResized([peer], [geo], false);
      }
    }

    // Em contêiner empilhado (compartimentos de classe, raias de uma piscina) quem manda é a
    // ordem dos filhos: a posição pedida vira o lugar do elemento na pilha
    function stackOrder(graph, cell, op) {
      const model = graph.model;
      const parent = model.getParent(cell);
      const style = parseStyle(model.getStyle(parent) || '').pairs;
      if (style.get('childLayout') !== 'stackLayout') return;
      const axis = style.get('horizontalStack') === '0' ? 'y' : 'x';
      if (op[axis] == null) return;
      const others = [];
      for (let i = 0; i < model.getChildCount(parent); i++) {
        if (model.getChildAt(parent, i) !== cell) others.push(model.getChildAt(parent, i));
      }
      let index = others.findIndex((other) => {
        const geo = model.getGeometry(other);
        return model.isVertex(other) && geo && !geo.relative && geo[axis] >= op[axis];
      });
      if (index < 0) index = others.length;
      if (parent.getIndex(cell) !== index) model.add(parent, cell, index);
    }

    // Canto do elemento na página, somando os contêineres em que ele está
    function originOf(model, cell) {
      let x = 0, y = 0;
      for (let item = cell; item && model.isVertex(item); item = model.getParent(item)) {
        const geo = model.getGeometry(item);
        if (!geo || geo.relative) return null;
        x += geo.x;
        y += geo.y;
      }
      return { x, y };
    }

    // Conexões com traçado fixo (pontos de passagem) e onde estavam as pontas delas
    function routesOf(model) {
      const routes = [];
      for (const cell of Object.values(model.cells || {})) {
        if (!model.isEdge(cell) || !model.getGeometry(cell)?.points?.length) continue;
        const source = model.getTerminal(cell, true), target = model.getTerminal(cell, false);
        if (!source || !target) continue;
        routes.push({
          cell, source, target,
          from: originOf(model, source), to: originOf(model, target), base: originOf(model, model.getParent(cell)),
        });
      }
      return routes;
    }

    // Depois da edição (e dos layouts de raias que ela dispara): o traçado acompanha as pontas
    // quando as duas andaram juntas; se só uma andou, ele deixa de valer e a conexão é retraçada
    function followRoutes(model, routes) {
      const shift = (before, after) => (before && after ? { x: after.x - before.x, y: after.y - before.y } : null);
      for (const route of routes) {
        const { cell } = route;
        if (!model.contains(cell)) continue;
        if (model.getTerminal(cell, true) !== route.source || model.getTerminal(cell, false) !== route.target) continue;
        const geo = model.getGeometry(cell);
        const base = shift(route.base, originOf(model, model.getParent(cell)));
        const a = shift(route.from, originOf(model, route.source)), b = shift(route.to, originOf(model, route.target));
        if (!geo?.points?.length || !base || !a || !b) continue;
        for (const delta of [a, b]) {
          delta.x -= base.x;
          delta.y -= base.y;
        }
        if (!a.x && !a.y && !b.x && !b.y) continue;
        const moved = geo.clone();
        moved.points = (a.x === b.x && a.y === b.y) ? geo.points.map((point) => new mxPoint(point.x + a.x, point.y + a.y)) : null;
        model.setGeometry(cell, moved);
      }
    }

    // O elemento está inteiro na parte do quadro que as barras e janelas deixam livre?
    function inFreeArea(ui, cell) {
      const graph = ui.editor.graph;
      const state = graph.view.getState(cell);
      if (!state) return true;
      const box = graph.container.getBoundingClientRect();
      const inset = coveredInsets(ui);
      const left = box.left + state.x - graph.container.scrollLeft;
      const top = box.top + state.y - graph.container.scrollTop;
      return left >= box.left + inset.left && left + state.width <= box.right - inset.right
        && top >= box.top + inset.top && top + state.height <= box.bottom - inset.bottom;
    }

    // Confere a lista inteira antes de mexer no diagrama: ou todas as operações valem, ou
    // nenhuma é aplicada. Segue a ordem, então uma operação pode usar um id criado antes dela
    function checkOperations(graph, operations) {
      const model = graph.model;
      const planned = new Map();   // id → 'vertex' | 'edge' | null (removido) depois das operações anteriores
      const kindNow = (cell) => (model.isVertex(cell) ? 'vertex' : model.isEdge(cell) ? 'edge' : 'layer');
      const kind = (id) => {
        if (planned.has(id)) return planned.get(id);
        const cell = model.getCell(id);
        return cell ? kindNow(cell) : null;
      };
      const given = (value) => value != null && value !== '';

      operations.forEach((op, index) => {
        const fail = (message) => { throw new Error(`Operação ${index + 1}${op?.op ? ` (${op.op})` : ''}: ${message} Nada foi alterado.`); };
        if (!op || typeof op !== 'object') fail('formato inválido.');
        if (!EDIT_OPS.includes(op.op)) fail(`"op" deve ser ${EDIT_OPS.join(', ')}.`);
        const element = (id, role) => {
          const found = kind(String(id));
          if (!found) fail(`${role} "${id}" não existe.`);
          return found;
        };
        for (const key of GEOMETRY_KEYS) {
          if (op[key] == null) continue;
          if (typeof op[key] !== 'number' || !Number.isFinite(op[key])) fail(`"${key}" deve ser um número.`);
          if ((key === 'width' || key === 'height') && op[key] <= 0) fail(`"${key}" deve ser maior que zero.`);
        }

        if (op.op === 'add' || op.op === 'connect') {
          if (given(op.id) && kind(String(op.id))) fail(`já existe um elemento com o id "${op.id}".`);
          const wanted = op.op === 'add' ? 'vertex' : 'edge';
          if (given(op.like) && element(op.like, 'o elemento de "like"') !== wanted) {
            fail(`"like" deve apontar para ${wanted === 'vertex' ? 'um elemento, não uma conexão' : 'uma conexão'}.`);
          }
          if (op.op === 'add') {
            if (given(op.parent) && (element(op.parent, 'o pai') === 'edge' || String(op.parent) === model.root.id)) fail(`"${op.parent}" não pode conter elementos.`);
          } else {
            for (const key of ['from', 'to']) {
              if (!given(op[key])) fail(`informe "${key}".`);
              if (element(op[key], `o elemento de "${key}"`) !== 'vertex') fail(`"${key}" deve ser um elemento, não uma conexão ou camada.`);
            }
          }
          if (given(op.id)) planned.set(String(op.id), wanted);
          return;
        }

        if (!given(op.id)) fail('informe "id".');
        const id = String(op.id);
        const target = element(id, 'o elemento');
        if (target === 'layer') fail(`"${id}" é uma camada, não um elemento.`);

        if (op.op === 'remove') {
          // Os filhos e as conexões saem junto: operações seguintes não podem mais usá-los
          planned.set(id, null);
          const cell = model.getCell(id);
          for (const inner of cell ? model.getDescendants(cell) : []) {
            planned.set(inner.id, null);
            for (const edge of model.getEdges(inner)) planned.set(edge.id, null);
          }
          return;
        }

        const fields = ['label', 'style', 'parent', 'from', 'to', ...GEOMETRY_KEYS].filter((key) => op[key] != null);
        if (!fields.length) fail('informe o que mudar (label, style, x, y, width, height, parent, from ou to).');
        if (target === 'edge') {
          const wrong = fields.find((key) => key === 'parent' || GEOMETRY_KEYS.includes(key));
          if (wrong) fail(`"${wrong}" não se aplica a uma conexão.`);
          for (const key of ['from', 'to']) {
            if (given(op[key]) && element(op[key], `o elemento de "${key}"`) !== 'vertex') fail(`"${key}" deve ser um elemento, não uma conexão ou camada.`);
          }
        } else {
          if (op.from != null || op.to != null) fail('"from" e "to" só se aplicam a conexões.');
          if (given(op.parent)) {
            if (element(op.parent, 'o pai') === 'edge' || String(op.parent) === model.root.id) fail(`"${op.parent}" não pode conter elementos.`);
            const cell = model.getCell(id), parent = model.getCell(String(op.parent));
            if (cell && parent && model.isAncestor(cell, parent)) fail('um elemento não pode ficar dentro dele mesmo.');
          }
        }
      });
    }

    // Id para um elemento criado sem id: o próximo número livre, curto como os das ferramentas
    // create_* (os ids que o próprio draw.io gera têm mais de vinte caracteres)
    function nextId(model, reserved) {
      let next = 2;
      for (const id of Object.keys(model.cells || {})) {
        if (/^\d+$/.test(id)) next = Math.max(next, Number(id) + 1);
      }
      // reserved: ids que outras operações da mesma lista pediram
      while (model.getCell(String(next)) || reserved.has(String(next))) next++;
      return String(next);
    }

    // Aplica uma operação já conferida; devolve a frase dela no resultado
    function applyOperation(graph, op, placed, reserved) {
      const model = graph.model;
      const cellOf = (id) => model.getCell(String(id));
      const given = (value) => value != null && value !== '';
      const newId = () => (given(op.id) ? String(op.id) : nextId(model, reserved));

      if (op.op === 'add') {
        const like = given(op.like) ? cellOf(op.like) : null;
        const base = like ? (model.getStyle(like) || '') : (given(op.style) ? EDIT_TEXT_STYLE : EDIT_VERTEX_STYLE);
        const style = given(op.style) ? mergeStyle(base, op.style) : base;
        const parent = given(op.parent) ? cellOf(op.parent) : graph.getDefaultParent();
        const size = (like && model.getGeometry(like)) || EDIT_SIZE;
        const spot = (op.x == null || op.y == null) ? freeSpot(graph, parent) : null;
        const cell = graph.insertVertex(parent, newId(), encodeLabel(op.label ?? '', style),
          op.x ?? spot.x, op.y ?? spot.y, op.width ?? size.width, op.height ?? size.height, style);
        stackOrder(graph, cell, op);
        fitParent(graph, cell, !!spot);
        placed.push(cell);
        return `adicionado ${cell.id}`;
      }

      if (op.op === 'connect') {
        const source = cellOf(op.from), target = cellOf(op.to);
        // Sem "like", a conexão acompanha as vizinhas (uma que sai da origem ou chega ao destino),
        // para não destoar do diagrama: associação sem seta, fluxo BPMN, etc.
        const like = given(op.like) ? cellOf(op.like)
          : (model.getEdges(source, false, true, false)[0] || model.getEdges(target, true, false, false)[0]
            || model.getEdges(source)[0] || model.getEdges(target)[0]);
        // Os pontos fixos de encaixe da conexão copiada valem só para as pontas dela
        const base = like ? mergeStyle(model.getStyle(like) || '', EDGE_PORTS_OFF) : EDIT_EDGE_STYLE;
        const style = given(op.style) ? mergeStyle(base, op.style) : base;
        const cell = graph.insertEdge(graph.getDefaultParent(), newId(),
          encodeLabel(op.label ?? '', style), source, target, style);
        placed.push(cell);
        return `conectado ${cell.id} (${op.from} -> ${op.to})`;
      }

      const cell = cellOf(op.id);
      if (op.op === 'remove') {
        const removed = graph.removeCells([cell], true) || [];
        const edges = removed.filter((item) => item !== cell && item.isEdge()).length;
        return `removido ${op.id}${edges ? ` (+${edges} ${edges > 1 ? 'conexões' : 'conexão'})` : ''}`;
      }

      // update: só o que veio na operação muda
      if (op.style != null) model.setStyle(cell, mergeStyle(model.getStyle(cell) || '', op.style));
      if (op.label != null) graph.cellLabelChanged(cell, encodeLabel(op.label, model.getStyle(cell) || ''), false);
      if (given(op.parent) && model.getParent(cell) !== cellOf(op.parent)) {
        const parent = cellOf(op.parent);
        model.add(parent, cell, model.getChildCount(parent));
      }
      const moved = GEOMETRY_KEYS.some((key) => op[key] != null);
      if (moved) {
        const geo = (model.getGeometry(cell) || new mxGeometry()).clone();
        for (const key of GEOMETRY_KEYS) if (op[key] != null) geo[key] = op[key];
        model.setGeometry(cell, geo);
      }
      if (moved || given(op.parent)) {
        stackOrder(graph, cell, op);
        fitParent(graph, cell, false);
        placed.push(cell);
      }
      for (const [key, isSource] of [['from', true], ['to', false]]) {
        if (!given(op[key])) continue;
        model.setTerminal(cell, cellOf(op[key]), isSource);
        // A ponta trocada perde o ponto fixo de encaixe, e o traçado antigo deixa de valer
        const side = isSource ? 'exit' : 'entry';
        let style = model.getStyle(cell) || '';
        for (const key of EDGE_PORT_KEYS.filter((name) => name.startsWith(side))) style = mxUtils.setStyle(style, key, null);
        model.setStyle(cell, style);
        const geo = model.getGeometry(cell);
        if (geo?.points?.length) {
          const straight = geo.clone();
          straight.points = null;
          model.setGeometry(cell, straight);
        }
      }
      return `alterado ${op.id}`;
    }

    window.__pm = {
      ready: () => uiPromise.then(() => true),

      // Arquivo completo mais um resumo por página (id, nome e digest de cada elemento), para
      // o histórico comparar duas versões. Vai como JSON: { xml, pages }
      async getFileSnapshot() {
        const ui = await uiPromise;
        const file = ui.getXmlFileData(true, false, true);
        const pages = [];
        for (const diagram of Array.from(file.getElementsByTagName('diagram'))) {
          const model = modelOf(diagram);
          const cells = {};
          let attrs = PAGE_ATTRS.map((name) => model?.getAttribute(name) || '').join('|');
          const root = model?.getElementsByTagName('root')[0];
          for (const el of Array.from(root?.children || [])) {
            const cell = el.nodeName === 'mxCell' ? el : el.getElementsByTagName('mxCell')[0];
            const isVertex = cell?.getAttribute('vertex') === '1';
            const xml = mxUtils.getXml(el);
            if (isVertex || cell?.getAttribute('edge') === '1') {
              cells[el.getAttribute('id')] = [digest(xml), isVertex ? plainLabel(el) : ''];
            } else {
              attrs += `|${xml}`;   // raiz e camadas contam como configuração da página
            }
          }
          pages.push({
            id: diagram.getAttribute('id') || `p${pages.length}`,
            name: diagram.getAttribute('name') || `Página ${pages.length + 1}`,
            attrs: digest(attrs),
            cells,
          });
        }
        return JSON.stringify({ xml: mxUtils.getXml(file), pages });
      },

      // Mostra uma versão do histórico por cima do editor, só para leitura; o diagrama aberto
      // não é tocado. Os botões avisam o app por pmHost.preview
      async showPreview(xml, title) {
        const ui = await uiPromise;
        closePreview();
        const diagrams = Array.from(mxUtils.parseXml(xml).getElementsByTagName('diagram'));
        if (!diagrams.length) throw new Error('Versão sem páginas.');

        const make = (tag, className, text) => {
          const el = document.createElement(tag);
          el.className = className;
          if (text != null) el.textContent = text;
          if (tag === 'button') el.type = 'button';
          return el;
        };

        const overlay = make('div', 'pmPreview');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', title);
        const bar = make('div', 'pmPreviewBar');
        const tabs = make('div', 'pmPreviewPages');
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Páginas da versão');
        tabs.hidden = diagrams.length < 2;
        const stage = make('div', 'pmPreviewStage');

        const show = (index) => {
          Array.from(tabs.children).forEach((tab, i) => tab.setAttribute('aria-selected', String(i === index)));
          let content = null;
          try { content = renderPage(ui, diagrams[index]); }
          catch (err) { content = make('div', 'pmPreviewEmpty', `Não foi possível desenhar esta página: ${err.message}`); }
          stage.replaceChildren(content || make('div', 'pmPreviewEmpty', 'Página vazia'));
        };

        diagrams.forEach((diagram, i) => {
          const tab = make('button', 'pmPreviewTab', diagram.getAttribute('name') || `Página ${i + 1}`);
          tab.setAttribute('role', 'tab');
          tab.addEventListener('click', () => show(i));
          tabs.appendChild(tab);
        });

        const back = make('button', 'pmBtn', 'Voltar à versão atual');
        back.addEventListener('click', () => window.pmHost.preview('close'));
        const restore = make('button', 'pmBtn pmBtnPrimary', 'Restaurar esta versão');
        restore.addEventListener('click', () => window.pmHost.preview('restore'));

        bar.append(make('span', 'pmPreviewTitle', title), tabs, make('span', 'pmPreviewSpacer'), back, restore);
        overlay.append(bar, stage);
        document.body.appendChild(overlay);
        preview = overlay;
        document.addEventListener('keydown', onPreviewKey, true);

        // Abre na página que está em uso no editor, se ela existir nessa versão
        const current = ui.currentPage?.getId();
        show(Math.max(0, diagrams.findIndex((d) => d.getAttribute('id') === current)));
        back.focus();
        return 'ok';
      },

      async hidePreview() {
        closePreview();
        return 'ok';
      },

      // XML (<mxGraphModel>) de uma página; sem "page", a página atual
      async getXml(page) {
        const ui = await uiPromise;
        const target = findPage(ui, page);
        if (!target || target === ui.currentPage) return mxUtils.getXml(ui.editor.getGraphXml());
        const found = pageModels(ui).find((item) => item.id === target.getId());
        if (!found?.model) throw new Error(`Não foi possível ler a página "${page}".`);
        return mxUtils.getXml(found.model);
      },

      // Resumo em texto de uma página (elementos e conexões, uma linha cada): o bastante para
      // entender o diagrama e editar por id, numa fração do tamanho do XML
      async getOutline(page) {
        const ui = await uiPromise;
        const target = findPage(ui, page);
        const pages = pageModels(ui);
        const index = Math.max(0, pages.findIndex((item) => item.id === target?.getId()));
        const current = pages.findIndex((item) => item.id === ui.currentPage?.getId());
        const shown = pages[index];
        if (!shown) return 'Diagrama vazio.';
        const outline = outlinePage(shown.model);
        const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
        const lines = [];
        if (pages.length > 1) {
          lines.push(`Arquivo com ${pages.length} páginas: ${pages.map((item, i) => `${i + 1}. "${item.name}"${i === current ? ' (aberta)' : ''}`).join(' · ')}`);
        }
        lines.push(outline.elements || outline.edges
          ? `Página "${shown.name}": ${count(outline.elements, 'elemento', 'elementos')}, ${count(outline.edges, 'conexão', 'conexões')}.`
          : `Página "${shown.name}": vazia.`);
        return [...lines, ...outline.lines].join('\n');
      },

      // Aplica uma lista de operações (add, connect, update, remove) como um único passo de
      // desfazer. A lista é conferida antes: com uma operação inválida, nada é aplicado
      async edit(operations, page) {
        const ui = await uiPromise;
        if (!Array.isArray(operations) || !operations.length) throw new Error('Informe ao menos uma operação em "operations".');
        const target = findPage(ui, page);
        if (target && target !== ui.currentPage) ui.selectPage(target);
        const graph = ui.editor.graph;
        const model = graph.model;
        checkOperations(graph, operations);
        const wasEmpty = ui.isDiagramEmpty();

        const undo = ui.editor.undoManager;
        let recorded = false;
        const onRecorded = () => { recorded = true; };
        undo.addListener(mxEvent.ADD, onRecorded);
        const done = [], placed = [];   // placed: elementos criados ou mudados de lugar
        const reserved = new Set(operations.map((op) => op.id).filter((id) => id != null && id !== '').map(String));
        let failure = null;
        // Roda no fecho da edição, depois dos layouts (registrados antes) e ainda no mesmo
        // passo de desfazer
        const routes = routesOf(model);
        const onClosing = () => {
          if (failure) return;
          // O traçado é acabamento: se não der para ajustá-lo, a edição vale assim mesmo
          try { followRoutes(model, routes); } catch { /* fica o traçado anterior */ }
        };
        model.addListener(mxEvent.BEFORE_UNDO, onClosing);
        model.beginUpdate();
        try {
          for (const op of operations) done.push(applyOperation(graph, op, placed, reserved));
        } catch (err) {
          failure = err;
        } finally {
          model.endUpdate();
          model.removeListener(onClosing);
          undo.removeListener(onRecorded);
        }
        if (failure) {
          // Falha no meio da aplicação: o que já tinha entrado é desfeito e sai do histórico de desfazer
          if (recorded) {
            undo.undo();
            undo.history.splice(undo.indexOfNextAdd);
          }
          throw new Error(`${failure.message} Nada foi alterado.`);
        }

        // Primeiro conteúdo da página, ou elemento que foi parar fora da área visível: enquadra o diagrama
        if (placed.length && (wasEmpty || placed.some((cell) => !inFreeArea(ui, cell)))) fit(ui);
        const where = ui.pages?.length > 1 && ui.currentPage ? ` na página "${ui.currentPage.getName()}"` : '';
        const total = `${done.length} ${done.length === 1 ? 'operação aplicada' : 'operações aplicadas'}`;
        return `${total}${where}: ${done.join('; ')}.`;
      },

      // Arquivo completo (<mxfile> com todas as páginas, sem compressão) para salvar em disco
      async getFileXml() {
        const ui = await uiPromise;
        return mxUtils.getXml(ui.getXmlFileData(true, false, true));
      },

      // <mxGraphModel> substitui a página atual, ou vai para uma página nova chamada newPage;
      // <mxfile> substitui o arquivo inteiro
      async setXml(xml, newPage) {
        const ui = await uiPromise;
        const doc = mxUtils.parseXml(xml);
        const root = doc.documentElement;
        if (!root || root.nodeName === 'parsererror' || doc.getElementsByTagName('parsererror').length) {
          throw new Error('XML inválido.');
        }
        const model = ui.editor.graph.model;
        let where = '';
        if (root.nodeName === 'mxfile') {
          ui.setFileData(xml);
        } else if (root.nodeName === 'mxGraphModel') {
          if (newPage) {
            // Página em branco é aproveitada, para não sobrar uma vazia no arquivo
            if (ui.isDiagramEmpty() && ui.currentPage) model.execute(new RenamePage(ui, ui.currentPage, newPage));
            else ui.insertPage(ui.createPage(newPage, ui.createPageId()));
            where = ` na página "${newPage}"`;
          }
          ui.editor.setGraphXml(root);
        } else {
          throw new Error(`Raiz inesperada <${root.nodeName}>; esperado <mxGraphModel> ou <mxfile>.`);
        }
        fit(ui);
        const count = Object.keys(model.cells).length - 2;
        return `Diagrama carregado${where} (${count} células).`;
      },

      async clear() {
        const ui = await uiPromise;
        const g = ui.editor.graph;
        g.model.beginUpdate();
        try { g.removeCells(g.getChildCells(g.getDefaultParent(), true, true), true); }
        finally { g.model.endUpdate(); }
        return 'Diagrama limpo.';
      },

      async layout(type) {
        const ui = await uiPromise;
        const g = ui.editor.graph;
        const make = LAYOUTS[type] || LAYOUTS.hierarchical;
        g.model.beginUpdate();
        try { make(g).execute(g.getDefaultParent()); }
        finally { g.model.endUpdate(); }
        fit(ui);
        return `Layout "${type}" aplicado.`;
      },

      // Aplica a paleta, a fonte e a cor dos conectores. Pode ser desfeito com Ctrl+Z; em
      // "all" a troca de página também entra no histórico, então desfaz página por página
      async restyle(scope) {
        const ui = await uiPromise;
        const start = ui.currentPage;
        const pages = (scope === 'all' && ui.pages) ? ui.pages : [start];
        let count = 0;
        for (const page of pages) {
          if (page && page !== ui.currentPage) ui.selectPage(page);
          count += restylePage(ui);
        }
        if (start && ui.currentPage !== start) ui.selectPage(start);
        const where = pages.length > 1 ? `${pages.length} páginas` : 'página atual';
        return `Estilo padrão aplicado (${count} elementos alterados, ${where}).`;
      },

      // Chamado pelo app depois de abrir, criar ou salvar pelo menu Arquivo. onDisk: o
      // diagrama tem arquivo, então liga o salvamento automático e descarta o rascunho
      // local do draw.io (senão ele reapareceria como "sem título" ao reabrir o app)
      async markSaved(onDisk) {
        const ui = await uiPromise;
        autosave = !!onDisk;
        const file = ui.getCurrentFile();
        if (file) {
          file.setModified(false);
          if (onDisk) file.removeDraft();
        }
        ui.editor.setStatus('');
        return 'ok';
      },

      // Desligado pelo app quando a gravação automática falha: o aviso volta a aparecer
      async setAutosave(on) {
        await uiPromise;
        autosave = !!on;
        return 'ok';
      },

      // SVG da página atual, com o nome dela para o app montar o nome do arquivo. Vai como JSON
      async exportSvg() {
        const ui = await uiPromise;
        return JSON.stringify({
          page: ui.currentPage?.getName() || '',
          svg: new XMLSerializer().serializeToString(ui.editor.graph.getSvg(null, 1, 10)),
        });
      },
    };
  },
});
