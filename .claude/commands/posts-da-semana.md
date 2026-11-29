---
description: Calendário e posts orgânicos da semana de um cliente, prontos para aprovação
argument-hint: <cliente> [AAAA-MM-DD da segunda-feira]
---

Monte os posts da semana para o cliente **$1** (semana que começa em **$2**; se não informada, a próxima segunda-feira). Siga o `CLAUDE.md`, português do Brasil.

1. Use o agente `gerente` para coordenar. Ele lê `clientes/$1/base-da-marca.md` e as entregas das últimas 2 semanas.
2. Agente `social-media`: calendário da semana (formato, tema, objetivo, horário) usando dados do Instagram no Supermetrics, se conectado, e as datas comerciais.
3. Agente `criativos`: roteiros dos Reels/TikToks e textos dos carrosséis.
4. Revisão pelo `gerente` com `marketing:brand-review` contra a base da marca (tom, pode/não pode, #publi/link de afiliado, nada de preço/medida inventado).
5. Salve em `entregas/$1/<data>-posts-semana/`:
   - `calendario.md` (tabela da semana)
   - `01-<dia>-<formato>.md`, `02-...` (um arquivo por post, com o cabeçalho do CLAUDE.md e `status: aguardando-aprovacao`)
6. Apresente o resumo da semana e **um bloco 🟡 APROVAÇÃO NECESSÁRIA** listando os posts. Não publique nem agende nada.
