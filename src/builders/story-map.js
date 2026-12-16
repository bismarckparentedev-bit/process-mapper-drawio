'use strict';

const { z } = require('zod');
const { Diagram, COLOR, fill, font, html, lineCount } = require('./xml');

const schema = {
  title: z.string().optional().describe('Título do mapa, ex.: nome do produto'),
  releases: z.array(z.string()).default([]).describe(
    'Fatias de entrega, da mais prioritária para a menos, ex.: ["MVP", "Versão 2"]. Cada uma vira uma faixa horizontal'),
  activities: z.array(z.object({
    name: z.string().describe('Atividade do usuário (espinha dorsal), ex.: "Encontrar um jogo"'),
    steps: z.array(z.object({
      name: z.string().describe('Passo ou tarefa do usuário dentro da atividade, na ordem em que acontece'),
      stories: z.array(z.object({
        text: z.string().describe('História: "Como <papel>, quero <objetivo> para <benefício>"'),
        release: z.string().optional().describe('Nome de uma das releases; sem isso, a história vai para a primeira'),
      })).default([]).describe('Histórias do passo, da mais prioritária para a menos'),
    })).min(1),
  })).min(1).describe('Atividades na ordem da jornada do usuário, da esquerda para a direita'),
};

const GUTTER = 140;                       // coluna dos rótulos das faixas
const CARD_W = 190, CARD_H = 60;
const COL_GAP = 16, GROUP_GAP = 36, ROW_GAP = 14, BAND_PAD = 22;
const STORY_CHARS = 29, STORY_LINE_H = 15;

const CARD = 'rounded=1;arcSize=8;whiteSpace=wrap;html=1;';
const STYLE = {
  title: `text;html=1;align=left;verticalAlign=middle;fontStyle=1;${font(20)}`,
  rowLabel: `text;html=1;align=right;verticalAlign=middle;whiteSpace=wrap;fontStyle=1;spacingRight=12;${font(13)}`,
  activity: `${CARD}fontStyle=1;${fill(COLOR.Azul)}${font(14)}`,
  step: `${CARD}${fill(COLOR.Ciano)}${font(13)}`,
  story: `${CARD}align=left;verticalAlign=top;spacing=8;${fill(COLOR.Amarelo)}${font(12)}`,
  slice: `endArrow=none;html=1;dashed=1;dashPattern=6 4;strokeColor=${COLOR.Cinza.stroke};strokeWidth=1.5;`,
};

const storyHeight = (text) => Math.max(CARD_H, lineCount(text, STORY_CHARS) * STORY_LINE_H + 20);

function build({ title, releases, activities }) {
  // Releases citadas nas histórias mas fora da lista entram no fim, na ordem em que aparecem
  const slices = [...releases];
  const stories = activities.flatMap((a) => a.steps.flatMap((s) => s.stories));
  for (const story of stories) {
    if (story.release && !slices.includes(story.release)) slices.push(story.release);
  }
  if (!slices.length) slices.push('Histórias');
  const sliceOf = (story) => story.release || slices[0];

  // Colunas: um passo por coluna, com um espaço maior entre atividades
  let x = GUTTER;
  const columns = [];
  const groups = [];
  for (const activity of activities) {
    const start = x;
    for (const step of activity.steps) {
      columns.push({ step, x });
      x += CARD_W + COL_GAP;
    }
    groups.push({ activity, x: start, w: x - COL_GAP - start });
    x += GROUP_GAP - COL_GAP;
  }
  const right = x - GROUP_GAP;

  const d = new Diagram();
  let y = 0;
  if (title) {
    d.vertex(html(title), STYLE.title, GUTTER, y, right - GUTTER, 36);
    y += 36 + ROW_GAP;
  }

  d.vertex('Atividades', STYLE.rowLabel, 0, y, GUTTER, CARD_H);
  for (const group of groups) d.vertex(html(group.activity.name), STYLE.activity, group.x, y, group.w, CARD_H);
  y += CARD_H + ROW_GAP;

  d.vertex('Passos', STYLE.rowLabel, 0, y, GUTTER, CARD_H);
  for (const { step, x } of columns) d.vertex(html(step.name), STYLE.step, x, y, CARD_W, CARD_H);
  y += CARD_H;

  for (const slice of slices) {
    y += BAND_PAD;
    d.line(STYLE.slice, 0, y, right, y);
    y += BAND_PAD;

    let bottom = y + CARD_H;
    for (const { step, x } of columns) {
      let cardY = y;
      for (const story of step.stories.filter((s) => sliceOf(s) === slice)) {
        const h = storyHeight(story.text);
        d.vertex(html(story.text), STYLE.story, x, cardY, CARD_W, h);
        cardY += h + ROW_GAP;
      }
      bottom = Math.max(bottom, cardY - ROW_GAP);
    }
    d.vertex(html(slice), STYLE.rowLabel, 0, y, GUTTER, CARD_H);
    y = bottom;
  }

  return d.toXml();
}

module.exports = { schema, build };
