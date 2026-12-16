'use strict';

// Paleta padrão dos diagramas. Fonte única para o draw.io (estilo das formas novas e
// o comando "Aplicar estilo padrão") e para as instruções da IA/MCP.
const FONT       = 'Noto Sans';
const TEXT_COLOR = '#1A1B1E';
const EDGE_COLOR = '#7C7F8A';
const CANVAS_COLOR = 'light-dark(#F2F2F2, #121212)';   // fundo do quadro (tema claro, escuro)

const PALETTE = [
  { name: 'Amarelo',  fill: '#FFF9B1', stroke: '#D4AF1F', use: 'tarefas e atividades (padrão)' },
  { name: 'Laranja',  fill: '#FFE3C7', stroke: '#F08A24', use: 'decisões' },
  { name: 'Verde',    fill: '#DDF4C6', stroke: '#6BAA2C', use: 'início e resultados positivos' },
  { name: 'Vermelho', fill: '#FFD5DB', stroke: '#E0445A', use: 'fim, erros e alertas' },
  { name: 'Azul',     fill: '#D9E8FF', stroke: '#4A7FE0', use: 'sistemas e automações' },
  { name: 'Ciano',    fill: '#D3F3F1', stroke: '#2FAFA6', use: 'dados e integrações' },
  { name: 'Violeta',  fill: '#EADCF5', stroke: '#9A62C4', use: 'pessoas, papéis e aprovações' },
  { name: 'Cinza',    fill: '#F1F2F5', stroke: '#9EA3B0', use: 'raias, contêineres e notas' },
];

// Aplicado pelo draw.io às formas e conectores novos (defaultVertexStyle/defaultEdgeStyle)
const DEFAULT_VERTEX_STYLE = {
  rounded: '1', fillColor: PALETTE[0].fill, strokeColor: PALETTE[0].stroke,
  fontFamily: FONT, fontSize: '14', fontColor: TEXT_COLOR,
};

const DEFAULT_EDGE_STYLE = {
  edgeStyle: 'orthogonalEdgeStyle', rounded: '1', jettySize: 'auto', orthogonalLoop: '1',
  strokeColor: EDGE_COLOR, strokeWidth: '1.5', endArrow: 'classic', endFill: '1',
  fontFamily: FONT, fontSize: '12', fontColor: TEXT_COLOR,
};

module.exports = { FONT, TEXT_COLOR, EDGE_COLOR, CANVAS_COLOR, PALETTE, DEFAULT_VERTEX_STYLE, DEFAULT_EDGE_STYLE };
