# Entregas

Tudo que os agentes produzem, por cliente e data:

```
entregas/<cliente>/
  aprovacoes.md                      registro de aprovações e execuções
  AAAA-MM-DD-posts-semana/           /posts-da-semana
  AAAA-MM-DD-revisao-anuncios/       /revisao-anuncios
  AAAA-MM-DD-relatorio-semanal/      /relatorio-semanal
```

Cada arquivo começa com o cabeçalho (`cliente`, `tipo`, `data`, `status`, `agente`) descrito no `CLAUDE.md`.
Status: `rascunho` → `aguardando-aprovacao` → `aprovado` → `publicado` / `no-ar` (ou `descartado`).
