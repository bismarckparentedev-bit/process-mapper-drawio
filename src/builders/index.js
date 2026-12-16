'use strict';

const { z } = require('zod');

// Ferramentas que montam um diagrama inteiro a partir de uma descrição estruturada: a IA
// informa os elementos e as relações; posições, formas e cores saem daqui.
// Fonte única para o chat (main.js) e para o servidor MCP (mcp-server.js).
const NEW_PAGE = z.string().optional().describe(
  'Nome de uma página nova para receber o diagrama. Sem isso, o diagrama substitui o conteúdo da página atual');

const BUILDERS = [
  {
    name: 'create_use_case_diagram',
    title: 'Criar diagrama de casos de uso',
    description: 'Cria um diagrama de casos de uso UML: atores, fronteira do sistema, casos de uso e as relações ' +
      'de associação, «include», «extend» e generalização. O layout é automático.',
    ...require('./use-case'),
  },
  {
    name: 'create_class_diagram',
    title: 'Criar diagrama de classes',
    description: 'Cria um diagrama de classes UML: classes com atributos e operações, e relações de associação ' +
      '(com multiplicidades), agregação, composição, herança, realização e dependência. O layout é automático.',
    ...require('./class-diagram'),
  },
  {
    name: 'create_bpmn_diagram',
    title: 'Criar diagrama BPMN',
    description: 'Cria um diagrama de processo em BPMN 2.0: piscinas, raias, eventos, tarefas, desvios (gateways), ' +
      'fluxos de sequência e fluxos de mensagem. O layout é automático, da esquerda para a direita.',
    ...require('./bpmn'),
  },
  {
    name: 'create_story_map',
    title: 'Criar mapa de histórias',
    description: 'Cria um mapa de histórias de usuário (user story mapping): atividades na espinha dorsal, passos ' +
      'de cada atividade e, abaixo, as histórias de usuário agrupadas por release.',
    ...require('./story-map'),
  },
].map((tool) => ({ ...tool, schema: { ...tool.schema, new_page: NEW_PAGE } }));

const byName = new Map(BUILDERS.map((tool) => [tool.name, tool]));
const isBuilder = (name) => byName.has(name);

// Valida a especificação e devolve o XML (mxGraphModel). Lança Error com mensagem legível
// para a IA corrigir a chamada.
function buildDiagram(name, input) {
  const tool = byName.get(name);
  const parsed = z.object(tool.schema).safeParse(input);
  if (!parsed.success) throw new Error(`Especificação inválida:\n${z.prettifyError(parsed.error)}`);
  const { new_page: newPage, ...spec } = parsed.data;
  return { xml: tool.build(spec), newPage };
}

// Parâmetros em JSON Schema, para as APIs de IA
const jsonSchema = (tool) => {
  const { $schema, ...schema } = z.toJSONSchema(z.object(tool.schema), { io: 'input' });
  return schema;
};

module.exports = { BUILDERS, NEW_PAGE, isBuilder, buildDiagram, jsonSchema };
