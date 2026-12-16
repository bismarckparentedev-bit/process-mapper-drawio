const { McpServer, createMcpHandler } = require('@modelcontextprotocol/server');
const { createMcpExpressApp } = require('@modelcontextprotocol/express');
const { toNodeHandler } = require('@modelcontextprotocol/node');
const { z } = require('zod');
const { webContents } = require('electron');
const { SYSTEM_PROMPT, DOCS_MD } = require('./constants');
const { BUILDERS, NEW_PAGE, buildDiagram } = require('./builders');
const { GET_DIAGRAM, EDIT_DIAGRAM, EXPORT_SVG } = require('./diagram-tools');

const PORT = 3456;
const VERSION = require('../package.json').version;

const INSTRUCTIONS = 'Process Mapper desenha diagramas no draw.io aberto no computador do usuário: fluxos, BPMN, UML e mapas de histórias. '
  + 'Prefira as ferramentas create_* (você descreve, o app desenha); use set_diagram para XML draw.io livre. '
  + 'Para ler, get_diagram devolve um resumo curto com os ids; para retocar, edit_diagram altera elementos por id sem reenviar o XML. '
  + 'Cada alteração vira uma versão no histórico (list_versions / restore_version). '
  + 'O recurso drawio://system-prompt traz as regras de estilo e drawio://docs a documentação.';

let drawioWebContentsId = null;

function setDrawioWebContentsId(id) {
  drawioWebContentsId = id;
}

async function drawio(js) {
  if (!drawioWebContentsId) throw new Error('draw.io ainda não está pronto.');
  const wc = webContents.fromId(drawioWebContentsId);
  if (!wc) throw new Error('draw.io WebContents não encontrado.');
  return wc.executeJavaScript(js);
}

const text = (t) => ({ content: [{ type: 'text', text: String(t ?? '') }] });

// Dicas de comportamento para o cliente decidir quando pedir confirmação
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const EDITS = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const REPLACES = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

// O servidor é sem estado: cada requisição recebe uma instância nova, montada aqui.
// host: ganchos do processo principal — histórico de versões e gravação do SVG exportado
function buildServer(host) {
  const server = new McpServer({ name: 'process-mapper', title: 'Process Mapper', version: VERSION }, { instructions: INSTRUCTIONS });

  // Ferramenta que altera o diagrama: as edições manuais pendentes viram uma versão antes,
  // e a alteração vira outra depois
  const change = (name, run) => async (input) => {
    await host.beforeChange();
    const result = await run(input);
    await host.afterChange(name);
    return text(result);
  };

  // Resultado que o processo principal devolve já em texto; "Erro: …" sinaliza falha
  const reported = (result) => ({ ...text(result), isError: String(result).startsWith('Erro:') });
  const js = (value) => JSON.stringify(value ?? null);

  // window.__pm é exposto pelo preload-drawio.js dentro do webview
  const setDiagram = (xml, newPage) =>
    drawio(`__pm.setXml(${JSON.stringify(xml)}, ${JSON.stringify(newPage || null)})`);

  // Leitura: resumo por padrão; o XML inteiro só quando o cliente pede
  server.registerTool(GET_DIAGRAM.name, {
    title: GET_DIAGRAM.title,
    description: GET_DIAGRAM.description,
    inputSchema: z.object(GET_DIAGRAM.schema),
    annotations: READ_ONLY,
  }, async ({ format, page }) => text(await drawio(`__pm.${format === 'xml' ? 'getXml' : 'getOutline'}(${js(page)})`)));

  // Retoques por id, sem o cliente ler e reenviar o XML
  server.registerTool(EDIT_DIAGRAM.name, {
    title: EDIT_DIAGRAM.title,
    description: EDIT_DIAGRAM.description,
    inputSchema: z.object(EDIT_DIAGRAM.schema),
    annotations: EDITS,
  }, change(EDIT_DIAGRAM.name, ({ operations, page }) => drawio(`__pm.edit(${js(operations)}, ${js(page)})`)));

  server.registerTool('set_diagram', {
    title: 'Carregar diagrama (XML)',
    description: 'Carrega um diagrama completo a partir de XML draw.io. Use para criar ou substituir o diagrama inteiro.',
    inputSchema: z.object({ xml: z.string().describe('XML draw.io completo (mxGraphModel ou mxfile)'), new_page: NEW_PAGE }),
    annotations: REPLACES,
  }, change('set_diagram', ({ xml, new_page }) => setDiagram(xml, new_page)));

  // Casos de uso, classes, BPMN e mapa de histórias: o cliente descreve, o app desenha
  for (const tool of BUILDERS) {
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: z.object(tool.schema),
      annotations: REPLACES,
    }, change(tool.name, (input) => {
      const { xml, newPage } = buildDiagram(tool.name, input);
      return setDiagram(xml, newPage);
    }));
  }

  server.registerTool('clear_diagram', {
    title: 'Limpar diagrama',
    description: 'Limpa todo o conteúdo do diagrama.',
    inputSchema: z.object({}),
    annotations: REPLACES,
  }, change('clear_diagram', () => drawio('__pm.clear()')));

  server.registerTool(EXPORT_SVG.name, {
    title: EXPORT_SVG.title,
    description: EXPORT_SVG.description,
    inputSchema: z.object(EXPORT_SVG.schema),
    annotations: READ_ONLY,
  }, async ({ inline }) => reported(await host.exportSvg(inline)));

  server.registerTool('apply_layout', {
    title: 'Organizar automaticamente',
    description: 'Aplica layout automático ao diagrama para organizar os elementos visualmente.',
    inputSchema: z.object({
      type: z.enum(['hierarchical', 'tree', 'organic', 'circle']).default('hierarchical')
        .describe('hierarchical (fluxos com decisões e retornos), tree (árvore), organic (força), circle (circular)'),
    }),
    annotations: EDITS,
  }, change('apply_layout', ({ type }) => drawio(`__pm.layout(${JSON.stringify(type)})`)));

  server.registerTool('apply_style', {
    title: 'Aplicar estilo padrão',
    description: 'Aplica a paleta padrão do app ao diagrama existente: cores mapeadas pelo matiz, fonte Noto Sans e conectores cinza. Pode ser desfeito com Ctrl+Z (com scope "all", página por página).',
    inputSchema: z.object({
      scope: z.enum(['page', 'all']).default('page')
        .describe('page (página atual) ou all (todas as páginas)'),
    }),
    annotations: EDITS,
  }, change('apply_style', ({ scope }) => drawio(`__pm.restyle(${JSON.stringify(scope)})`)));

  // ── histórico de versões ───────────────────────────────────────
  server.registerTool('list_versions', {
    title: 'Listar versões',
    description: 'Lista o histórico de versões do diagrama atual, da mais recente para a mais antiga: id, data, origem (edição manual, IA, salvar, restauração…) e resumo do que mudou.',
    inputSchema: z.object({
      limit: z.number().int().min(1).max(100).default(20).describe('Quantas versões listar'),
    }),
    annotations: READ_ONLY,
  }, async ({ limit }) => text(await host.listVersions(limit)));

  server.registerTool('restore_version', {
    title: 'Restaurar versão',
    description: 'Volta o diagrama para uma versão do histórico (id vindo de list_versions). O estado atual é guardado antes como outra versão, então a restauração pode ser desfeita.',
    inputSchema: z.object({ version_id: z.string().describe('id da versão, como devolvido por list_versions') }),
    annotations: REPLACES,
  }, async ({ version_id }) => reported(await host.restoreVersion(version_id)));

  // ── recursos ───────────────────────────────────────────────────
  server.registerResource('system-prompt', 'drawio://system-prompt', {
    title: 'Regras de estilo dos diagramas',
    description: 'Prompt de sistema usado pelo assistente do app: como montar XML draw.io no padrão do Process Mapper.',
    mimeType: 'text/plain',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: SYSTEM_PROMPT }] }));

  server.registerResource('docs', 'drawio://docs', {
    title: 'Documentação do Process Mapper',
    description: 'Como conectar clientes MCP e o que cada ferramenta faz.',
    mimeType: 'text/markdown',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: DOCS_MD }] }));

  return server;
}

const NO_HOST = {
  beforeChange: async () => {},
  afterChange: async () => {},
  listVersions: async () => 'Histórico indisponível.',
  restoreVersion: async () => 'Erro: histórico indisponível.',
  exportSvg: async () => 'Erro: exportação indisponível.',
};

function startMcpHttpServer(host = NO_HOST) {
  // Protocolo MCP 2026-07-28 (sem sessão, uma requisição por vez). Clientes da era 2025
  // (initialize + sessão) continuam atendidos, também sem estado, pelo mesmo endereço.
  const handler = createMcpHandler(() => buildServer({ ...NO_HOST, ...host }), {
    onerror: (err) => console.error('[MCP]', err.message),
  });
  const mcp = toNodeHandler(handler);

  // Express com proteção contra DNS rebinding: só Host/Origin locais
  const app = createMcpExpressApp({ host: '127.0.0.1', jsonLimit: '10mb' });

  // express.json() já consumiu o stream, então o body precisa ser repassado
  app.all('/mcp', (req, res) => void mcp(req, res, req.body));

  app.get('/health', (_, res) => res.json({ status: 'ok', port: PORT }));

  const httpServer = app.listen(PORT, '127.0.0.1', () => {
    console.log(`[MCP] Servidor HTTP rodando em http://127.0.0.1:${PORT}/mcp`);
  });

  return httpServer;
}

module.exports = { startMcpHttpServer, setDrawioWebContentsId, PORT };
