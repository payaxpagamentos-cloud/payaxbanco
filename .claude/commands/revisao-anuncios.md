---
description: Revisão das campanhas pagas de um cliente com ajustes propostos (nada é aplicado sem aprovação)
argument-hint: <cliente> [periodo: last_7_days | last_14_days | last_30_days]
---

Revise os anúncios do cliente **$1** no período **$2** (padrão: últimos 14 dias). Siga o `CLAUDE.md`, português do Brasil.

1. Agente `trafego-pago`, depois de ler `clientes/$1/base-da-marca.md` (verba, metas, limites, regras de afiliado).
2. Dados reais:
   - AdWhispr: `list_ad_accounts` → `get_account_performance` / `list_campaigns` (skills `adwhispr-ads:campaign-review` e `adwhispr-ads:wasted-spend-audit`).
   - Supermetrics: `data_query` por campanha e anúncio no período e no anterior; `manage_audits_and_monitors(action="audit")` se disponível.
   - Portal da Agência: saldo de cada campanha e dias restantes (`/api/integracao/clientes/$1/resumo`).
   - Se nada estiver conectado, diga o que falta e peça um export (CSV) à dona.
3. Diagnóstico: o que gasta e não converte, fadiga de criativo (frequência ↑, CTR ↓), campanhas com saldo acabando, oportunidades (escalar o que funciona).
4. Concorrência (opcional, se útil): `find_competitors` + `get_brand_ads` (longevity) para ângulos novos.
5. Salve em `entregas/$1/<hoje>-revisao-anuncios/revisao.md` com tabela de campanhas, diagnóstico e recomendações ordenadas por dinheiro em jogo.
6. Para cada mudança proposta (pausar, ativar, orçamento, público, criativo novo, recarga/saldo): um bloco **🟡 APROVAÇÃO NECESSÁRIA**.
   **Não execute nenhuma** ferramenta que altere conta de anúncio nesta etapa. Só depois de "aprovado" para aquele item.
