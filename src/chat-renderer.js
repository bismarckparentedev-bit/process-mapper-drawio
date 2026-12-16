'use strict';

const drawioWebview = document.getElementById('drawio');
const messagesEl   = document.getElementById('messages');
const inputEl      = document.getElementById('input');
const btnSend      = document.getElementById('btn-send');
const btnClear     = document.getElementById('btn-clear');
const btnSettings  = document.getElementById('btn-settings');
const noKeyBanner  = document.getElementById('no-key-banner');
const linkSettings = document.getElementById('link-settings');
const emptyState   = document.getElementById('empty-state');

let conversationHistory = [];
let busy = false;

// ── draw.io bridge ──────────────────────────────────────────────
let drawioReady = false;
drawioWebview.addEventListener('dom-ready', () => {
  drawioReady = true;
  window.electronAPI.notifyDrawioReady(drawioWebview.getWebContentsId());
});

async function drawioExec(js) {
  if (!drawioReady) throw new Error('draw.io não está pronto ainda.');
  return drawioWebview.executeJavaScript(js);
}

window.drawioExec = drawioExec;

// "Salvar" de dentro do draw.io (Ctrl+S no canvas ou o aviso de alterações) usa o salvar do app;
// "pm:changed" chega a cada alteração quando o diagrama já tem arquivo (salvamento automático)
drawioWebview.addEventListener('ipc-message', (e) => {
  if (e.channel === 'pm:save') window.electronAPI.requestSave(!!e.args[0]);
  else if (e.channel === 'pm:changed') window.electronAPI.notifyChanged();
  else if (e.channel === 'pm:preview') onPreviewAction(e.args[0]);
});

// ── tool execution (chamado pelo main via IPC) ───────────────────
window.electronAPI.onExecuteTool(async ({ id, name, input, internal, label }) => {
  let result;
  try {
    // window.__pm é exposto pelo preload-drawio.js dentro do webview
    switch (name) {
      // Resumo por padrão; o XML completo só com format "xml"
      case 'get_diagram':
        result = await drawioExec(`__pm.${input.format === 'xml' ? 'getXml' : 'getOutline'}(${JSON.stringify(input.page ?? null)})`);
        break;

      case 'edit_diagram':
        result = await drawioExec(`__pm.edit(${JSON.stringify(input.operations ?? null)}, ${JSON.stringify(input.page ?? null)})`);
        break;

      case 'get_file':
        result = await drawioExec(`__pm.getFileXml()`);
        break;

      // Arquivo completo mais o resumo por página, para o histórico de versões
      case 'get_snapshot':
        result = await drawioExec(`__pm.getFileSnapshot()`);
        break;

      case 'set_diagram':
        result = await drawioExec(`__pm.setXml(${JSON.stringify(input.xml)}, ${JSON.stringify(input.new_page || null)})`);
        break;

      // Resultado que o processo principal já tem pronto; só aparece no chat
      case 'report':
        result = input.message;
        break;

      case 'clear_diagram':
        result = await drawioExec(`__pm.clear()`);
        break;

      // SVG da página aberta (JSON com o nome da página); o app grava o arquivo
      case 'get_svg':
        result = await drawioExec(`__pm.exportSvg()`);
        break;

      case 'apply_layout':
        result = await drawioExec(`__pm.layout(${JSON.stringify(input.type || 'hierarchical')})`);
        break;

      case 'apply_style':
        result = await drawioExec(`__pm.restyle(${JSON.stringify(input.scope || 'page')})`);
        break;

      case 'mark_saved':
        result = await drawioExec(`__pm.markSaved(${!!input.onDisk})`);
        break;

      case 'set_autosave':
        result = await drawioExec(`__pm.setAutosave(${!!input.on})`);
        break;

      default:
        result = `Ferramenta desconhecida: ${name}`;
    }
  } catch (err) {
    // executeJavaScript no webview embrulha a exceção original
    const msg = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    result = `Erro: ${msg}`;
  }

  // Operações de arquivo (abrir/salvar pelo menu) não aparecem no chat
  if (!internal) appendMsg('tool', `▶ ${label || name}\n${typeof result === 'string' ? result.slice(0, 200) : JSON.stringify(result).slice(0, 200)}`);
  window.electronAPI.sendToolResult({ id, result: String(result ?? '') });
});

// ── settings / api key ───────────────────────────────────────────
const PROVIDER_LABELS = { anthropic: 'Claude', openai: 'OpenAI' };

async function checkApiKey() {
  const [hasKey, provider] = await Promise.all([
    window.electronAPI.hasApiKey(),
    window.electronAPI.getProvider(),
  ]);
  noKeyBanner.hidden = hasKey;

  const badge = document.getElementById('mcp-badge');
  const label = PROVIDER_LABELS[provider] || provider;
  badge.textContent = `${label} · MCP :3456`;

  return hasKey;
}

async function openSettings() {
  await window.electronAPI.openApiKeyDialog();
  checkApiKey();
}
btnSettings.addEventListener('click', openSettings);
linkSettings.addEventListener('click', openSettings);
checkApiKey();

// ── chat UI ─────────────────────────────────────────────────────
function appendMsg(type, text) {
  emptyState.hidden = true;
  const div = document.createElement('div');
  div.className = `msg ${type}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  if ((isChatCollapsed() || currentTab !== 'chat') && (type === 'ai' || type === 'error')) railChat.classList.add('unread');
  return div;
}

function setThinking(on) {
  const existing = messagesEl.querySelector('.msg.thinking');
  if (on && !existing) {
    appendMsg('thinking', 'Pensando…');
  } else if (!on && existing) {
    existing.remove();
  }
}

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || busy) return;
  if (!(await checkApiKey())) { openSettings(); return; }

  inputEl.value = '';
  busy = true;
  btnSend.disabled = true;

  appendMsg('user', text);
  conversationHistory.push({ role: 'user', content: text });
  setThinking(true);

  try {
    const response = await window.electronAPI.callAI(conversationHistory);
    setThinking(false);

    if (response.error) {
      appendMsg('error', `Erro: ${response.error}`);
    } else {
      appendMsg('ai', response.text);
      conversationHistory.push({ role: 'assistant', content: response.text });
    }
  } catch (err) {
    setThinking(false);
    appendMsg('error', `Erro: ${err.message}`);
  }

  busy = false;
  btnSend.disabled = false;
  inputEl.focus();
}

btnSend.addEventListener('click', sendMessage);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});

btnClear.addEventListener('click', () => {
  messagesEl.querySelectorAll('.msg').forEach((el) => el.remove());
  emptyState.hidden = false;
  conversationHistory = [];
});

// ── resizer ──────────────────────────────────────────────────────
const resizer  = document.getElementById('resizer');
const chatPane = document.getElementById('chat-pane');
let dragging = false, startX = 0, startW = 0;

resizer.addEventListener('mousedown', (e) => {
  dragging = true;
  startX = e.clientX;
  startW = chatPane.offsetWidth;
  resizer.classList.add('dragging');
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'col-resize';
});

document.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const delta = startX - e.clientX;
  const newW  = Math.min(600, Math.max(260, startW + delta));
  chatPane.style.width = `${newW}px`;
});

document.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  resizer.classList.remove('dragging');
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
  storeSet('chatWidth', chatPane.offsetWidth);
});

// ── painel lateral: abas, recolher e expandir ───────────────────
const paneRail    = document.getElementById('chat-rail');
const railChat    = document.getElementById('rail-chat');
const railHistory = document.getElementById('rail-history');
const btnCollapse = document.getElementById('btn-collapse');
const TABS = {
  chat:    { tab: document.getElementById('tab-chat'),    panel: document.getElementById('panel-chat') },
  history: { tab: document.getElementById('tab-history'), panel: document.getElementById('panel-history') },
};
let currentTab = 'chat';

// Preferências locais; o armazenamento pode estar indisponível
function storeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function storeSet(key, value) { try { localStorage.setItem(key, String(value)); } catch {} }

function isChatCollapsed() { return chatPane.hidden; }

function selectTab(name, focus = false) {
  if (!TABS[name]) name = 'chat';
  currentTab = name;
  for (const [key, { tab, panel }] of Object.entries(TABS)) {
    const selected = key === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  }
  storeSet('paneTab', name);
  if (name === 'chat') railChat.classList.remove('unread');
  else refreshHistory();
  if (focus) TABS[name].tab.focus();
}

function setChatCollapsed(collapsed) {
  chatPane.hidden = collapsed;
  resizer.hidden  = collapsed;
  paneRail.hidden = !collapsed;
  if (!collapsed && currentTab === 'chat') {
    railChat.classList.remove('unread');
    inputEl.focus();
  }
  storeSet('chatCollapsed', collapsed ? '1' : '0');
}

function showPane(name) {
  selectTab(name);
  setChatCollapsed(false);
}

for (const [name, { tab }] of Object.entries(TABS)) {
  tab.addEventListener('click', () => selectTab(name));
  // Setas trocam de aba, como em qualquer tablist
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    selectTab(name === 'chat' ? 'history' : 'chat', true);
  });
}

btnCollapse.addEventListener('click', () => setChatCollapsed(true));
railChat.addEventListener('click', () => showPane('chat'));
railHistory.addEventListener('click', () => showPane('history'));
window.electronAPI.onToggleChat(() => setChatCollapsed(!isChatCollapsed()));
window.electronAPI.onShowPane((name) => showPane(name));
linkSettings.addEventListener('click', (e) => e.preventDefault());

// ── histórico de versões ────────────────────────────────────────
const historyFile   = document.getElementById('history-file');
const historyList   = document.getElementById('history-list');
const onlyNamed     = document.getElementById('history-only-named');
const btnSaveVersion = document.getElementById('btn-save-version');
const versionForm   = document.getElementById('version-form');
const versionName   = document.getElementById('version-name');
const toast         = document.getElementById('history-toast');
const toastText     = document.getElementById('history-toast-text');
const toastAction   = document.getElementById('history-toast-action');

let versions = [];
let previewId = null;     // versão aberta na pré-visualização
let renamingId = null;    // versão com o campo de nome aberto
let toastTimer = null;

const DAY = 24 * 60 * 60 * 1000;
const startOfDay = (time) => new Date(time).setHours(0, 0, 0, 0);
const timeLabel = (time) => new Date(time).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function dayLabel(time) {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(time)) / DAY);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  return new Date(time).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function showToast(message, { error = false, action = null } = {}) {
  clearTimeout(toastTimer);
  toastText.textContent = message;
  toast.classList.toggle('error', error);
  toastAction.hidden = !action;
  toastAction.onclick = action ? () => { hideToast(); action(); } : null;
  toast.hidden = false;
  toastTimer = setTimeout(hideToast, action ? 12000 : 5000);
}

function hideToast() {
  clearTimeout(toastTimer);
  toast.hidden = true;
}

function versionItem(version, latest) {
  const item = el('div', 'version');
  item.setAttribute('role', 'listitem');
  if (version.id === previewId) item.classList.add('previewing');

  const top = el('div', 'version-top');
  top.append(el('span', 'version-time', timeLabel(version.time)), el('span', 'version-origin', version.title));
  if (latest) top.append(el('span', 'version-badge', 'Mais recente'));
  item.append(top);

  if (version.id === renamingId) {
    const form = el('form', 'version-form');
    const input = el('input', 'text-input');
    input.maxLength = 80;
    input.value = version.name;
    input.placeholder = 'Nome da versão';
    input.setAttribute('aria-label', 'Nome da versão');
    form.append(input, Object.assign(el('button', 'btn btn-primary', 'OK'), { type: 'submit' }));
    const close = () => { renamingId = null; renderHistory(); };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      renamingId = null;
      await window.electronAPI.historyRename(version.id, input.value);
      refreshHistory();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    item.append(form);
    setTimeout(() => { input.focus(); input.select(); });
  } else if (version.name) {
    item.append(el('div', 'version-name', version.name));
  }

  if (version.text) item.append(el('div', 'version-summary', version.text));

  const actions = el('div', 'version-actions');
  const action = (label, title, run) => {
    const btn = el('button', 'link-btn', label);
    btn.type = 'button';
    btn.title = title;
    btn.addEventListener('click', run);
    actions.append(btn);
  };
  const when = `${dayLabel(version.time).toLowerCase()} às ${timeLabel(version.time)}`;
  if (version.id === previewId) action('Fechar visualização', 'Voltar à versão atual', closePreview);
  else action('Ver', `Ver a versão de ${when} sem alterar o diagrama`, () => openPreview(version.id));
  action('Restaurar', `Voltar o diagrama para a versão de ${when}`, () => restoreVersion(version.id));
  action(version.name ? 'Renomear' : 'Nomear', 'Dar um nome a esta versão (versões nomeadas não são descartadas)',
    () => { renamingId = version.id; renderHistory(); });
  item.append(actions);
  return item;
}

function renderHistory() {
  const shown = onlyNamed.checked ? versions.filter((v) => v.name) : versions;
  historyList.replaceChildren();
  historyList.setAttribute('role', shown.length ? 'list' : 'presentation');

  if (!shown.length) {
    const empty = el('div', 'history-empty');
    empty.append(el('strong', null, versions.length ? 'Nenhuma versão nomeada' : 'Ainda não há versões'));
    empty.append(versions.length
      ? 'Use "Nomear" em uma versão, ou "Salvar versão", para marcar um ponto importante.'
      : 'As versões são registradas sozinhas enquanto você edita, quando a IA altera o diagrama e ao salvar. Daqui você pode ver e restaurar qualquer uma.');
    historyList.append(empty);
    return;
  }

  let day = null;
  for (const version of shown) {
    const label = dayLabel(version.time);
    if (label !== day) {
      day = label;
      historyList.append(el('div', 'history-day', label));
    }
    historyList.append(versionItem(version, version === versions[0]));
  }
}

async function refreshHistory() {
  const state = await window.electronAPI.historyList();
  versions = state.versions;
  historyFile.replaceChildren(el('strong', null, state.file || 'Diagrama sem título'),
    ` · ${versions.length} ${versions.length === 1 ? 'versão' : 'versões'}`);
  renderHistory();
}

async function restoreVersion(id) {
  await closePreview();
  const { error, undoId } = await window.electronAPI.historyRestore(id);
  if (error) return showToast(error, { error: true });
  showToast('Versão restaurada.', { action: undoId ? () => restoreVersion(undoId) : null });
}

async function openPreview(id) {
  const { error, xml, title } = await window.electronAPI.historyRead(id);
  if (error) return showToast(error, { error: true });
  try {
    await drawioExec(`__pm.showPreview(${JSON.stringify(xml)}, ${JSON.stringify(`Versão de ${title}`)})`);
    previewId = id;
  } catch (err) {
    showToast(`Não foi possível abrir a versão: ${err.message}`, { error: true });
  }
  renderHistory();
}

async function closePreview() {
  if (!previewId) return;
  previewId = null;
  try { await drawioExec('__pm.hidePreview()'); } catch { /* o editor recarregou: não há o que fechar */ }
  renderHistory();
}

// Botões da própria pré-visualização (dentro do draw.io)
function onPreviewAction(action) {
  if (action === 'restore' && previewId) restoreVersion(previewId);
  else closePreview();
}

// Esc fecha a pré-visualização também quando o foco está no painel (dentro do draw.io, o
// próprio editor trata a tecla), a não ser que esteja fechando um campo de nome
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !previewId || e.defaultPrevented) return;
  if (e.target instanceof HTMLInputElement) return;
  closePreview();
});

onlyNamed.addEventListener('change', renderHistory);

btnSaveVersion.addEventListener('click', () => {
  versionForm.hidden = !versionForm.hidden;
  if (!versionForm.hidden) { versionName.value = ''; versionName.focus(); }
});
versionName.addEventListener('keydown', (e) => { if (e.key === 'Escape') versionForm.hidden = true; });
versionForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  versionForm.hidden = true;
  const saved = await window.electronAPI.historySaveVersion(versionName.value);
  if (saved) showToast('Versão salva.');
  else showToast('Nada mudou desde a última versão.');
});

window.electronAPI.onHistoryChanged(() => { if (currentTab === 'history') refreshHistory(); });

// ── estado inicial do painel ────────────────────────────────────
const savedWidth = Number(storeGet('chatWidth'));
if (savedWidth >= 260 && savedWidth <= 600) chatPane.style.width = `${savedWidth}px`;
if (storeGet('paneTab') === 'history') selectTab('history');
if (storeGet('chatCollapsed') === '1') setChatCollapsed(true);
