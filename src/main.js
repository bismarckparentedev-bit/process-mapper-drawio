const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme } = require('electron');
const path   = require('path');
const fs     = require('fs');
const { pathToFileURL } = require('url');
const Anthropic = require('@anthropic-ai/sdk');
const { OpenAI } = require('openai');
const { startMcpHttpServer, setDrawioWebContentsId, PORT } = require('./mcp-server');
const { SYSTEM_PROMPT } = require('./constants');
const { FONT, TEXT_COLOR, EDGE_COLOR, CANVAS_COLOR, PALETTE, DEFAULT_VERTEX_STYLE, DEFAULT_EDGE_STYLE } = require('./palette');
const { BUILDERS, NEW_PAGE, isBuilder, buildDiagram, jsonSchema } = require('./builders');
const { createHistory } = require('./history');
const { GET_DIAGRAM, EDIT_DIAGRAM, EXPORT_SVG } = require('./diagram-tools');

const ICON       = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

// ── config ───────────────────────────────────────────────────────
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); } catch { return {}; }
}
function saveConfig(data) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2), 'utf-8');
}
function getProviderConfig() {
  const cfg = loadConfig();
  const provider = cfg.provider || 'anthropic';
  const envKey = provider === 'openai'
    ? process.env.OPENAI_API_KEY
    : process.env.ANTHROPIC_API_KEY;
  return { provider, apiKey: envKey || cfg.apiKey || '', model: cfg.model || '' };
}

// ── AI tools definition ─────────────────────────────────────────
// Ferramentas definidas com zod (src/diagram-tools.js e src/builders), no formato das APIs de IA
const aiTool = (tool) => ({ name: tool.name, description: tool.description, input_schema: jsonSchema(tool) });

const AI_TOOLS = [
  aiTool(GET_DIAGRAM),
  aiTool(EDIT_DIAGRAM),
  {
    name: 'set_diagram',
    description: 'Carrega um diagrama completo a partir de XML draw.io. Use para criar ou substituir o diagrama inteiro. O formato é mxGraphModel com células mxCell para nós (vertex="1") e arestas (edge="1").',
    input_schema: {
      type: 'object',
      properties: {
        xml: { type: 'string', description: 'XML draw.io completo, iniciando com <mxGraphModel>' },
        new_page: { type: 'string', description: NEW_PAGE.description },
      },
      required: ['xml'],
    },
  },
  // Casos de uso, classes, BPMN e mapa de histórias: a IA descreve, o app desenha
  ...BUILDERS.map(aiTool),
  {
    name: 'clear_diagram',
    description: 'Limpa todo o conteúdo do diagrama.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'apply_layout',
    description: 'Aplica layout automático ao diagrama para organizar os elementos.',
    input_schema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['hierarchical', 'tree', 'organic', 'circle'],
          description: 'hierarchical=fluxos com decisões e retornos (padrão), tree=árvore, organic=força, circle=circular',
        },
      },
      required: [],
    },
  },
  {
    name: 'apply_style',
    description: 'Aplica a paleta padrão do app ao diagrama existente: cores mapeadas pelo matiz, fonte Noto Sans e conectores cinza. Pode ser desfeito com Ctrl+Z (com scope "all", página por página).',
    input_schema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['page', 'all'], description: 'page=página atual (padrão), all=todas as páginas' },
      },
      required: [],
    },
  },
  aiTool(EXPORT_SVG),
  {
    name: 'list_versions',
    description: 'Lista o histórico de versões do diagrama atual, da mais recente para a mais antiga: id, data, origem (edição manual, IA, salvar, restauração…) e resumo do que mudou.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Quantas versões listar (padrão 20, máximo 100)' } },
      required: [],
    },
  },
  {
    name: 'restore_version',
    description: 'Volta o diagrama para uma versão do histórico (id vindo de list_versions). O estado atual é guardado antes como outra versão, então a restauração pode ser desfeita.',
    input_schema: {
      type: 'object',
      properties: { version_id: { type: 'string', description: 'id da versão, como devolvido por list_versions' } },
      required: ['version_id'],
    },
  },
];

// Ferramentas que alteram o diagrama: cada uso vira uma versão no histórico
const CHANGES_DIAGRAM = new Set(['set_diagram', 'edit_diagram', 'clear_diagram', 'apply_layout', 'apply_style', ...BUILDERS.map((tool) => tool.name)]);

// SYSTEM_PROMPT importado de ./constants

// ── pending tool calls (promise-based) ──────────────────────────
const pendingTools = new Map();

ipcMain.on('tool:result', (_, { id, result }) => {
  const resolve = pendingTools.get(id);
  if (resolve) { resolve(result); pendingTools.delete(id); }
});

// internal=true: operação do próprio app (menu Arquivo/Diagrama), não aparece no chat.
// label: nome mostrado no chat, quando difere da operação executada
async function executeTool(win, toolName, toolInput, internal = false, label = toolName) {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    pendingTools.set(id, resolve);
    win.webContents.send('tool:execute', { id, name: toolName, input: toolInput, internal, label });
  });
}

// Ferramenta chamada pela IA. As que descrevem um diagrama (src/builders) viram XML aqui
// e são aplicadas com set_diagram; especificação inválida volta como erro para a IA corrigir
async function runAiTool(win, name, input) {
  const report = (message) => executeTool(win, 'report', { message }, false, name);
  if (name === 'list_versions') return report(await listVersionsText(input?.limit));
  if (name === 'restore_version') return report(await restoreVersionText(input?.version_id));
  if (name === 'export_svg') return report(await exportSvgText(input?.inline));

  // O que o usuário editou à mão fica numa versão separada da alteração feita pela IA
  const changes = CHANGES_DIAGRAM.has(name);
  if (changes) await flushEdits();

  let result;
  if (!isBuilder(name)) {
    result = await executeTool(win, name, input);
  } else {
    let diagram;
    try {
      diagram = buildDiagram(name, input);
    } catch (err) {
      return report(`Erro: ${err.message}`);
    }
    result = await executeTool(win, 'set_diagram', { xml: diagram.xml, new_page: diagram.newPage }, false, name);
  }
  if (changes && !isToolError(result)) await recordVersion('ai', { label: name });
  return result;
}

// ── OpenAI tool format (derivado de AI_TOOLS) ────────────────────
const OPENAI_TOOLS = AI_TOOLS.map(t => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.input_schema },
}));

// ── Anthropic call ───────────────────────────────────────────────
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5';

async function callAnthropic(apiKey, model, messages, win) {
  const client = new Anthropic({ apiKey });
  const mdl = model || DEFAULT_ANTHROPIC_MODEL;
  const msgs = [...messages];

  // Stream só para suportar max_tokens alto sem timeout HTTP (diagramas grandes
  // geram XML longo no set_diagram); usamos apenas a mensagem final.
  const request = () => client.messages.stream({
    model: mdl, max_tokens: 64000, system: SYSTEM_PROMPT, tools: AI_TOOLS, messages: msgs,
  }).finalMessage();

  let response = await request();

  while (response.stop_reason === 'tool_use') {
    const blocks = response.content.filter(b => b.type === 'tool_use');
    const results = [];
    for (const b of blocks) {
      const result = await runAiTool(win, b.name, b.input);
      results.push({
        type: 'tool_result', tool_use_id: b.id, content: result,
        is_error: result.startsWith('Erro:'),
      });
    }
    // content inteiro (inclui blocos de thinking), exigido pela API no loop de ferramentas
    msgs.push({ role: 'assistant', content: response.content });
    msgs.push({ role: 'user', content: results });
    response = await request();
  }

  if (response.stop_reason === 'max_tokens') {
    throw new Error('A resposta passou do limite de tokens e foi cortada; o diagrama pode não ter sido aplicado. Tente pedir em partes menores.');
  }
  if (response.stop_reason === 'refusal') {
    throw new Error('O modelo recusou o pedido.');
  }

  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  return text || 'Concluído.';
}

// ── OpenAI / Codex call ──────────────────────────────────────────
async function callOpenAI(apiKey, model, history, win) {
  const client = new OpenAI({ apiKey });
  const mdl = model || 'gpt-4o';
  const msgs = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.map(m => ({ role: m.role, content: m.content })),
  ];

  let response = await client.chat.completions.create({ model: mdl, tools: OPENAI_TOOLS, messages: msgs });

  while (response.choices[0].finish_reason === 'tool_calls') {
    const calls = response.choices[0].message.tool_calls || [];
    const results = [];
    for (const call of calls) {
      const input = JSON.parse(call.function.arguments || '{}');
      const result = await runAiTool(win, call.function.name, input);
      results.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
    msgs.push(response.choices[0].message);
    msgs.push(...results);
    response = await client.chat.completions.create({ model: mdl, tools: OPENAI_TOOLS, messages: msgs });
  }

  return response.choices[0].message.content || 'Concluído.';
}

// ── AI chat handler ──────────────────────────────────────────────
ipcMain.handle('ai:call', async (event, history) => {
  const { provider, apiKey, model } = getProviderConfig();
  if (!apiKey) return { error: `Chave da API ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} não configurada.` };

  const win = BrowserWindow.fromWebContents(event.sender);

  try {
    const text = provider === 'openai'
      ? await callOpenAI(apiKey, model, history, win)
      : await callAnthropic(apiKey, model, history, win);
    return { text };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('ai:has-key', () => !!getProviderConfig().apiKey);
ipcMain.handle('ai:get-provider', () => getProviderConfig().provider);
ipcMain.handle('ai:get-config',   () => {
  const { provider, model } = getProviderConfig();
  return { provider, model };
});

ipcMain.handle('ai:open-settings', async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender);

  return new Promise((resolve) => {
    const settingsWin = new BrowserWindow({
      width: 440,
      height: 310,
      parent,
      modal: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      icon: ICON,
      title: 'Configurações',
      backgroundColor: windowBackground(),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload-dialog.js'),
      },
    });

    settingsWin.setMenuBarVisibility(false);
    settingsWin.loadFile(path.join(__dirname, 'api-key-dialog.html'));
    settingsWin.on('closed', () => resolve(false));
  });
});

ipcMain.on('settings:save', (_, { provider, apiKey, model }) => {
  const cfg = loadConfig();
  cfg.provider = provider;
  cfg.apiKey   = apiKey;
  if (model) cfg.model = model;
  else delete cfg.model;
  saveConfig(cfg);
});

// ── drawio webcontents id ────────────────────────────────────────
ipcMain.on('drawio:ready', (_, id) => {
  setDrawioWebContentsId(id);
  // Reabre o arquivo em que se estava trabalhando (se ainda existir)
  const { lastFile } = loadConfig();
  if (lastFile && fs.existsSync(lastFile)) openFile(lastFile, { silent: true });
});

// Configuração visual do draw.io, lida pelo preload-drawio.js antes do editor iniciar
ipcMain.on('pm:drawio-setup', (event) => {
  event.returnValue = {
    config: {
      defaultVertexStyle: DEFAULT_VERTEX_STYLE,
      defaultEdgeStyle: DEFAULT_EDGE_STYLE,
      defaultFonts: [FONT, 'Helvetica', 'Verdana', 'Times New Roman', 'Garamond', 'Courier New', 'Georgia', 'Tahoma'],
      customPresetColors: PALETTE.map(p => p.fill.slice(1)),
      customColorSchemes: [PALETTE.map(p => ({ fill: p.fill, stroke: p.stroke, font: TEXT_COLOR }))],
    },
    cssUrls: ['fonts/noto-sans.css', 'drawio-theme.css'].map(f => pathToFileURL(path.join(__dirname, f)).href),
    canvasColor: CANVAS_COLOR,
    gridColor: { light: '#E3E4E8', dark: '#26282C' },
    palette: PALETTE, font: FONT, textColor: TEXT_COLOR, edgeColor: EDGE_COLOR,
  };
});

// ── tema (Sistema/Claro/Escuro) ──────────────────────────────────
// nativeTheme propaga prefers-color-scheme para todas as janelas e para o draw.io (dark=auto).
// Sem escolha salva, o app abre no tema claro.
const THEMES = { system: 'Sistema', light: 'Claro', dark: 'Escuro' };

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#121212' : '#F2F2F2';
}

function setTheme(theme) {
  nativeTheme.themeSource = theme;
  const cfg = loadConfig();
  cfg.theme = theme;
  saveConfig(cfg);
}

// ── file operations ──────────────────────────────────────────────
let currentFile = null;

// Arquivo aberto: atualiza o título e guarda o caminho para reabrir na próxima vez
function setCurrentFile(filePath) {
  currentFile = filePath;
  const name = filePath ? path.basename(filePath) : 'Sem título';
  mainWindow.setTitle(`${name} — Process Mapper`);

  const cfg = loadConfig();
  if ((cfg.lastFile || null) !== filePath) {
    if (filePath) cfg.lastFile = filePath;
    else delete cfg.lastFile;
    saveConfig(cfg);
  }
  notifyHistory();
}

// Arquivo completo (<mxfile> com todas as páginas), não só a página atual
const getDrawioXml  = (win)      => executeTool(win, 'get_file', {}, true);
const loadDrawioXml = (win, xml) => executeTool(win, 'set_diagram', { xml }, true);
// Limpa o aviso de alterações não salvas; onDisk liga o salvamento automático no draw.io
const markSaved     = (win, onDisk) => executeTool(win, 'mark_saved', { onDisk }, true);
const setAutosave   = (win, on)     => executeTool(win, 'set_autosave', { on }, true);

const EMPTY_FILE = '<mxfile><diagram name="Página-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

// Ferramentas devolvem "Erro: ..." em vez de lançar exceção
function isToolError(result) {
  return typeof result !== 'string' || result.startsWith('Erro:');
}

async function askSavePath(defaultPath) {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Salvar diagrama',
    defaultPath,
    filters: [{ name: 'Diagramas draw.io', extensions: ['drawio'] }],
  });
  return canceled ? null : filePath;
}

// Devolve true se o arquivo foi gravado
async function saveDiagram(filePath) {
  const xml = await getDrawioXml(mainWindow);
  if (isToolError(xml) || !xml.startsWith('<mxfile')) {
    dialog.showErrorBox('Erro ao salvar', `Não foi possível ler o diagrama; o arquivo não foi alterado.\n\n${xml}`);
    return false;
  }
  try { fs.writeFileSync(filePath, xml, 'utf-8'); }
  catch (err) {
    dialog.showErrorBox('Erro ao salvar', err.message);
    return false;
  }
  const previous = currentFile;
  if (previous !== filePath) {
    // "Salvar como": o histórico acompanha o diagrama para o arquivo novo
    try { history.adopt(history.keyFor(previous), history.keyFor(filePath), { move: !previous }); }
    catch (err) { console.error('[histórico]', err.message); }
  }
  setCurrentFile(filePath);
  await markSaved(mainWindow, true);
  return true;
}

async function saveCurrent(saveAs) {
  const filePath = (!saveAs && currentFile) || await askSavePath(currentFile || 'diagrama.drawio');
  if (!filePath) return;
  await historyQueue;
  if (await saveDiagram(filePath)) await recordVersion('save');
}

// Carrega um arquivo do disco no draw.io; silent: sem caixas de erro (reabertura ao iniciar)
async function openFile(filePath, { silent = false } = {}) {
  const fail = (err) => { if (!silent) dialog.showErrorBox('Erro ao abrir diagrama', err); return false; };
  let xml;
  try { xml = fs.readFileSync(filePath, 'utf-8'); }
  catch (err) { return fail(err.message); }
  const result = await loadDrawioXml(mainWindow, xml);
  if (isToolError(result)) return fail(result);
  setCurrentFile(filePath);
  await markSaved(mainWindow, true);
  await recordVersion('open');
  return true;
}

ipcMain.on('file:save', (_, saveAs) => saveCurrent(saveAs));

// ── salvamento automático ────────────────────────────────────────
// Com arquivo em disco, o draw.io avisa cada alteração ('file:changed') e o arquivo é
// gravado logo depois. As gravações entram em fila para nunca se sobreporem.
const AUTOSAVE_DELAY = 800;
let autosaveTimer = null;
let saveQueue = Promise.resolve();

function scheduleAutosave() {
  if (!currentFile) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(flushAutosave, AUTOSAVE_DELAY);
}

// Grava já o que estiver aguardando (antes de fechar, abrir ou criar outro diagrama)
function flushAutosave() {
  const pending = autosaveTimer != null;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const filePath = currentFile;
  if (!pending || !filePath) return saveQueue;
  saveQueue = saveQueue.then(async () => {
    // Se falhar (ex.: pasta removida), o aviso "Mudanças não salvas" volta a aparecer
    // em vez de repetir a caixa de erro a cada alteração
    if (!await saveDiagram(filePath) && mainWindow) await setAutosave(mainWindow, false);
  });
  return saveQueue;
}

ipcMain.on('file:changed', () => {
  scheduleAutosave();
  noteEdit();
});

// ── histórico de versões ─────────────────────────────────────────
// Cada versão é uma cópia do arquivo inteiro (src/history.js). Viram versão: a abertura do
// arquivo, o salvar manual, cada alteração da IA (chat ou MCP), as restaurações e as edições
// manuais — estas quando o usuário para por HISTORY_IDLE, ou a cada HISTORY_MAX_BURST de
// edição contínua.
const history = createHistory(path.join(app.getPath('userData'), 'history'));
const HISTORY_IDLE = 20 * 1000;
const HISTORY_MAX_BURST = 3 * 60 * 1000;
let historyQueue = Promise.resolve();
let editsPending = false;
let editsSince = 0;
let editsTimer = null;

const historyKey = () => history.keyFor(currentFile);

function notifyHistory() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('history:changed');
}

// Registra o estado atual como versão. Devolve a versão, ou null se nada mudou desde a última
function recordVersion(origin, extra = {}) {
  clearTimeout(editsTimer);
  editsTimer = null;
  editsPending = false;
  const key = historyKey(), file = currentFile;
  historyQueue = historyQueue.then(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const raw = await executeTool(mainWindow, 'get_snapshot', {}, true);
    if (isToolError(raw)) return null;
    const version = history.add(key, { file, origin, snapshot: JSON.parse(raw), ...extra });
    if (version) notifyHistory();
    return version;
  }).catch((err) => {
    console.error('[histórico]', err.message);
    return null;
  });
  return historyQueue;
}

// O que está na tela e ainda não é versão vira uma já (antes de a IA mexer, de restaurar, de
// trocar de arquivo ou de fechar o app): edições manuais pendentes ou, num diagrama sem
// histórico, o estado inicial. Sem isso não haveria para onde voltar. Se nada mudou desde a
// última versão, nada é gravado.
async function flushEdits() {
  await historyQueue;
  const started = editsPending || history.list(historyKey()).length > 0;
  return recordVersion(started ? 'edit' : 'start');
}

function noteEdit() {
  const now = Date.now();
  if (!editsPending) editsSince = now;
  editsPending = true;
  clearTimeout(editsTimer);
  if (now - editsSince >= HISTORY_MAX_BURST) recordVersion('edit');
  else editsTimer = setTimeout(() => recordVersion('edit'), HISTORY_IDLE);
}

const formatTime = (time) => new Date(time).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const ORIGINS = {
  open: 'Arquivo aberto', new: 'Novo diagrama', start: 'Estado inicial', edit: 'Edição manual', save: 'Salvo',
  named: 'Versão salva', ai: 'Assistente', mcp: 'MCP',
};

// "das 13:26" para uma versão de hoje, "de 30/11 às 13:26" para as outras
function formatRef(time) {
  const date = new Date(time);
  const clock = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === new Date().toDateString()) return `das ${clock}`;
  return `de ${date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${clock}`;
}

function versionTitle(version) {
  if (version.origin === 'restore') return `Restaurada a versão ${formatRef(version.ref?.time ?? version.time)}`;
  const origin = ORIGINS[version.origin] || version.origin;
  return version.label ? `${origin} · ${version.label}` : origin;
}

// Volta o diagrama para a versão id. O estado atual fica no histórico (undoId), e a própria
// restauração vira uma versão nova: nada se perde
async function restoreVersion(id) {
  const key = historyKey();
  const target = history.get(key, id);
  if (!target) return { error: 'Versão não encontrada no histórico deste diagrama.' };
  await flushAutosave();
  await flushEdits();
  const undoId = history.list(key)[0]?.id;

  let xml;
  try { xml = history.read(key, id).xml; }
  catch (err) { return { error: `Não foi possível ler a versão: ${err.message}` }; }
  const result = await loadDrawioXml(mainWindow, xml);
  if (isToolError(result)) return { error: result };
  if (currentFile) await saveDiagram(currentFile);
  await recordVersion('restore', { ref: { id: target.id, time: target.time } });
  return { version: target, undoId: undoId && undoId !== id ? undoId : null };
}

// As duas ferramentas de histórico, como texto para a IA (chat e MCP)
async function listVersionsText(limit) {
  await flushEdits();
  const count = Math.max(1, Math.min(100, Number(limit) || 20));
  const versions = history.list(historyKey()).slice(0, count);
  if (!versions.length) return 'O histórico deste diagrama ainda está vazio.';
  return JSON.stringify(versions.map((v) => ({
    id: v.id, data: new Date(v.time).toISOString(), origem: versionTitle(v), nome: v.name, alteracoes: v.text,
  })), null, 1);
}

async function restoreVersionText(id) {
  const { error, version, undoId } = await restoreVersion(String(id || ''));
  if (error) return `Erro: ${error}`;
  const name = version.name ? ` (${version.name})` : '';
  const undo = undoId ? ` Para desfazer, restaure a versão ${undoId}.` : '';
  return `Diagrama restaurado para a versão de ${formatTime(version.time)}${name}. O estado anterior continua no histórico.${undo}`;
}

ipcMain.handle('history:list', () => ({
  file: currentFile ? path.basename(currentFile) : null,
  versions: history.list(historyKey()).map((v) => ({
    id: v.id, time: v.time, origin: v.origin, name: v.name || '', title: versionTitle(v), text: v.text,
  })),
}));

ipcMain.handle('history:read', (_, id) => {
  const version = history.get(historyKey(), id);
  if (!version) return { error: 'Versão não encontrada.' };
  try {
    const title = [version.name, formatTime(version.time), versionTitle(version)].filter(Boolean).join(' · ');
    return { xml: history.read(historyKey(), id).xml, title };
  } catch (err) {
    return { error: `Não foi possível ler a versão: ${err.message}` };
  }
});

ipcMain.handle('history:restore', async (_, id) => {
  const { error, undoId } = await restoreVersion(id);
  return { error, undoId };
});

ipcMain.handle('history:rename', (_, { id, name }) => {
  try {
    const version = history.rename(historyKey(), id, name);
    notifyHistory();
    return !!version;
  } catch (err) {
    console.error('[histórico]', err.message);
    return false;
  }
});

// "Salvar versão": o estado atual vira uma versão com nome (ou, se nada mudou desde a última,
// é a última que ganha o nome)
ipcMain.handle('history:save-version', async (_, name) => {
  await historyQueue;
  return !!await recordVersion('named', { name });
});

async function applyStyle(scope) {
  const result = await executeTool(mainWindow, 'apply_style', { scope }, true);
  if (isToolError(result)) dialog.showErrorBox('Erro ao aplicar estilo', result);
}

// ── exportação ────────────────────────────────────────────────────
// export_svg grava o SVG em disco e devolve só o caminho: o texto do SVG é grande demais para
// ir e voltar numa conversa com a IA. Ficam na pasta os EXPORTS_KEPT arquivos mais recentes
const EXPORTS_DIR = path.join(app.getPath('userData'), 'exports');
const EXPORTS_KEPT = 20;

// Trecho de nome de arquivo: sem acentos, espaços ou caracteres que o Windows recusa
const fileSafe = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function pruneExports() {
  const files = fs.readdirSync(EXPORTS_DIR)
    .filter((name) => name.toLowerCase().endsWith('.svg'))
    .map((name) => ({ file: path.join(EXPORTS_DIR, name), time: fs.statSync(path.join(EXPORTS_DIR, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const { file } of files.slice(EXPORTS_KEPT)) fs.rmSync(file, { force: true });
}

// Página aberta em SVG. inline: devolve o texto em vez de gravar o arquivo
async function exportSvgText(inline) {
  const raw = await executeTool(mainWindow, 'get_svg', {}, true);
  if (isToolError(raw)) return raw || 'Erro: não foi possível exportar o diagrama.';
  const { page, svg } = JSON.parse(raw);
  if (inline) return svg;
  try {
    fs.mkdirSync(EXPORTS_DIR, { recursive: true });
    const diagram = currentFile ? path.basename(currentFile, path.extname(currentFile)) : 'sem-titulo';
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    const name = [fileSafe(diagram), fileSafe(page), stamp].filter(Boolean).join('-');
    // Duas exportações no mesmo segundo não gravam uma por cima da outra
    let file = path.join(EXPORTS_DIR, `${name}.svg`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(EXPORTS_DIR, `${name}-${n}.svg`);
    fs.writeFileSync(file, svg, 'utf-8');
    pruneExports();
    const size = Math.max(1, Math.round(Buffer.byteLength(svg, 'utf-8') / 1024));
    return `SVG${page ? ` da página "${page}"` : ''} gravado em ${file} (${size} KB).`;
  } catch (err) {
    return `Erro: não foi possível gravar o SVG (${err.message}).`;
  }
}

// ── window ───────────────────────────────────────────────────────
let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    icon: ICON,
    title: 'Sem título — Process Mapper',
    backgroundColor: windowBackground(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'app.html'));

  // Grava uma alteração que ainda estava aguardando o salvamento automático e registra no
  // histórico as edições que ainda não tinham virado versão
  mainWindow.on('close', (e) => {
    if (!autosaveTimer && !editsPending) return;
    e.preventDefault();
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
    Promise.race([flushAutosave().then(flushEdits), timeout]).finally(() => mainWindow?.destroy());
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ── menu ──────────────────────────────────────────────────────────
function buildMenu() {
  const template = [
    {
      label: 'Arquivo',
      submenu: [
        {
          label: 'Novo', accelerator: 'CmdOrCtrl+N',
          click: async () => {
            await flushAutosave();
            await flushEdits();
            const result = await loadDrawioXml(mainWindow, EMPTY_FILE);
            if (isToolError(result)) return dialog.showErrorBox('Erro ao criar diagrama', result);
            setCurrentFile(null);
            await markSaved(mainWindow, false);
            await recordVersion('new');
          },
        },
        { type: 'separator' },
        {
          label: 'Abrir…', accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
              title: 'Abrir diagrama',
              filters: [{ name: 'Diagramas draw.io', extensions: ['drawio', 'xml', 'dio'] }],
              properties: ['openFile'],
            });
            if (canceled || !filePaths.length) return;
            await flushAutosave();
            await flushEdits();
            await openFile(filePaths[0]);
          },
        },
        { type: 'separator' },
        {
          label: 'Salvar', accelerator: 'CmdOrCtrl+S',
          click: () => saveCurrent(false),
        },
        {
          label: 'Salvar como…', accelerator: 'CmdOrCtrl+Shift+S',
          click: () => saveCurrent(true),
        },
        { type: 'separator' },
        {
          label: 'Histórico de versões', accelerator: 'CmdOrCtrl+Alt+Shift+H',
          click: () => mainWindow.webContents.send('pane:show', 'history'),
        },
        { type: 'separator' },
        { label: 'Sair', role: 'quit' },
      ],
    },
    {
      label: 'Editar',
      submenu: [
        { role: 'undo', label: 'Desfazer' },
        { role: 'redo', label: 'Refazer' },
        { type: 'separator' },
        { role: 'cut', label: 'Recortar' },
        { role: 'copy', label: 'Copiar' },
        { role: 'paste', label: 'Colar' },
      ],
    },
    {
      label: 'Visualizar',
      submenu: [
        {
          label: 'Mostrar/ocultar painel lateral', accelerator: 'CmdOrCtrl+Shift+C',
          click: () => mainWindow.webContents.send('chat:toggle'),
        },
        {
          label: 'Tema',
          submenu: Object.entries(THEMES).map(([value, label]) => ({
            label, type: 'radio',
            checked: nativeTheme.themeSource === value,
            click: () => setTheme(value),
          })),
        },
        { type: 'separator' },
        { role: 'reload', label: 'Recarregar' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Tela cheia' },
        { label: 'DevTools', accelerator: 'F12', click: () => mainWindow.webContents.toggleDevTools() },
      ],
    },
    {
      label: 'Diagrama',
      submenu: [
        { label: 'Aplicar estilo padrão à página atual', click: () => applyStyle('page') },
        { label: 'Aplicar estilo padrão a todas as páginas', click: () => applyStyle('all') },
      ],
    },
    {
      label: 'Ajuda',
      submenu: [
        { label: `MCP server: http://127.0.0.1:${PORT}/mcp`, enabled: false },
        { type: 'separator' },
        { label: 'Documentação draw.io', click: () => shell.openExternal('https://www.drawio.com/doc/') },
        { type: 'separator' },
        { label: 'Sobre', click: () => dialog.showMessageBox(mainWindow, {
          title: 'Process Mapper',
          message: 'Process Mapper v1.0.0',
          detail: `Motor: draw.io (open-source)\nMCP server: http://127.0.0.1:${PORT}/mcp`,
          icon: ICON,
        })},
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── bootstrap ─────────────────────────────────────────────────────
app.whenReady().then(() => {
  const { theme } = loadConfig();
  nativeTheme.themeSource = THEMES[theme] ? theme : 'light';
  startMcpHttpServer({
    beforeChange: flushEdits,
    afterChange: (tool) => recordVersion('mcp', { label: tool }),
    listVersions: listVersionsText,
    restoreVersion: restoreVersionText,
    exportSvg: exportSvgText,
  });
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
