---
description: Relatório semanal (pago + orgânico + saldo) de um cliente com a próxima ação
argument-hint: <cliente>
---

Faça o relatório semanal do cliente **$1** (semana passada, segunda a domingo, comparada com a anterior). Siga o `CLAUDE.md`, português do Brasil.

1. Agente `relatorios`. Resolva as datas com `mcp__Supermetrics_Marketing_Analytics__get_today`.
2. Puxe os números reais: anúncios (Supermetrics `data_query` e/ou AdWhispr `get_account_performance`), Instagram (Supermetrics `instagram_insights`) e
   Portal da Agência (`/api/integracao/clientes/$1/resumo`: saldo da carteira, saldo e dias restantes de cada campanha).
3. Se houver métricas diárias novas das campanhas, envie ao portal (`POST /api/integracao/clientes/$1/metricas`) para o cliente ver os números atualizados.
4. Escreva com a estrutura do agente `relatorios` (resumo em 3 linhas, tabela semana × semana anterior, destaques, saldo, uma próxima ação) — use `marketing:performance-report` como apoio.
5. Salve em `entregas/$1/<hoje>-relatorio-semanal/relatorio.md`.
6. Se a próxima ação envolver gasto (ex.: recarga, mais saldo numa campanha) ou publicação, mostre o bloco **🟡 APROVAÇÃO NECESSÁRIA**.
   Não envie o relatório ao cliente sem aprovação.
