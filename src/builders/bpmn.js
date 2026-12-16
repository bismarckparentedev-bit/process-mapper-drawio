'use strict';

const { z } = require('zod');
const { Diagram, COLOR, LINE, LABEL_BG, fill, font, html, wrap, indexById } = require('./xml');
const { rankNodes } = require('./layers');

const EVENTS = ['none', 'message', 'timer', 'error', 'signal', 'conditional', 'escalation', 'link', 'compensation', 'cancel', 'terminate'];
const TASK_TYPES = ['none', 'user', 'service', 'send', 'receive', 'manual', 'script', 'business_rule'];

const schema = {
  pools: z.array(z.object({
    name: z.string().describe('Participante: organização, sistema ou ator externo'),
    lanes: z.array(z.string()).default([]).describe('Raias (papéis ou setores) dentro da piscina, de cima para baixo'),
  })).default([]).describe(
    'Piscinas, de cima para baixo. Piscina sem nós é desenhada fechada (caixa-preta), só para trocar mensagens. ' +
    'Sem nenhuma piscina, o processo fica solto no quadro'),
  nodes: z.array(z.object({
    id: z.string(),
    type: z.enum(['start', 'end', 'intermediate', 'task', 'subprocess', 'exclusive', 'parallel', 'inclusive', 'event_based']).describe(
      'start/end/intermediate: eventos. task/subprocess: atividades. ' +
      'exclusive (XOR, um caminho), parallel (AND, todos), inclusive (OR, um ou mais), event_based: desvios (gateways), ' +
      'usados tanto para dividir quanto para juntar caminhos'),
    label: z.string().default('').describe('Tarefas: verbo no infinitivo. Desvio exclusivo: a pergunta, ex.: "Receita válida?"'),
    lane: z.string().optional().describe('Nome da raia (ou da piscina sem raias) onde o nó fica; dispensável se só houver um lugar'),
    event: z.enum(EVENTS).default('none').describe('Só para eventos: gatilho ou resultado (ícone dentro do círculo)'),
    throwing: z.boolean().default(false).describe('Só para intermediate: true = lança o evento; false = aguarda/captura'),
    task_type: z.enum(TASK_TYPES).default('none').describe('Só para task: ícone do tipo de tarefa'),
  })).min(1),
  flows: z.array(z.object({
    from: z.string().describe('id do nó de origem; em fluxo de mensagem também pode ser o nome de uma piscina'),
    to: z.string().describe('id do nó de destino; em fluxo de mensagem também pode ser o nome de uma piscina'),
    label: z.string().optional().describe('Condição ou nome, ex.: "Sim", "Não", "Recusa do pedido"'),
    type: z.enum(['sequence', 'default', 'message']).default('sequence').describe(
      'sequence: ordem das atividades, sempre dentro da mesma piscina. default: fluxo de sequência padrão de um desvio. ' +
      'message: comunicação entre piscinas diferentes (tracejado)'),
  })).default([]),
};

const POOL_HEADER = 30, LANE_HEADER = 30;
const ROW_H = 120, POOL_GAP = 70, BLACK_BOX_H = 60;
const PITCH = 180;                      // distância mínima entre centros de colunas

const SIZE = { task: [130, 70], event: [40, 40], gateway: [50, 50] };
const KIND = {
  start: 'event', end: 'event', intermediate: 'event',
  task: 'task', subprocess: 'task',
  exclusive: 'gateway', parallel: 'gateway', inclusive: 'gateway', event_based: 'gateway',
};

const TASK_POINTS = 'points=[[0.25,0,0],[0.5,0,0],[0.75,0,0],[1,0.25,0],[1,0.5,0],[1,0.75,0],[0.75,1,0],[0.5,1,0],[0.25,1,0],[0,0.75,0],[0,0.5,0],[0,0.25,0]];';
const EVENT_POINTS = 'points=[[0.145,0.145,0],[0.5,0,0],[0.855,0.145,0],[1,0.5,0],[0.855,0.855,0],[0.5,1,0],[0.145,0.855,0],[0,0.5,0]];';
const GATEWAY_POINTS = 'points=[[0.25,0.25,0],[0.5,0,0],[0.75,0.25,0],[1,0.5,0],[0.75,0.75,0],[0.5,1,0],[0.25,0.75,0],[0,0.5,0]];';

const GATEWAY_MARK = {
  exclusive: 'outline=none;symbol=none;gwType=exclusive;',
  parallel: 'outline=none;symbol=none;gwType=parallel;',
  inclusive: 'outline=end;symbol=general;',
  event_based: 'outline=catching;symbol=multiple;',
};
const EVENT_LOOK = {
  start: { outline: () => 'standard', color: COLOR.Verde },
  end: { outline: () => 'end', color: COLOR.Vermelho },
  intermediate: { outline: (n) => (n.throwing ? 'throwing' : 'catching'), color: COLOR.Azul },
};

// Rótulo de eventos e desvios fica fora da forma, do lado que não tem conector
const LABEL_AT = {
  bottom: 'verticalLabelPosition=bottom;verticalAlign=top;align=center;',
  top: 'verticalLabelPosition=top;verticalAlign=bottom;align=center;',
  topLeft: 'labelPosition=left;align=right;verticalLabelPosition=top;verticalAlign=bottom;',
};

const SWIMLANE = `swimlane;html=1;horizontal=0;whiteSpace=wrap;collapsible=0;${fill(COLOR.Cinza)}`;
const STYLE = {
  pool: `${SWIMLANE}startSize=${POOL_HEADER};fontStyle=1;${font(14)}`,
  poolWithLanes: `${SWIMLANE}startSize=${POOL_HEADER};fontStyle=1;childLayout=stackLayout;resizeParent=1;resizeParentMax=0;horizontalStack=0;${font(14)}`,
  lane: `${SWIMLANE}startSize=${LANE_HEADER};fontStyle=0;${font(13)}`,
  task: (n) => `${TASK_POINTS}shape=mxgraph.bpmn.task2;whiteSpace=wrap;rectStyle=rounded;size=10;html=1;container=1;expand=0;collapsible=0;` +
    `taskMarker=${n.task_type === 'none' ? 'abstract' : n.task_type === 'business_rule' ? 'businessRule' : n.task_type};` +
    `${n.type === 'subprocess' ? 'isLoopSub=1;' : ''}${fill(COLOR.Amarelo)}${font(13)}`,
  event: (n, labelAt) => `${EVENT_POINTS}shape=mxgraph.bpmn.event;html=1;perimeter=ellipsePerimeter;outlineConnect=0;aspect=fixed;` +
    `outline=${EVENT_LOOK[n.type].outline(n)};symbol=${n.event === 'none' ? 'general' : n.event};labelBackgroundColor=none;` +
    `${LABEL_AT[labelAt]}${fill(EVENT_LOOK[n.type].color)}${font(12)}`,
  gateway: (n, labelAt) => `${GATEWAY_POINTS}shape=mxgraph.bpmn.gateway2;html=1;perimeter=rhombusPerimeter;outlineConnect=0;` +
    `${GATEWAY_MARK[n.type]}labelBackgroundColor=none;${LABEL_AT[labelAt]}${fill(COLOR.Laranja)}${font(12)}`,
};

const FLOW = `edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;${LABEL_BG}${LINE}${font(12)}`;
const FLOW_STYLE = {
  sequence: `${FLOW}endArrow=blockThin;endFill=1;endSize=8;`,
  default: `${FLOW}endArrow=blockThin;endFill=1;endSize=8;startArrow=dash;startSize=8;`,
  message: `${FLOW}dashed=1;dashPattern=6 4;endArrow=blockThin;endFill=0;endSize=8;startArrow=oval;startFill=0;startSize=6;`,
};

const LEFT = [0, 0.5], RIGHT = [1, 0.5], TOP = [0.5, 0], BOTTOM = [0.5, 1];
const PORTS = [0.5, 0.25, 0.75];   // pontos de saída de mensagens no mesmo lado de um nó

const key = (name) => name.trim().toLowerCase();

function build({ pools, nodes, flows }) {
  // ── piscinas e faixas (uma faixa = raia, ou piscina sem raias)
  const poolList = pools.map((p, index) => ({ name: p.name, index, hasLanes: p.lanes.length > 0, bands: [] }));
  const poolByName = new Map(poolList.map((p) => [key(p.name), p]));
  if (poolByName.size !== poolList.length) throw new Error('Há piscinas com o mesmo nome; os nomes precisam ser únicos.');

  const bands = [];
  const bandByName = new Map();
  const addBand = (name, pool) => {
    const band = { name, pool, rows: 0, taken: new Set() };
    if (name != null) {
      if (bandByName.has(key(name))) throw new Error(`Há duas raias chamadas "${name}"; os nomes precisam ser únicos.`);
      bandByName.set(key(name), band);
    }
    bands.push(band);
    if (pool) pool.bands.push(band);
  };
  if (!pools.length) addBand(null, null);
  pools.forEach((p, i) => {
    if (p.lanes.length) for (const lane of p.lanes) addBand(lane, poolList[i]);
    else addBand(p.name, poolList[i]);
  });
  const bandNames = bands.filter((b) => b.name != null).map((b) => `"${b.name}"`).join(', ');

  // ── nós
  const nodeById = indexById(nodes, 'Nó');
  const info = new Map();   // id → { node, band, col, row }
  for (const node of nodes) {
    let band;
    if (node.lane != null) {
      band = bandByName.get(key(node.lane));
      if (!band && !pools.length) throw new Error(`O nó "${node.id}" indica a raia "${node.lane}", mas nenhuma piscina foi declarada em pools.`);
      if (!band && poolByName.has(key(node.lane))) throw new Error(`O nó "${node.id}" indica a piscina "${node.lane}", que tem raias; indique a raia.`);
      if (!band) throw new Error(`O nó "${node.id}" indica a raia "${node.lane}", que não existe. Disponíveis: ${bandNames}.`);
    } else if (bands.length === 1) {
      band = bands[0];
    } else {
      throw new Error(`O nó "${node.id}" precisa de lane. Disponíveis: ${bandNames}.`);
    }
    info.set(node.id, { node, band });
  }

  // ── fluxos
  const links = flows.map((flow) => {
    const end = (ref) => {
      if (nodeById.has(ref)) return { node: info.get(ref), pool: info.get(ref).band.pool };
      const pool = poolByName.get(key(ref));
      if (pool && flow.type === 'message') return { node: null, pool };
      throw new Error(pool
        ? `Fluxo de sequência não liga piscinas ("${flow.from}" → "${flow.to}"); use type "message".`
        : `O fluxo "${flow.from}" → "${flow.to}" cita "${ref}", que não é nó nem piscina.`);
    };
    const a = end(flow.from), b = end(flow.to);
    if (flow.type === 'message') {
      if (!a.pool || !b.pool || a.pool === b.pool) {
        throw new Error(`Fluxo de mensagem liga piscinas diferentes ("${flow.from}" → "${flow.to}"); dentro da mesma piscina use fluxo de sequência.`);
      }
    } else {
      if (flow.from === flow.to) throw new Error(`Fluxo do nó "${flow.from}" para ele mesmo.`);
      if (a.pool !== b.pool) throw new Error(`Fluxo de sequência não cruza piscinas ("${flow.from}" → "${flow.to}"); use type "message".`);
    }
    return { flow, a, b, message: flow.type === 'message' };
  });

  // ── colunas: caminho mais longo pelos fluxos de sequência; mensagem entre nós mantém
  //    o destino na mesma coluna ou depois
  const ids = nodes.map((n) => n.id);
  const constraints = links.filter((l) => l.a.node && l.b.node)
    .map((l) => ({ from: l.flow.from, to: l.flow.to, weight: l.message ? 0 : 1 }));
  const { rank, back } = rankNodes(ids, constraints);

  // Nós sem entrada (ex.: início de um ramo) encostam no que vem depois deles
  const kept = constraints.filter((_, i) => !back.has(i));
  const entered = new Set(kept.map((c) => c.to));
  for (const id of ids) {
    const outgoing = kept.filter((c) => c.from === id);
    if (!entered.has(id) && outgoing.length) rank.set(id, Math.min(...outgoing.map((c) => rank.get(c.to) - c.weight)));
  }
  for (const [id, item] of info) item.col = rank.get(id);

  // ── linhas dentro de cada faixa: o nó segue na linha de quem o antecede; ramos descem
  const take = (band, row, col) => { band.taken.add(`${row}:${col}`); band.rows = Math.max(band.rows, row + 1); };
  const forward = links.filter((l) => !l.message && l.b.node.col > l.a.node.col);
  const previous = new Map(ids.map((id) => [id, []]));
  for (const l of forward) previous.get(l.flow.to).push(l.a.node);

  for (const item of [...info.values()].sort((a, b) => a.col - b.col)) {
    const rows = previous.get(item.node.id).filter((p) => p.band === item.band).map((p) => p.row);
    let row = rows.length ? Math.min(...rows) : 0;
    while (item.band.taken.has(`${row}:${item.col}`)) row++;
    item.row = row;
    take(item.band, row, item.col);
  }

  // Fluxo que pula colunas reserva uma linha livre para não passar por cima de outros nós
  for (const l of forward) {
    const a = l.a.node, b = l.b.node;
    if (b.col - a.col < 2) continue;
    const cols = [];
    for (let c = a.col + 1; c < b.col; c++) cols.push(c);
    const options = [[a.band, a.row], [b.band, b.row]];
    for (let k = 1; k <= a.band.rows; k++) options.push([a.band, a.row + k], [a.band, a.row - k]);
    const [band, row] = options.find(([band, row]) => row >= 0 && cols.every((c) => !band.taken.has(`${row}:${c}`)));
    for (const c of cols) take(band, row, c);
    l.channel = { band, row };
  }

  // ── geometria
  const labelWidth = (text) => Math.max(...wrap(text, 18).split('\n').map((line) => line.length)) * 6.5;
  const widest = Math.max(0, ...links.filter((l) => !l.message && l.flow.label).map((l) => labelWidth(l.flow.label)));
  const pitch = PITCH + Math.min(90, Math.max(0, widest - 60));
  const colCount = Math.max(...[...info.values()].map((i) => i.col)) + 1;
  const x0 = pools.length ? POOL_HEADER + (poolList.some((p) => p.hasLanes) ? LANE_HEADER : 0) : 0;
  const width = x0 + colCount * pitch;
  const colCenter = (col) => x0 + col * pitch + pitch / 2;
  const boundary = (col) => x0 + col * pitch;   // vão entre a coluna col-1 e a col

  const rowTops = [];   // topo de cada linha, de cima para baixo (todas as faixas)
  let y = 0;
  const placeBand = (band) => {
    const rows = Math.max(1, band.rows);
    band.y = y;
    band.h = rows * ROW_H;
    band.firstRow = rowTops.length;
    for (let r = 0; r < rows; r++) rowTops.push(y + r * ROW_H);
    y += band.h;
  };
  if (!pools.length) placeBand(bands[0]);
  for (const pool of poolList) {
    pool.y = y;
    pool.firstRow = rowTops.length;
    pool.blackBox = !pool.hasLanes && pool.bands[0].rows === 0;
    if (pool.blackBox) { pool.bands[0].y = y; pool.bands[0].h = BLACK_BOX_H; y += BLACK_BOX_H; }
    else pool.bands.forEach(placeBand);
    pool.lastRow = rowTops.length - 1;
    pool.h = y - pool.y;
    y += POOL_GAP;
  }

  const rowOf = (item) => item.band.firstRow + item.row;
  const rowCenter = (row) => rowTops[row] + ROW_H / 2;
  const sizeOf = (item) => SIZE[KIND[item.node.type]];
  const isGateway = (item) => KIND[item.node.type] === 'gateway';

  const occupied = new Set();
  for (const band of bands) {
    for (const cell of band.taken) {
      const [row, col] = cell.split(':').map(Number);
      occupied.add(`${band.firstRow + row}:${col}`);
    }
  }
  const isFree = (row, col) => !occupied.has(`${row}:${col}`);
  const freeBetween = (col, rowA, rowB) => {
    for (let r = Math.min(rowA, rowB) + 1; r < Math.max(rowA, rowB); r++) if (!isFree(r, col)) return false;
    return true;
  };

  // Trechos verticais nos vãos entre colunas. Cada um une a horizontal que chega pela
  // esquerda (na linha `left`) à que segue pela direita (na linha `right`). O x só é
  // decidido depois de todas as rotas, então os pontos guardam o trecho no lugar do x.
  const risers = new Map();
  const riser = (gap, owner, left, right) => {
    const id = `${gap}|${owner}`;
    if (!risers.has(id)) risers.set(id, { gap, left: new Set(), right: new Set(), x: boundary(gap) });
    const r = risers.get(id);
    if (left != null) r.left.add(left);
    if (right != null) r.right.add(right);
    return r;
  };
  const xOf = (x) => (typeof x === 'number' ? x : x.x);

  const sides = new Map(ids.map((id) => [id, new Set()]));   // lados de cada nó com conector vertical
  const useSide = (item, point) => {
    if (point === TOP) sides.get(item.node.id).add('top');
    if (point === BOTTOM) sides.get(item.node.id).add('bottom');
  };

  // ── rotas (coordenadas absolutas): { exit, entry, points }
  function routeForward(l) {
    const a = l.a.node, b = l.b.node;
    const rowA = rowOf(a), rowB = rowOf(b);
    // Linha por onde o fluxo corre na horizontal
    const channel = l.channel ? l.channel.band.firstRow + l.channel.row
      : (!isGateway(a) && isGateway(b)) ? rowA : rowB;
    const points = [];
    let exit = RIGHT, entry = LEFT;

    if (channel !== rowA) {
      if (isGateway(a) && isFree(channel, a.col) && freeBetween(a.col, rowA, channel)) {
        // sai direto da ponta de cima/baixo do desvio
        exit = channel > rowA ? BOTTOM : TOP;
        points.push([colCenter(a.col), rowCenter(channel)]);
        occupied.add(`${channel}:${a.col}`);
      } else {
        const x = riser(a.col + 1, `from:${a.node.id}`, rowA, channel);
        points.push([x, rowCenter(rowA)], [x, rowCenter(channel)]);
      }
    }
    if (channel !== rowB) {
      if (isGateway(b) && isFree(channel, b.col) && freeBetween(b.col, channel, rowB)) {
        entry = channel > rowB ? BOTTOM : TOP;
        points.push([colCenter(b.col), rowCenter(channel)]);
        occupied.add(`${channel}:${b.col}`);
      } else {
        const x = riser(b.col, `to:${b.node.id}`, channel, rowB);
        points.push([x, rowCenter(channel)], [x, rowCenter(rowB)]);
      }
    }
    return { exit, entry, points };
  }

  // Retorno (laço): sai por cima e volta pelo corredor acima da linha
  const loops = new Map();
  function routeBack(l) {
    const a = l.a.node, b = l.b.node;
    const rowA = rowOf(a), rowB = rowOf(b);
    const n = loops.get(rowA) || 0;
    loops.set(rowA, n + 1);
    const lane = rowTops[rowA] + 14 - (n % 3) * 5;
    if (rowA === rowB) return { exit: TOP, entry: TOP, points: [[colCenter(a.col), lane], [colCenter(b.col), lane]] };
    const x = riser(b.col, `to:${b.node.id}`, null, rowB);
    return { exit: TOP, entry: LEFT, points: [[colCenter(a.col), lane], [x, lane], [x, rowCenter(rowB)]] };
  }

  // Ponta de mensagem em um nó: reto até a borda da piscina se a coluna estiver livre;
  // senão contorna pelo vão ao lado
  const portCount = new Map();
  function stub(item, down) {
    const side = down ? BOTTOM : TOP;
    const portKey = `${item.node.id}:${down}`;
    const n = portCount.get(portKey) || 0;
    portCount.set(portKey, n + 1);
    const [w] = sizeOf(item);
    const fraction = PORTS[n % PORTS.length];
    const x = colCenter(item.col) + (fraction - 0.5) * w;
    const point = [fraction, side[1]];

    const row = rowOf(item), pool = item.band.pool;
    let clear = true;
    for (let r = row + (down ? 1 : -1); down ? r <= pool.lastRow : r >= pool.firstRow; r += down ? 1 : -1) {
      if (!isFree(r, item.col)) { clear = false; break; }
    }
    sides.get(item.node.id).add(down ? 'bottom' : 'top');
    if (clear) return { x, point, points: [] };

    const edge = down ? rowTops[row] + ROW_H - 8 : rowTops[row] + 8;
    const gapX = riser(item.col + 1, `message:${item.node.id}`);
    return { x: gapX, point, points: [[x, edge], [gapX, edge]] };
  }

  let poolLinks = 0;
  function routeMessage(l) {
    const { a, b } = l;
    const down = b.pool.index > a.pool.index;
    const poolPoint = (x, bottom) => ({ x, side: bottom ? 1 : 0 });
    if (a.node && b.node) {
      const from = stub(a.node, down), to = stub(b.node, !down);
      const points = [...from.points];
      if (from.x !== to.x) {
        const gapY = down ? a.pool.y + a.pool.h + POOL_GAP / 2 : a.pool.y - POOL_GAP / 2;
        points.push([from.x, gapY], [to.x, gapY]);
      }
      points.push(...[...to.points].reverse());
      return { exit: from.point, entry: to.point, points };
    }
    if (a.node) {
      const from = stub(a.node, down);
      return { exit: from.point, entry: poolPoint(from.x, !down), points: from.points };
    }
    if (b.node) {
      const to = stub(b.node, !down);
      return { exit: poolPoint(to.x, down), entry: to.point, points: [...to.points].reverse() };
    }
    const x = width * (0.3 + 0.12 * (poolLinks++ % 5));
    return { exit: poolPoint(x, down), entry: poolPoint(x, !down), points: [] };
  }

  for (const l of links) {
    if (l.message) l.route = routeMessage(l);
    else {
      l.route = l.b.node.col > l.a.node.col ? routeForward(l) : routeBack(l);
      useSide(l.a.node, l.route.exit);
      useSide(l.b.node, l.route.entry);
    }
  }

  // Ordem dos trechos em cada vão: quem segue para a direita por uma linha fica à direita
  // de quem chega por essa mesma linha; do contrário as duas horizontais se sobreporiam
  const byGap = new Map();
  for (const r of risers.values()) byGap.set(r.gap, [...(byGap.get(r.gap) || []), r]);
  for (const [gap, list] of byGap) {
    const isRightOf = (r, other) => [...r.right].some((row) => other.left.has(row));
    const ordered = [];
    while (list.length) {
      const next = list.findIndex((r) => !list.some((other) => other !== r && isRightOf(r, other)));
      ordered.push(...list.splice(Math.max(0, next), 1));   // -1: ciclo, sem ordem perfeita
    }
    const step = Math.min(10, 40 / Math.max(1, ordered.length - 1));
    ordered.forEach((r, i) => { r.x = boundary(gap) + (i - (ordered.length - 1) / 2) * step; });
  }

  // ── desenho
  const d = new Diagram();
  for (const pool of poolList) {
    pool.cell = d.vertex(html(pool.name), pool.hasLanes ? STYLE.poolWithLanes : STYLE.pool, 0, pool.y, width, pool.h);
    for (const band of pool.bands) {
      band.x = pool.hasLanes ? POOL_HEADER : 0;
      band.cell = pool.hasLanes
        ? d.vertex(html(band.name), STYLE.lane, band.x, band.y - pool.y, width - POOL_HEADER, band.h, pool.cell)
        : pool.cell;
    }
  }

  const box = (item) => {
    const [w, h] = sizeOf(item);
    return { x: colCenter(item.col) - w / 2, y: rowCenter(rowOf(item)) - h / 2, w, h };
  };
  for (const item of info.values()) {
    const { node, band } = item;
    const used = sides.get(node.id);
    const labelAt = !used.has('bottom') ? 'bottom' : !used.has('top') ? 'top' : 'topLeft';
    const kind = KIND[node.type];
    const style = kind === 'task' ? STYLE.task(node) : STYLE[kind](node, labelAt);
    const label = kind === 'task' ? html(node.label) : html(wrap(node.label, 18));
    const r = box(item);
    item.cell = d.vertex(label, style, r.x - (band.x || 0), r.y - (band.y || 0), r.w, r.h, band.cell || '1');
  }

  const ROOT = { cell: '1', x: 0, y: 0 };
  const parentOf = ({ a, b }) => {
    if (!a.node || !b.node) return ROOT;
    const bandA = a.node.band, bandB = b.node.band;
    if (bandA === bandB) return bandA.cell ? { cell: bandA.cell, x: bandA.x, y: bandA.y } : ROOT;
    return a.pool && a.pool === b.pool ? { cell: a.pool.cell, x: 0, y: a.pool.y } : ROOT;
  };
  const anchor = (end, [fx, fy]) => {
    if (!end.node) return [fx * width, end.pool.y + fy * end.pool.h];
    const r = box(end.node);
    return [r.x + fx * r.w, r.y + fy * r.h];
  };

  for (const l of links) {
    const fraction = (point) => (Array.isArray(point) ? point : [xOf(point.x) / width, point.side]);
    const exit = fraction(l.route.exit), entry = fraction(l.route.entry);
    const points = l.route.points.map(([px, py]) => [xOf(px), py]);
    const parent = parentOf(l);
    const ports = `exitX=${exit[0]};exitY=${exit[1]};exitDx=0;exitDy=0;entryX=${entry[0]};entryY=${entry[1]};entryDx=0;entryDy=0;`;
    const label = l.flow.label ? wrap(l.flow.label, 18) : '';

    // Condição de fluxo de sequência fica perto da origem (do desvio)
    let labelX = null;
    if (label && !l.message) {
      const path = [anchor(l.a, exit), ...points, anchor(l.b, entry)];
      let length = 0;
      for (let i = 1; i < path.length; i++) length += Math.abs(path[i][0] - path[i - 1][0]) + Math.abs(path[i][1] - path[i - 1][1]);
      labelX = Math.min(0, Math.max(-0.85, -1 + 2 * (16 + labelWidth(label) / 2) / length));
    }

    d.edge(html(label), FLOW_STYLE[l.flow.type] + ports, l.a.node ? l.a.node.cell : l.a.pool.cell, l.b.node ? l.b.node.cell : l.b.pool.cell, {
      parent: parent.cell,
      points: points.map(([px, py]) => [px - parent.x, py - parent.y]),
      labelX,
    });
  }

  return d.toXml();
}

module.exports = { schema, build };
