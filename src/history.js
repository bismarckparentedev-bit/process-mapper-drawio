// Histórico de versões. Cada versão é uma cópia do arquivo completo (<mxfile>) guardada em
// <userData>/history/<chave do diagrama>/: index.json com os metadados e um <id>.json.gz
// por versão ({ xml, pages }). "pages" é o resumo por página feito pelo preload-drawio.js
// (id, nome e digest de cada elemento), usado para dizer o que mudou entre duas versões.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAX_UNNAMED = 150;   // versões sem nome mantidas por diagrama (as nomeadas ficam)
const UNTITLED = 'untitled';
const MAX_NAME = 80;

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');

// Diagramas com arquivo usam o caminho como chave; os ainda sem arquivo dividem uma só
function keyFor(filePath) {
  if (!filePath) return UNTITLED;
  const full = path.resolve(filePath);
  return sha1(process.platform === 'win32' ? full.toLowerCase() : full).slice(0, 20);
}

// Identidade de uma versão: páginas, configuração e o digest de cada elemento. O rótulo
// (cell[1]) fica de fora — só alimenta o resumo, e o texto do elemento já entra no digest
const contentHash = (pages) => sha1(JSON.stringify(pages.map((page) => [
  page.id, page.name, page.attrs, Object.entries(page.cells).map(([id, cell]) => [id, cell[0]]),
])));

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quote = (name) => `“${name}”`;

// O que mudou de prev para pages; sem prev (primeira versão), só os totais
function summarize(prev, pages) {
  const count = (list) => list.reduce((n, p) => n + Object.keys(p.cells).length, 0);
  const summary = { total: count(pages), pageCount: pages.length };
  if (!prev) return { ...summary, first: true };

  const before = new Map(prev.map((p) => [p.id, p]));
  const after = new Map(pages.map((p) => [p.id, p]));
  const added = [], removed = [];
  let changed = 0, settings = false;
  const pagesAdded = [], pagesRemoved = [], pagesRenamed = [];

  for (const page of pages) {
    const old = before.get(page.id);
    if (!old) {
      pagesAdded.push(page.name);
      added.push(...Object.values(page.cells));
      continue;
    }
    if (old.name !== page.name) pagesRenamed.push([old.name, page.name]);
    if (old.attrs !== page.attrs) settings = true;
    for (const [id, cell] of Object.entries(page.cells)) {
      const was = old.cells[id];
      if (!was) added.push(cell);
      else if (was[0] !== cell[0]) changed++;
    }
    for (const [id, cell] of Object.entries(old.cells)) {
      if (!page.cells[id]) removed.push(cell);
    }
  }
  for (const page of prev) {
    if (!after.has(page.id)) {
      pagesRemoved.push(page.name);
      removed.push(...Object.values(page.cells));
    }
  }

  const labels = (cells) => cells.map((c) => c[1]).filter(Boolean).slice(0, 2);
  return {
    ...summary,
    added: added.length, removed: removed.length, changed,
    addedNames: labels(added), removedNames: labels(removed),
    pagesAdded, pagesRemoved, pagesRenamed, settings,
  };
}

// Resumo em uma linha, mostrado no painel e devolvido às IAs
function summaryText(s) {
  if (!s) return '';
  if (s.first) {
    if (!s.total && s.pageCount <= 1) return 'diagrama vazio';
    return `${plural(s.total, 'elemento', 'elementos')} em ${plural(s.pageCount, 'página', 'páginas')}`;
  }
  const parts = [];
  const names = (list) => (list.length ? ` (${list.join(', ')}${list.length === 2 ? '…' : ''})` : '');
  for (const name of s.pagesAdded) parts.push(`página ${quote(name)} adicionada`);
  for (const name of s.pagesRemoved) parts.push(`página ${quote(name)} removida`);
  for (const [from, to] of s.pagesRenamed) parts.push(`página ${quote(from)} renomeada para ${quote(to)}`);
  if (s.added) parts.push(plural(s.added, 'adicionado', 'adicionados') + names(s.addedNames));
  if (s.removed) parts.push(plural(s.removed, 'removido', 'removidos') + names(s.removedNames));
  if (s.changed) parts.push(plural(s.changed, 'alterado', 'alterados'));
  if (!parts.length) parts.push(s.settings ? 'configuração da página alterada' : 'sem alterações nos elementos');
  return parts.join(' · ');
}

function createHistory(baseDir) {
  const dirOf = (key) => path.join(baseDir, key);
  const indexOf = (key) => path.join(dirOf(key), 'index.json');
  const payloadOf = (key, id) => path.join(dirOf(key), `${id}.json.gz`);

  // Índice em ordem cronológica (a mais nova por último)
  function load(key) {
    try {
      const index = JSON.parse(fs.readFileSync(indexOf(key), 'utf-8'));
      if (Array.isArray(index.versions)) return index;
    } catch { /* sem histórico ainda */ }
    return { file: null, versions: [] };
  }

  function store(key, index) {
    fs.mkdirSync(dirOf(key), { recursive: true });
    // Grava em arquivo temporário e troca, para o índice nunca ficar pela metade
    const tmp = `${indexOf(key)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(index), 'utf-8');
    fs.renameSync(tmp, indexOf(key));
  }

  function read(key, id) {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(payloadOf(key, id))).toString('utf-8'));
  }

  const publish = (version) => ({ ...version, text: summaryText(version.summary) });

  return {
    keyFor,

    // Versões da mais nova para a mais antiga
    list(key) {
      return load(key).versions.map(publish).reverse();
    },

    get(key, id) {
      const version = load(key).versions.find((v) => v.id === id);
      return version ? publish(version) : null;
    },

    read,

    // Guarda o estado atual como versão. Se nada mudou desde a última, não cria outra:
    // devolve null — ou a última, renomeada, quando o pedido era dar um nome à versão
    add(key, { file, origin, label, ref, name, snapshot }) {
      const index = load(key);
      const hash = contentHash(snapshot.pages);
      const last = index.versions[index.versions.length - 1];
      name = (name || '').trim().slice(0, MAX_NAME);

      if (last && last.hash === hash) {
        if (!name) return null;
        last.name = name;
        store(key, index);
        return publish(last);
      }

      let prev = null;
      if (last) {
        try { prev = read(key, last.id).pages; } catch { /* versão anterior ilegível: só os totais */ }
      }

      const version = {
        id: `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
        time: Date.now(),
        origin,
        hash,
        summary: summarize(prev, snapshot.pages),
      };
      if (label) version.label = label;
      if (ref) version.ref = ref;
      if (name) version.name = name;

      fs.mkdirSync(dirOf(key), { recursive: true });
      fs.writeFileSync(payloadOf(key, version.id), zlib.gzipSync(JSON.stringify(snapshot)));
      index.file = file || null;
      index.versions.push(version);

      // Descarta as versões sem nome mais antigas que passarem do limite
      let extra = index.versions.filter((v) => !v.name).length - MAX_UNNAMED;
      if (extra > 0) {
        index.versions = index.versions.filter((v) => {
          if (extra <= 0 || v.name) return true;
          extra--;
          fs.rmSync(payloadOf(key, v.id), { force: true });
          return false;
        });
      }

      store(key, index);
      return publish(version);
    },

    // Nome vazio tira o nome da versão
    rename(key, id, name) {
      const index = load(key);
      const version = index.versions.find((v) => v.id === id);
      if (!version) return null;
      name = (name || '').trim().slice(0, MAX_NAME);
      if (name) version.name = name;
      else delete version.name;
      store(key, index);
      return publish(version);
    },

    // "Salvar como": o diagrama leva o histórico para a chave nova, se ela ainda não tiver
    // um. move=true quando a origem deixa de existir (diagrama sem título que ganhou arquivo)
    adopt(from, to, { move = false } = {}) {
      if (from === to || !fs.existsSync(indexOf(from))) return;
      if (!fs.existsSync(indexOf(to))) {
        fs.mkdirSync(baseDir, { recursive: true });
        fs.rmSync(dirOf(to), { recursive: true, force: true });
        if (move) return fs.renameSync(dirOf(from), dirOf(to));
        fs.cpSync(dirOf(from), dirOf(to), { recursive: true });
      } else if (move) {
        fs.rmSync(dirOf(from), { recursive: true, force: true });
      }
    },
  };
}

module.exports = { createHistory, summaryText };
