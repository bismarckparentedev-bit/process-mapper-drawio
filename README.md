# Process Mapper

Editor de diagramas para desktop (Electron) com o **draw.io embutido**, um **chat com IA** e um **servidor MCP local**
para agentes desenharem e editarem diagramas em tempo real: fluxos de processo, BPMN, UML (casos de uso, classes) e mapas de histórias de usuário.

## O que dá para fazer

- Desenhar normalmente no draw.io, dentro de um app de desktop.
- Pedir no chat lateral, em português, algo como “desenhe o fluxo de aprovação de compras em BPMN”. A IA (Claude ou OpenAI, com a sua chave) monta o diagrama na tela.
- Conectar outro agente (Claude Code, Claude Desktop, Cursor…) pelo **MCP** e deixar que ele crie e altere diagramas enquanto você acompanha.
- Voltar a versões anteriores pelo histórico do diagrama.
- Exportar em SVG.

## Ferramentas MCP

Com o app aberto, o servidor responde em `http://127.0.0.1:3456/mcp`. A documentação completa fica no recurso `drawio://docs`.

| Ferramenta | O que faz |
|---|---|
| `get_diagram` / `set_diagram` / `edit_diagram` | Ler, substituir ou editar o XML do diagrama aberto |
| `apply_layout` / `apply_style` | Reorganizar e aplicar estilo |
| `list_versions` / `restore_version` | Histórico de versões |
| `clear_diagram` / `export_svg` | Limpar e exportar |
| Construtores | BPMN (raias e eventos), casos de uso, diagrama de classes, camadas e mapa de histórias, gerados a partir de uma descrição estruturada |

Para conectar o Claude Code:

```bash
claude mcp add --transport http process-mapper http://127.0.0.1:3456/mcp
```

## Como rodar

Precisa do Node.js 20 ou mais novo.

```bash
git clone --recurse-submodules https://github.com/bismarckparentedev-bit/process-mapper-drawio.git
cd process-mapper-drawio
npm install
npm start
```

O draw.io (v30.2.6) entra como submódulo em `drawio-src`. Se o clone foi feito sem `--recurse-submodules`:

```bash
git submodule update --init --depth 1
```

Na primeira vez, abra as configurações do chat e informe a chave da API (Anthropic ou OpenAI). Ela fica guardada só na sua máquina.
Também funciona com as variáveis `ANTHROPIC_API_KEY` ou `OPENAI_API_KEY`.

### Gerar o instalador (Windows)

```bash
npm run build:win
```

O instalador sai em `dist/`, que não vai para o repositório.

## Tecnologias

Electron, draw.io (Apache 2.0), Model Context Protocol (SDK oficial), Express, Zod, SDKs da Anthropic e da OpenAI.

## Estrutura

| Caminho | Conteúdo |
|---|---|
| `src/main.js` | Processo principal do Electron, chat com a IA e ferramentas |
| `src/mcp-server.js` | Servidor MCP local (HTTP) |
| `src/diagram-tools.js` | Ferramentas comuns ao chat e ao MCP |
| `src/builders/` | Geradores de BPMN, UML e mapa de histórias |
| `src/app.html`, `src/chat-renderer.js` | Interface do app e do chat |

---

Projeto de [Bismarck Parente](https://bismarckparentedev-bit.github.io/). O draw.io é da JGraph, sob licença Apache 2.0.
