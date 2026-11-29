---
description: Cadastra um novo cliente da agência (base da marca + pastas de entregas + portal)
argument-hint: <@perfil ou nome> [site ou link da loja]
---

Cadastre um novo cliente da agência: **$ARGUMENTS**. Siga o `CLAUDE.md` e responda em português do Brasil.

1. Defina o `slug`: o perfil sem `@`, minúsculo, só letras, números e hífen (ex.: `@casaorganizacaolazer` → `casaorganizacaolazer`). Se já existir `clientes/<slug>/`, pare e avise.
2. Copie `clientes/_modelo/base-da-marca.md` para `clientes/<slug>/base-da-marca.md` e preencha o cabeçalho.
3. Preencha o que der com fontes reais:
   - Se veio um site/link, leia a página (agente `web-fetch`) para produto, categorias, preços e tom.
   - AdWhispr: `get_my_brand`/`save_my_brand` com o link ou a descrição, depois `find_competitors` — liste **só os concorrentes verificados** na seção 6.
   - Supermetrics: veja se há contas de anúncio/Instagram do cliente conectadas (`data_source_discovery`, `accounts_discovery`) e anote na seção 7.
   - Tudo que não tiver fonte fica **[PREENCHER]**.
4. Crie `entregas/<slug>/aprovacoes.md` (copie o cabeçalho de `entregas/casaorganizacaolazer/aprovacoes.md`).
5. Adicione o cliente à tabela "Clientes ativos" do `CLAUDE.md`.
6. Portal da Agência: diga à dona como cadastrar o cliente com o mesmo `slug` (Portal → Clientes → Novo cliente → Criar acesso). Não crie acessos nem senhas por conta própria.
7. Termine com a lista de perguntas para a dona responder (os [PREENCHER] mais importantes: verba mensal, meta, produtos campeões, o que não pode).

Este comando não publica nem gasta nada.
