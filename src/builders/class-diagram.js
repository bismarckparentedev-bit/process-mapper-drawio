'use strict';

const { z } = require('zod');
const { Diagram, COLOR, LINE, LABEL_BG, fill, font, html, wrap, indexById } = require('./xml');
const { layeredLayout } = require('./layers');

const schema = {
  classes: z.array(z.object({
    id: z.string(),
    name: z.string(),
    stereotype: z.string().optional().describe('Opcional: interface, abstract, enumeration…'),
    attributes: z.array(z.string()).default([]).describe('Uma linha por atributo, ex.: "- nome: String"'),
    methods: z.array(z.string()).default([]).describe('Uma linha por operação, ex.: "+ calcularReputacao(): float"'),
  })).min(1),
  relations: z.array(z.object({
    from: z.string().describe('id da classe de origem'),
    to: z.string().describe('id da classe de destino'),
    type: z.enum(['association', 'directed', 'aggregation', 'composition', 'inheritance', 'realization', 'dependency'])
      .default('association').describe(
        'association: linha simples. directed: associação navegável, seta em to. ' +
        'aggregation/composition: from = todo (losango), to = parte. ' +
        'inheritance: from = subclasse, to = superclasse. realization: from = classe, to = interface. ' +
        'dependency: from depende de to (tracejada)'),
    label: z.string().optional().describe('Nome da associação, ex.: "avalia"'),
    from_mult: z.string().optional().describe('Multiplicidade na ponta from, ex.: "1", "0..*"'),
    to_mult: z.string().optional().describe('Multiplicidade na ponta to'),
  })).default([]),
};

const ROW_H = 24, DIVIDER_H = 8, HEADER_H = 30, STEREOTYPE_H = 16;
const MIN_W = 160, MAX_W = 340, CHAR_W = 7.4;
const H_GAP = 80, V_GAP = 90;
const PASS_W = -40;                       // linha que atravessa uma camada: 60 de folga até as classes
const PORT_PITCH = 36, PORT_MARGIN = 20;  // pontos de ligação ao longo da borda da classe
const TRACK_PITCH = 24, TRACK_MARGIN = 36;
const NEAR = 16;                          // verticais mais próximas que isso se confundem
const LABEL_CHARS = 16, LABEL_CHAR_W = 6.6;

const STYLE = {
  class: (startSize, italic) =>
    `swimlane;fontStyle=${italic ? 3 : 1};align=center;verticalAlign=top;childLayout=stackLayout;horizontal=1;startSize=${startSize};` +
    `horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;whiteSpace=wrap;html=1;` +
    `swimlaneFillColor=#FFFFFF;${fill(COLOR.Azul)}${font(14)}`,
  member: `text;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=6;spacingRight=6;overflow=hidden;` +
    `rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;whiteSpace=wrap;html=1;${font(13)}`,
  divider: 'line;strokeWidth=1;fillColor=none;align=left;verticalAlign=middle;spacingTop=-1;spacingLeft=3;spacingRight=3;' +
    'rotatable=0;labelPosition=right;points=[];portConstraint=eastwest;strokeColor=inherit;',
  multiplicity: (align, vertical) =>
    `edgeLabel;resizable=0;html=1;align=${align};verticalAlign=${vertical};labelBackgroundColor=none;spacing=6;${font(12)}`,
};

const EDGE = `edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;jumpStyle=arc;jumpSize=8;${LABEL_BG}${LINE}${font(12)}`;
const ARROWS = {
  association: 'endArrow=none;',
  directed:    'endArrow=open;endSize=10;',
  aggregation: 'startArrow=diamondThin;startSize=18;startFill=0;endArrow=none;',
  composition: 'startArrow=diamondThin;startSize=18;startFill=1;endArrow=none;',
  inheritance: 'endArrow=block;endSize=14;endFill=0;',
  realization: 'endArrow=block;endSize=14;endFill=0;dashed=1;',
  dependency:  'endArrow=open;endSize=10;dashed=1;',
};

// A classe geral (ou o todo) fica na camada de cima
const isUpward = (type) => type === 'inheritance' || type === 'realization';

function measure(c) {
  const longest = Math.max(c.name.length + 2, (c.stereotype || '').length + 4, ...c.attributes.map((a) => a.length), ...c.methods.map((m) => m.length));
  const header = HEADER_H + (c.stereotype ? STEREOTYPE_H : 0);
  const body = c.attributes.length * ROW_H + (c.methods.length ? DIVIDER_H + c.methods.length * ROW_H : 0);
  return {
    w: Math.round(Math.min(MAX_W, Math.max(MIN_W, longest * CHAR_W + 24))),
    header,
    h: header + Math.max(body, 16),
  };
}

// Distribui em trilhas os trechos horizontais de um corredor entre duas camadas. Cada trecho
// desce em x1 até a trilha, anda por ela e desce de novo em x2. Define run.track (0 = a de
// cima) e devolve quantas trilhas o corredor precisa.
function assignTracks(runs) {
  const lo = (r) => Math.min(r.x1, r.x2), hi = (r) => Math.max(r.x1, r.x2);
  const within = (x, r) => x > lo(r) && x < hi(r);
  // Cruzamentos entre dois trechos quando `a` fica na trilha de cima
  const crossings = (a, b) => (within(b.x1, a) ? 1 : 0) + (within(a.x2, b) ? 1 : 0);
  // A descida de `a` até a trilha e a de `b` depois dela caem na mesma vertical: `a` tem de ficar acima
  const mustPrecede = (a, b) => Math.abs(a.x1 - b.x2) < NEAR;
  const touch = (a, b) => lo(a) <= hi(b) + NEAR && lo(b) <= hi(a) + NEAR;

  const rest = new Set(runs);
  const placed = [];
  while (rest.size) {
    const others = (r) => [...rest].filter((o) => o !== r);
    let free = [...rest].filter((r) => !others(r).some((o) => mustPrecede(o, r)));
    if (!free.length) free = [...rest];
    const cost = (r) => others(r).reduce((sum, o) => sum + crossings(r, o) - crossings(o, r), 0);
    const next = free.reduce((best, r) => (cost(r) < cost(best) ? r : best));
    rest.delete(next);
    next.track = 1 + Math.max(-1, ...placed.filter((p) => touch(p, next)).map((p) => p.track));
    placed.push(next);
  }
  return 1 + Math.max(-1, ...runs.map((r) => r.track));
}

// Posição do nome da relação ao longo da linha, de -1 (origem) a 1 (destino): no meio do maior
// trecho horizontal em que o texto cabe; sem um, no meio do maior trecho vertical.
function labelPosition(path, width) {
  const segments = [];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const [x1, y1] = path[i - 1], [x2, y2] = path[i];
    const length = Math.abs(x2 - x1) + Math.abs(y2 - y1);
    segments.push({ start: total, length, horizontal: y1 === y2 });
    total += length;
  }
  const roomy = segments.filter((s) => s.horizontal && s.length >= width + 16);
  const best = (roomy.length ? roomy : segments.filter((s) => !s.horizontal))
    .reduce((a, b) => (b.length > a.length ? b : a));
  return 2 * (best.start + best.length / 2) / total - 1;
}

function build({ classes, relations }) {
  const byId = indexById(classes, 'Classe');
  for (const r of relations) {
    for (const id of [r.from, r.to]) if (!byId.has(id)) throw new Error(`A relação cita a classe "${id}", que não existe.`);
  }

  // ── camadas e posição horizontal. Relação de uma classe com ela mesma fica fora: o draw.io faz o laço
  const size = new Map(classes.map((c) => [c.id, measure(c)]));
  const linked = relations.filter((r) => r.from !== r.to);
  const layout = layeredLayout(
    classes.map((c) => ({ id: c.id, w: size.get(c.id).w })),
    linked.map((r) => (isUpward(r.type) ? { from: r.to, to: r.from } : { from: r.from, to: r.to })),
    { gap: H_GAP, passWidth: PASS_W, portPitch: PORT_PITCH, portMargin: PORT_MARGIN, lineGap: NEAR });

  const box = new Map(classes.map((c) => {
    const { w, h } = size.get(c.id);
    return [c.id, { x: layout.x.get(c.id) - w / 2, w, h, row: layout.rank.get(c.id) }];
  }));

  // ── rotas, de cima para baixo: a linha sai por baixo da classe de cima, atravessa as camadas
  // do meio e entra por cima da classe de baixo. Onde muda de vertical, o desvio horizontal
  // fica no corredor entre as duas camadas, numa trilha só dele
  const corridors = Array.from({ length: layout.rows - 1 }, () => []);
  const routed = new Map();
  linked.forEach((relation, i) => {
    const stops = layout.paths[i];
    const route = { xs: stops.map((s) => s.x), top: stops[0].id, bottom: stops[stops.length - 1].id, runs: [] };
    if (stops[0].rank >= stops[stops.length - 1].rank) return;
    for (let k = 1; k < stops.length; k++) {
      const run = { x1: stops[k - 1].x, x2: stops[k].x, corridor: stops[k - 1].rank, track: null };
      if (run.x1 !== run.x2) { route.runs.push(run); corridors[run.corridor].push(run); }
    }
    routed.set(relation, route);
  });

  const rowHeight = Array(layout.rows).fill(0);
  for (const b of box.values()) rowHeight[b.row] = Math.max(rowHeight[b.row], b.h);
  const rowTop = [0], trackY = [];
  corridors.forEach((runs, row) => {
    const tracks = assignTracks(runs);
    const height = Math.max(V_GAP, 2 * TRACK_MARGIN + (tracks - 1) * TRACK_PITCH);
    const middle = rowTop[row] + rowHeight[row] + height / 2;
    trackY.push((track) => middle + (track - (tracks - 1) / 2) * TRACK_PITCH);
    rowTop.push(rowTop[row] + rowHeight[row] + height);
  });

  // ── desenho
  const d = new Diagram();
  const cell = new Map();
  for (const c of classes) {
    const { header } = size.get(c.id);
    const { x, w, h, row } = box.get(c.id);
    const title = c.stereotype
      ? `<span style="font-weight:normal;font-style:normal;">${html(`«${c.stereotype}»`)}</span><br>${html(c.name)}`
      : html(c.name);
    const abstract = /^abstract/i.test(c.stereotype || '');
    const id = d.vertex(title, STYLE.class(header, abstract), x, rowTop[row], w, h);
    cell.set(c.id, id);

    let y = header;
    for (const attribute of c.attributes) { d.vertex(html(attribute), STYLE.member, 0, y, w, ROW_H, id); y += ROW_H; }
    if (c.methods.length) { d.vertex('', STYLE.divider, 0, y, w, DIVIDER_H, id); y += DIVIDER_H; }
    for (const method of c.methods) { d.vertex(html(method), STYLE.member, 0, y, w, ROW_H, id); y += ROW_H; }
  }

  for (const r of relations) {
    const label = r.label ? wrap(r.label, LABEL_CHARS) : '';
    const route = routed.get(r);
    let style = EDGE + ARROWS[r.type];
    const geometry = {};

    if (route) {
      const { xs, runs } = route;
      const top = box.get(route.top), bottom = box.get(route.bottom);
      const corners = runs.flatMap((run) => {
        const y = trackY[run.corridor](run.track);
        return [[run.x1, y], [run.x2, y]];
      });
      const down = route.top === r.from;
      if (!down) corners.reverse();
      const across = (b, x) => (x - b.x) / b.w;
      const above = [across(top, xs[0]), 1], below = [across(bottom, xs[xs.length - 1]), 0];
      const [exit, entry] = down ? [above, below] : [below, above];
      style += `exitX=${exit[0]};exitY=${exit[1]};exitDx=0;exitDy=0;entryX=${entry[0]};entryY=${entry[1]};entryDx=0;entryDy=0;`;
      geometry.points = corners;

      if (label) {
        const start = [xs[0], rowTop[top.row] + top.h], end = [xs[xs.length - 1], rowTop[bottom.row]];
        const width = Math.max(...label.split('\n').map((line) => line.length)) * LABEL_CHAR_W;
        geometry.labelX = labelPosition(down ? [start, ...corners, end] : [end, ...corners, start], width);
      }
    }

    const edge = d.edge(html(label), style, cell.get(r.from), cell.get(r.to), geometry);
    // A multiplicidade fica do lado de fora da classe: abaixo de quem está em cima, acima de quem está embaixo
    const fromRank = layout.rank.get(r.from), toRank = layout.rank.get(r.to);
    const side = (mine, other) => (mine < other ? 'top' : 'bottom');
    if (r.from_mult) d.edgeLabel(edge, html(r.from_mult), -1, STYLE.multiplicity('left', side(fromRank, toRank)));
    if (r.to_mult) d.edgeLabel(edge, html(r.to_mult), 1, STYLE.multiplicity(fromRank === toRank ? 'right' : 'left', side(toRank, fromRank)));
  }

  return d.toXml();
}

module.exports = { schema, build };
