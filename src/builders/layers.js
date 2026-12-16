'use strict';

// Camada de cada nó pelo caminho mais longo a partir das origens.
// edges: [{ from, to, weight? }] (weight 0 = "na mesma camada ou depois").
// Arestas que fechariam um ciclo não contam para as camadas e voltam em `back` (índices).
function rankNodes(ids, edges) {
  const out = new Map(ids.map((id) => [id, []]));
  edges.forEach((e, i) => out.get(e.from).push(i));

  const state = new Map();   // 1 = em visita, 2 = concluído
  const back = new Set();
  const postOrder = [];
  const visit = (id) => {
    state.set(id, 1);
    for (const i of out.get(id)) {
      const to = edges[i].to;
      if (state.get(to) === 1) back.add(i);
      else if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
    postOrder.push(id);
  };
  const targets = new Set(edges.map((e) => e.to));
  for (const id of ids) if (!targets.has(id) && !state.has(id)) visit(id);
  for (const id of ids) if (!state.has(id)) visit(id);

  const rank = new Map(ids.map((id) => [id, 0]));
  for (const id of postOrder.reverse()) {
    for (const i of out.get(id)) {
      if (back.has(i)) continue;
      const e = edges[i];
      rank.set(e.to, Math.max(rank.get(e.to), rank.get(id) + (e.weight ?? 1)));
    }
  }
  return { rank, back };
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

// Posiciona os itens de uma camada, na ordem dada, cada um o mais perto possível do centro
// desejado e com `gap` entre eles. Itens que se empurram formam um bloco, e o bloco fica
// onde a soma dos desvios é menor.
function placeRow(row, want, gap) {
  const blocks = [];
  for (const it of row) {
    // lead/reach: do centro do primeiro item do bloco até as bordas esquerda/direita
    let block = { members: [{ it, offset: 0 }], sum: want(it), lead: it.w / 2, reach: it.w / 2 };
    block.pos = block.sum;
    while (blocks.length) {
      const prev = blocks[blocks.length - 1];
      if (prev.pos + prev.reach + gap <= block.pos - block.lead) break;
      const shift = prev.reach + gap + block.lead;
      for (const m of block.members) prev.members.push({ it: m.it, offset: m.offset + shift });
      prev.sum += block.sum - shift * block.members.length;
      prev.reach = shift + block.reach;
      prev.pos = prev.sum / prev.members.length;
      blocks.pop();
      block = prev;
    }
    blocks.push(block);
  }
  for (const block of blocks) for (const m of block.members) m.it.x = block.pos + m.offset;
}

// Layout em camadas, de cima para baixo, para grafos pequenos (dezenas de nós):
//   1. camada de cada nó pelo caminho mais longo;
//   2. aresta que pula camadas ganha um ponto de passagem em cada camada intermediária,
//      que disputa lugar com os nós para a linha não passar por cima deles;
//   3. ordem dentro da camada pelo baricentro dos vizinhos (menos cruzamentos);
//   4. posição horizontal perto dos vizinhos, sem sobrepor;
//   5. cada aresta sai por baixo do nó de cima e entra por cima do de baixo, num ponto próprio
//      da borda, e desce o mais reta que der.
// nodes: [{ id, w }]. edges: [{ from, to }], com `from` acima de `to` sempre que possível.
// passWidth: largura reservada ao ponto de passagem, além do `gap` de cada lado.
// portPitch, portMargin: distância entre os pontos de ligação de uma borda e folga até o canto.
// lineGap: distância mínima entre verticais de arestas diferentes no espaço entre duas camadas.
// Devolve { rows, rank: id → camada, x: id → centro, paths }, em que paths[i] lista, de cima
// para baixo, por onde a aresta i passa: [{ id | null, rank, x }]. Nas pontas, x é o ponto de
// ligação na borda do nó; no meio (id null), a vertical em que ela atravessa a camada.
function layeredLayout(nodes, edges, { gap, passWidth = 0, portPitch = 0, portMargin = 0, lineGap = 0 }) {
  const ids = nodes.map((n) => n.id);
  const { rank, back } = rankNodes(ids, edges);

  // Nó sem nada acima encosta no primeiro vizinho de baixo, para a linha não ficar comprida
  const kept = edges.filter((_, i) => !back.has(i));
  const entered = new Set(kept.map((e) => e.to));
  for (const id of ids) {
    const below = kept.filter((e) => e.from === id).map((e) => rank.get(e.to));
    if (!entered.has(id) && below.length) rank.set(id, Math.min(...below) - 1);
  }

  const rows = [];
  const add = (it) => { (rows[it.rank] = rows[it.rank] || []).push(it); return it; };
  const item = new Map(nodes.map((n) => [n.id, add({ id: n.id, w: n.w, rank: rank.get(n.id), above: [], below: [] })]));

  const paths = edges.map((e) => {
    const [top, bottom] = rank.get(e.from) < rank.get(e.to) ? [e.from, e.to] : [e.to, e.from];
    const path = [item.get(top)];
    for (let r = rank.get(top) + 1; r < rank.get(bottom); r++) {
      path.push(add({ id: null, w: passWidth, rank: r, above: [], below: [] }));
    }
    path.push(item.get(bottom));
    for (let k = 1; k < path.length; k++) { path[k - 1].below.push(path[k]); path[k].above.push(path[k - 1]); }
    return path;
  });

  // ── ordem
  for (const row of rows) row.forEach((it, i) => { it.order = i; });
  const sortRow = (row, side) => {
    for (const it of row) it.key = it[side].length ? mean(it[side].map((n) => n.order)) : it.order;
    row.sort((a, b) => a.key - b.key || a.order - b.order);
    row.forEach((it, i) => { it.order = i; });
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < rows.length; r++) sortRow(rows[r], 'above');
    for (let r = rows.length - 2; r >= 0; r--) sortRow(rows[r], 'below');
  }

  // ── posição horizontal: parte de cada camada compacta e aproxima dos vizinhos
  for (const row of rows) {
    let x = 0;
    for (const it of row) { it.x = x + it.w / 2; x += it.w + gap; }
  }
  const toward = (...sides) => (it) => {
    const near = sides.flatMap((side) => it[side]);
    return near.length ? mean(near.map((n) => n.x)) : it.x;
  };
  for (let round = 0; round < 3; round++) {
    for (let r = 1; r < rows.length; r++) placeRow(rows[r], toward('above'), gap);
    for (let r = rows.length - 2; r >= 0; r--) placeRow(rows[r], toward('below'), gap);
  }
  for (const row of rows) placeRow(row, toward('above', 'below'), gap);

  // Coordenadas inteiras, com a borda esquerda do nó mais à esquerda em 0
  const left = Math.min(...nodes.map((n) => item.get(n.id).x - n.w / 2));
  for (const row of rows) {
    for (const it of row) it.x = it.id == null ? Math.round(it.x - left) : Math.round(it.x - left - it.w / 2) + it.w / 2;
  }

  // ── pontos de ligação, espalhados pela borda na ordem de para onde cada aresta vai
  const routes = paths.map((path) => ({ path, xs: path.map((it) => it.x) }));
  const ports = { top: new Map(), bottom: new Map() };
  const attach = (side, it, route, toward) => {
    if (!ports[side].has(it)) ports[side].set(it, []);
    ports[side].get(it).push({ route, toward });
  };
  for (const route of routes) {
    const { path } = route;
    attach('bottom', path[0], route, path[1].x);
    attach('top', path[path.length - 1], route, path[path.length - 2].x);
  }
  for (const side of ['top', 'bottom']) {
    for (const [it, list] of ports[side]) {
      const pitch = list.length > 1 ? Math.min(portPitch, (it.w - 2 * portMargin) / (list.length - 1)) : 0;
      list.sort((a, b) => a.toward - b.toward);
      list.forEach(({ route }, i) => {
        route.xs[side === 'bottom' ? 0 : route.xs.length - 1] = Math.round(it.x + (i - (list.length - 1) / 2) * pitch);
      });
    }
  }

  // Aresta longa: se há uma vertical livre em todas as camadas que ela atravessa, passa por ela,
  // de preferência já alinhada a uma das pontas
  for (const { path, xs } of routes) {
    const pass = path.slice(1, -1);
    if (!pass.length) continue;
    let lo = -Infinity, hi = Infinity;
    for (const it of pass) {
      const row = rows[it.rank], i = row.indexOf(it);
      if (i > 0) lo = Math.max(lo, row[i - 1].x + row[i - 1].w / 2 + gap + it.w / 2);
      if (i < row.length - 1) hi = Math.min(hi, row[i + 1].x - row[i + 1].w / 2 - gap - it.w / 2);
    }
    if (lo > hi) continue;
    const free = (x) => x >= lo && x <= hi;
    const end = xs[xs.length - 1];
    const x = free(xs[0]) ? xs[0] : free(end) ? end : Math.round(Math.min(hi, Math.max(lo, mean(pass.map((it) => it.x)))));
    pass.forEach((it, k) => { it.x = x; xs[k + 1] = x; });
  }

  // A aresta sozinha num lado do nó sai reta, se a vertical vizinha couber na borda
  const fits = (x, it) => Math.abs(x - it.x) <= it.w / 2 - portMargin;
  for (const { path, xs } of routes) {
    const last = xs.length - 1;
    if (ports.bottom.get(path[0]).length === 1 && fits(xs[1], path[0])) xs[0] = xs[1];
    if (ports.top.get(path[last]).length === 1 && fits(xs[last - 1], path[last])) xs[last] = xs[last - 1];
  }

  // No espaço entre duas camadas, a descida de uma aresta e a chegada de outra na mesma vertical
  // se confundem: afasta um dos dois pontos de ligação, sem trocar a ordem deles na borda
  const xAt = (stop) => stop.route.xs[stop.k];
  const between = rows.map(() => ({ exits: [], entries: [] }));
  for (const route of routes) {
    for (let k = 1; k < route.xs.length; k++) {
      if (route.xs[k - 1] === route.xs[k]) continue;
      between[route.path[k - 1].rank].exits.push({ route, k: k - 1, side: 'bottom' });
      between[route.path[k - 1].rank].entries.push({ route, k, side: 'top' });
    }
  }
  const nudge = (stop, facing) => {
    const it = stop.route.path[stop.k];
    if (it.id == null) return false;       // ponto de passagem não sai do lugar
    const x = xAt(stop);
    const siblings = ports[stop.side].get(it).filter((p) => p.route !== stop.route)
      .map((p) => p.route.xs[stop.side === 'bottom' ? 0 : p.route.xs.length - 1]);
    const others = facing.filter((s) => s.route !== stop.route).map(xAt);
    const free = (c) => Math.abs(c - it.x) <= it.w / 2 - portMargin
      && siblings.every((s) => Math.abs(c - s) >= lineGap && (c - s) * (x - s) > 0)
      && others.every((o) => Math.abs(c - o) >= lineGap);
    for (let shift = 2; shift <= it.w; shift += 2) {
      for (const c of [x + shift, x - shift]) if (free(c)) { stop.route.xs[stop.k] = c; return true; }
    }
    return false;
  };
  for (const { exits, entries } of between) {
    for (const exit of exits) {
      for (const entry of entries) {
        if (exit.route === entry.route || Math.abs(xAt(exit) - xAt(entry)) >= lineGap) continue;
        if (!nudge(entry, exits)) nudge(exit, entries);
      }
    }
  }

  return {
    rows: rows.length,
    rank,
    x: new Map(ids.map((id) => [id, item.get(id).x])),
    paths: routes.map(({ path, xs }) => path.map((it, k) => ({ id: it.id, rank: it.rank, x: xs[k] }))),
  };
}

module.exports = { rankNodes, layeredLayout };
