# ViolentMonkeyScriptPersonal

Coleção pessoal de userscripts para o [Violentmonkey](https://violentmonkey.github.io/).

## Scripts

| Script | Descrição | Instalar |
| --- | --- | --- |
| [`x-remove-tco.user.js`](scripts/x-remove-tco.user.js) | Remove o encurtador `t.co` no X/Twitter interceptando as respostas JSON da API (com fallback via `GM_xmlhttpRequest`) e substituindo os links visualmente e no clique. | [Instalar (Raw)](https://raw.githubusercontent.com/ElysiumREV/ViolentMonkeyScriptPersonal/main/scripts/x-remove-tco.user.js) |

## Hooks do Git (`ggshield`)

Este repositório usa `.githooks/` como `core.hooksPath` local para rodar o `ggshield` **apenas no `pre-push`** (sem `pre-commit`). Ao clonar em outra máquina, ative com:

```bash
git config core.hooksPath .githooks
```
