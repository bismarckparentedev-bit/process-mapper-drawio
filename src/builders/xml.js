'use strict';

const { FONT, TEXT_COLOR, EDGE_COLOR, CANVAS_COLOR, PALETTE } = require('../palette');

// Cores da paleta pelo nome: COLOR.Amarelo, COLOR.Azul…
const COLOR = Object.fromEntries(PALETTE.map((p) => [p.name, p]));

const fill = (color) => `fillColor=${color.fill};strokeColor=${color.stroke};`;
const font = (size = 14) => `fontFamily=${FONT};fontSize=${size};fontColor=${TEXT_COLOR};`;
const LINE = `strokeColor=${EDGE_COLOR};strokeWidth=1.5;`;
// Rótulo de conector com o fundo do quadro, para a linha não atravessar o texto
const LABEL_BG = `labelBackgroundColor=${CANVAS_COLOR};`;

// Texto puro → HTML do rótulo (as formas usam html=1)
function html(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
}

function attr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Quebra em linhas de até `max` caracteres. Rótulos fora da forma (eventos, desvios,
// conectores) não quebram sozinhos no draw.io.
function wrap(text, max) {
  const lines = [];
  for (const paragraph of String(text ?? '').split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > max) { lines.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

const lineCount = (text, max) => wrap(text, max).split('\n').length;
const num = (n) => String(Math.round(n * 10) / 10);

class Diagram {
  constructor() {
    this.cells = [];
    this.lastId = 1;      // 0 e 1 são a raiz e a camada padrão
  }

  nextId() { return String(++this.lastId); }

  // value já em HTML (use html() para texto vindo de fora)
  vertex(value, style, x, y, w, h, parent = '1') {
    const id = this.nextId();
    this.cells.push(
      `<mxCell id="${id}" value="${attr(value)}" style="${attr(style)}" vertex="1" parent="${parent}">` +
      `<mxGeometry x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" as="geometry"/></mxCell>`);
    return id;
  }

  // points: cantos do conector, relativos ao pai. labelX: posição do rótulo ao longo do
  // conector, de -1 (origem) a 1 (destino). labelOffset: deslocamento [dx, dy] do rótulo.
  edge(value, style, source, target, { parent = '1', points = [], labelX = null, labelOffset = null } = {}) {
    const id = this.nextId();
    const array = points.length
      ? `<Array as="points">${points.map(([x, y]) => `<mxPoint x="${num(x)}" y="${num(y)}"/>`).join('')}</Array>`
      : '';
    const x = labelX == null ? '' : ` x="${num(labelX)}"`;
    const offset = labelOffset ? `<mxPoint x="${num(labelOffset[0])}" y="${num(labelOffset[1])}" as="offset"/>` : '';
    this.cells.push(
      `<mxCell id="${id}" value="${attr(value)}" style="${attr(style)}" edge="1" parent="${parent}" source="${source}" target="${target}">` +
      `<mxGeometry${x} relative="1" as="geometry">${array}${offset}</mxGeometry></mxCell>`);
    return id;
  }

  // Rótulo preso a uma ponta do conector (multiplicidades); position: -1 origem, 1 destino
  edgeLabel(edgeId, value, position, style) {
    const id = this.nextId();
    this.cells.push(
      `<mxCell id="${id}" value="${attr(value)}" style="${attr(style)}" vertex="1" connectable="0" parent="${edgeId}">` +
      `<mxGeometry x="${num(position)}" relative="1" as="geometry"><mxPoint as="offset"/></mxGeometry></mxCell>`);
    return id;
  }

  // Linha solta, sem formas nas pontas
  line(style, x1, y1, x2, y2, parent = '1') {
    const id = this.nextId();
    this.cells.push(
      `<mxCell id="${id}" style="${attr(style)}" edge="1" parent="${parent}"><mxGeometry relative="1" as="geometry">` +
      `<mxPoint x="${num(x1)}" y="${num(y1)}" as="sourcePoint"/><mxPoint x="${num(x2)}" y="${num(y2)}" as="targetPoint"/>` +
      `</mxGeometry></mxCell>`);
    return id;
  }

  toXml() {
    return `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${this.cells.join('')}</root></mxGraphModel>`;
  }
}

// Índice id → item; ids repetidos são erro de especificação
function indexById(items, what) {
  const map = new Map();
  for (const item of items) {
    if (map.has(item.id)) throw new Error(`${what} com id repetido: "${item.id}".`);
    map.set(item.id, item);
  }
  return map;
}

module.exports = { Diagram, COLOR, LINE, LABEL_BG, fill, font, html, wrap, lineCount, indexById };
