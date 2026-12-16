'use strict';

const { z } = require('zod');
const { Diagram, COLOR, LINE, LABEL_BG, fill, font, html, wrap, lineCount, indexById } = require('./xml');

const schema = {
  system: z.string().describe('Nome do sistema; vira o título da fronteira que envolve os casos de uso'),
  actors: z.array(z.object({
    id: z.string(),
    name: z.string(),
    side: z.enum(['left', 'right']).default('left')
      .describe('Lado da fronteira. left: atores principais; right: atores secundários, como sistemas externos'),
  })).describe('Atores (pessoas, papéis ou sistemas externos), desenhados fora da fronteira'),
  use_cases: z.array(z.object({
    id: z.string(),
    name: z.string().describe('Verbo no infinitivo + complemento, ex.: "Solicitar matrícula"'),
  })).min(1),
  relations: z.array(z.object({
    from: z.string().describe('id de origem'),
    to: z.string().describe('id de destino (para onde a seta aponta)'),
    type: z.enum(['association', 'include', 'extend', 'generalization']).default('association').describe(
      'association: ator — caso de uso (linha sem seta). ' +
      'include: from = caso base, to = caso incluído (sempre executado). ' +
      'extend: from = caso que estende (opcional/condicional), to = caso base. ' +
      'generalization: from = específico, to = geral (entre atores ou entre casos de uso)'),
  })).default([]),
};

const UC_W = 160, UC_H = 70;
const COL_PITCH = 290, ROW_PITCH = 104;
const PAD = 40, TITLE_H = 40;
const ACTOR_W = 30, ACTOR_H = 60, ACTOR_PITCH = 150, ACTOR_GAP = 110;
const ACTOR_NAME_CHARS = 16, ACTOR_NAME_LINE_H = 16;

const STYLE = {
  system: `rounded=0;whiteSpace=wrap;html=1;verticalAlign=top;fontStyle=1;spacingTop=8;fillColor=none;strokeColor=${COLOR.Cinza.stroke};strokeWidth=1.5;container=1;collapsible=0;recursiveResize=0;${font(15)}`,
  useCase: `ellipse;whiteSpace=wrap;html=1;${fill(COLOR.Amarelo)}${font(13)}`,
  actor: `shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;${fill(COLOR.Violeta)}${font(13)}`,
  association: `endArrow=none;html=1;${LINE}`,
  dependency: `endArrow=open;endSize=10;dashed=1;html=1;${LABEL_BG}${LINE}${font(11)}`,
  generalization: `endArrow=block;endSize=14;endFill=0;html=1;${LINE}`,
};

// Menor distância (em relações) de cada caso de uso até algum dos casos de partida.
// Os casos em `ends` são alcançados, mas o caminho não continua por eles.
function distances(sources, neighbors, ends = new Set()) {
  const dist = new Map([...sources].map((id) => [id, 0]));
  const queue = [...sources];
  while (queue.length) {
    const id = queue.shift();
    if (ends.has(id)) continue;
    for (const next of neighbors.get(id)) {
      if (!dist.has(next)) { dist.set(next, dist.get(id) + 1); queue.push(next); }
    }
  }
  return dist;
}

// Distribui itens em um eixo perto da posição desejada de cada um, respeitando o passo mínimo
function spread(items, desired, pitch) {
  const known = items.filter((i) => desired.get(i) != null).sort((a, b) => desired.get(a) - desired.get(b));
  const rest = items.filter((i) => desired.get(i) == null);
  const pos = new Map();
  let last = -Infinity;
  for (const item of known) {
    last = Math.max(desired.get(item), last + pitch);
    pos.set(item, last);
  }
  // O arrasto para baixo é devolvido pela metade, para o grupo ficar centrado no desejado
  if (known.length) {
    const drift = known.reduce((sum, i) => sum + pos.get(i) - desired.get(i), 0) / known.length;
    for (const item of known) pos.set(item, pos.get(item) - drift);
    last -= drift;
  }
  for (const item of rest) {
    last = Number.isFinite(last) ? last + pitch : 0;
    pos.set(item, last);
  }
  return pos;
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

function build({ system, actors, use_cases: useCases, relations }) {
  const actorById = indexById(actors, 'Ator');
  const ucById = indexById(useCases, 'Caso de uso');
  for (const id of actorById.keys()) {
    if (ucById.has(id)) throw new Error(`O id "${id}" está em um ator e em um caso de uso; use ids diferentes.`);
  }

  const associations = [];   // ator — caso de uso
  const links = [];          // entre casos de uso
  const actorLinks = [];     // generalização entre atores
  for (const r of relations) {
    for (const id of [r.from, r.to]) {
      if (!actorById.has(id) && !ucById.has(id)) throw new Error(`A relação cita "${id}", que não é ator nem caso de uso.`);
    }
    if (r.from === r.to) throw new Error(`Relação de "${r.from}" com ele mesmo.`);
    const fromActor = actorById.has(r.from), toActor = actorById.has(r.to);
    if (fromActor && toActor) {
      if (r.type !== 'generalization') throw new Error(`Entre atores ("${r.from}" e "${r.to}") só existe generalization.`);
      actorLinks.push(r);
    } else if (!fromActor && !toActor) {
      if (r.type === 'association') throw new Error(`Casos de uso ("${r.from}" e "${r.to}") se relacionam por include, extend ou generalization, não por association.`);
      links.push(r);
    } else {
      if (r.type !== 'association') throw new Error(`Ator e caso de uso ("${r.from}" e "${r.to}") se ligam por association, não por ${r.type}.`);
      associations.push({ actor: fromActor ? r.from : r.to, useCase: fromActor ? r.to : r.from });
    }
  }

  // ── colunas: casos ligados a atores da esquerda primeiro; os que dependem deles à direita;
  //    casos só de atores da direita na última coluna, e o que só se liga a eles logo antes
  const neighbors = new Map(useCases.map((u) => [u.id, []]));
  for (const l of links) { neighbors.get(l.from).push(l.to); neighbors.get(l.to).push(l.from); }

  const leftPrimary = new Set(), rightPrimary = new Set();
  for (const a of associations) (actorById.get(a.actor).side === 'right' ? rightPrimary : leftPrimary).add(a.useCase);
  for (const id of leftPrimary) rightPrimary.delete(id);

  const fromLeft = distances(leftPrimary, neighbors, rightPrimary);
  const fromRight = distances(rightPrimary, neighbors);
  const reach = useCases.filter((u) => fromLeft.has(u.id) && !rightPrimary.has(u.id)).map((u) => fromLeft.get(u.id));
  let lastCol;
  if (!rightPrimary.size) lastCol = Math.max(0, ...reach);
  else if (!reach.length) lastCol = Math.max(0, ...fromRight.values());
  else lastCol = Math.max(...reach) + 1;

  const col = new Map();
  for (const u of useCases) {
    if (rightPrimary.has(u.id)) col.set(u.id, lastCol);
    else if (fromLeft.has(u.id)) col.set(u.id, fromLeft.get(u.id));
    else if (fromRight.has(u.id)) col.set(u.id, Math.max(0, lastCol - fromRight.get(u.id)));
    else col.set(u.id, 0);
  }

  // ── linhas: a primeira coluna segue a ordem dos atores; as outras ficam na altura dos
  //    casos a que estão ligadas
  const actorOrder = new Map(actors.map((a, i) => [a.id, i]));
  const firstActor = new Map();
  for (const a of associations) {
    firstActor.set(a.useCase, Math.min(firstActor.get(a.useCase) ?? Infinity, actorOrder.get(a.actor)));
  }

  const y = new Map();   // topo de cada caso de uso, relativo à área interna da fronteira
  for (let c = 0; c <= lastCol; c++) {
    const ids = useCases.filter((u) => col.get(u.id) === c).map((u) => u.id);
    let desired = new Map(ids.map((id) => [id, mean(neighbors.get(id).filter((n) => y.has(n)).map((n) => y.get(n)))]));
    if (ids.every((id) => desired.get(id) == null)) {
      const sorted = [...ids].sort((a, b) => (firstActor.get(a) ?? Infinity) - (firstActor.get(b) ?? Infinity));
      desired = new Map(sorted.map((id, i) => [id, i * ROW_PITCH]));
    }
    for (const [id, pos] of spread(ids, desired, ROW_PITCH)) y.set(id, pos);
  }
  const top = Math.min(...y.values());
  for (const [id, pos] of y) y.set(id, pos - top);
  const contentH = Math.max(...y.values()) + UC_H;

  // ── atores na altura média dos casos de uso que usam
  const actorY = {};
  for (const side of ['left', 'right']) {
    const ids = actors.filter((a) => a.side === side).map((a) => a.id);
    const desired = new Map(ids.map((id) => [id,
      mean(associations.filter((a) => a.actor === id).map((a) => y.get(a.useCase) + UC_H / 2 - ACTOR_H / 2))]));
    actorY[side] = spread(ids, desired, ACTOR_PITCH);
  }
  const actorTop = Math.min(0, ...actorY.left.values(), ...actorY.right.values());

  // ── geometria absoluta
  const hasLeft = actors.some((a) => a.side === 'left');
  const box = {
    x: hasLeft ? ACTOR_GAP + ACTOR_W : 0,
    y: -actorTop,
    w: PAD * 2 + lastCol * COL_PITCH + UC_W,
    h: TITLE_H + contentH + PAD,
  };
  const rect = new Map();   // id → retângulo absoluto
  for (const u of useCases) {
    rect.set(u.id, { x: box.x + PAD + col.get(u.id) * COL_PITCH, y: box.y + TITLE_H + y.get(u.id), w: UC_W, h: UC_H });
  }
  for (const a of actors) {
    rect.set(a.id, {
      x: a.side === 'left' ? 0 : box.x + box.w + ACTOR_GAP,
      y: box.y + TITLE_H + actorY[a.side].get(a.id), w: ACTOR_W, h: ACTOR_H,
    });
  }

  const d = new Diagram();
  const cell = new Map();
  const boxId = d.vertex(html(system), STYLE.system, box.x, box.y, box.w, box.h);
  for (const u of useCases) {
    const r = rect.get(u.id);
    cell.set(u.id, d.vertex(html(u.name), STYLE.useCase, r.x - box.x, r.y - box.y, r.w, r.h, boxId));
  }
  for (const a of actors) {
    const r = rect.get(a.id);
    cell.set(a.id, d.vertex(html(wrap(a.name, ACTOR_NAME_CHARS)), STYLE.actor, r.x, r.y, r.w, r.h));
  }

  // Linha reta entre os centros; se passar por cima de outra forma, ganha um ponto de
  // desvio e vira curva
  const center = (id) => { const r = rect.get(id); return [r.x + r.w / 2, r.y + r.h / 2]; };
  const blocked = ([x1, y1], [x2, y2], skip) => {
    for (const [id, r] of rect) {
      if (skip.includes(id)) continue;
      for (let i = 1; i < 24; i++) {
        const px = x1 + (x2 - x1) * i / 24, py = y1 + (y2 - y1) * i / 24;
        if (px > r.x + 6 && px < r.x + r.w - 6 && py > r.y + 6 && py < r.y + r.h - 6) return true;
      }
    }
    return false;
  };
  const detour = (from, to) => {
    const a = center(from), b = center(to), skip = [from, to];
    if (!blocked(a, b, skip)) return null;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const normal = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const options = [70, -70, 120, -120, 170, -170].map((k) => [mid[0] + normal[0] * k, mid[1] + normal[1] * k]);
    const point = options.find((p) => !blocked(a, p, skip) && !blocked(p, b, skip)) || options[0];
    // A curva só chega à metade do caminho até o ponto de desvio; o rótulo volta para cima dela
    return { point, labelOffset: [(mid[0] - point[0]) / 2, (mid[1] - point[1]) / 2] };
  };
  const connect = (value, style, from, to, parent, origin) => {
    const bend = detour(from, to);
    if (!bend) { d.edge(value, style, cell.get(from), cell.get(to), { parent }); return; }
    d.edge(value, `${style}curved=1;`, cell.get(from), cell.get(to), {
      parent, points: [[bend.point[0] - origin.x, bend.point[1] - origin.y]], labelOffset: bend.labelOffset,
    });
  };

  for (const a of associations) connect('', STYLE.association, a.actor, a.useCase, '1', { x: 0, y: 0 });
  for (const l of links) {
    const style = l.type === 'generalization' ? STYLE.generalization : STYLE.dependency;
    const label = l.type === 'generalization' ? '' : html(`«${l.type}»`);
    connect(label, style, l.from, l.to, boxId, box);
  }
  // O nome do ator fica embaixo do boneco: a linha que chega ou sai por baixo para antes dele
  const nameHeight = (id) => lineCount(actorById.get(id).name, ACTOR_NAME_CHARS) * ACTOR_NAME_LINE_H + 8;
  for (const l of actorLinks) {
    const from = rect.get(l.from), to = rect.get(l.to);
    const spacing = from.y > to.y + to.h ? `targetPerimeterSpacing=${nameHeight(l.to)};`
      : to.y > from.y + from.h ? `sourcePerimeterSpacing=${nameHeight(l.from)};` : '';
    connect('', STYLE.generalization + spacing, l.from, l.to, '1', { x: 0, y: 0 });
  }

  return d.toXml();
}

module.exports = { schema, build };
