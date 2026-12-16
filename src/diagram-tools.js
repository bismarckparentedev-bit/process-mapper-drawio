'use strict';

const { z } = require('zod');

// Ferramentas de leitura, edição pontual e exportação. As descrições e os esquemas entram no
// contexto de toda conversa (chat do app e clientes MCP), por isso são curtos, e as respostas
// também: resumo em vez de XML, caminho de arquivo em vez do texto do SVG.
// Fonte única para o chat (main.js) e para o servidor MCP (mcp-server.js).
const PAGE = z.string().optional().describe('Nome ou número da página; padrão: a aberta');

const GET_DIAGRAM = {
  name: 'get_diagram',
  title: 'Ler diagrama',
  description: 'Lê o diagrama. Padrão: resumo compacto da página, uma linha por elemento (id, tipo, rótulo, posição) ' +
    'e por conexão (origem -> destino) — o bastante para entender o diagrama e usar edit_diagram. ' +
    'format "xml" devolve o XML draw.io completo, várias vezes maior: peça só se precisar dos estilos exatos.',
  schema: {
    format: z.enum(['outline', 'xml']).default('outline'),
    page: PAGE,
  },
};

// As regras de cada operação ficam na descrição da ferramenta, não campo a campo: o esquema
// vai inteiro para o contexto do agente
const OPERATION = z.object({
  op: z.enum(['add', 'connect', 'update', 'remove']),
  id: z.string().optional(),
  label: z.string().optional(),
  style: z.string().optional(),
  like: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  parent: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

const EDIT_DIAGRAM = {
  name: 'edit_diagram',
  title: 'Editar elementos',
  description: 'Altera o diagrama por operações, sem reenviar o XML; os ids vêm de get_diagram. ' +
    'add: elemento novo (label, x, y, width, height, parent); aparência por style (estilo draw.io) ou like ' +
    '(id de quem copiar estilo e tamanho); sem os dois, tarefa padrão; sem x/y, abaixo do que existe. ' +
    'connect: from, to (label, style ou like; sem eles, segue as conexões vizinhas). ' +
    'update: id e só o que muda — label, style (mesclado ao atual), x, y, width, height, parent; em conexões, from/to. ' +
    'remove: id (leva filhos e conexões). ' +
    'id é opcional em add/connect (informe-o para usar o elemento em outra operação da mesma lista); ' +
    'label é texto simples (\\n quebra a linha); x/y são relativos ao pai. ' +
    'Tudo ou nada: se uma operação for inválida, nenhuma é aplicada.',
  schema: {
    operations: z.array(OPERATION).min(1).describe('Aplicadas na ordem'),
    page: PAGE,
  },
};

const EXPORT_SVG = {
  name: 'export_svg',
  title: 'Exportar SVG',
  description: 'Exporta a página aberta como SVG num arquivo e devolve o caminho. inline=true devolve o texto do SVG (grande).',
  schema: {
    inline: z.boolean().default(false),
  },
};

module.exports = { GET_DIAGRAM, EDIT_DIAGRAM, EXPORT_SVG };
