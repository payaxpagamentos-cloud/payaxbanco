# PLAY TECH VIP — plataforma de streaming (IPTV de provedor)

Plataforma de TV por assinatura para provedor de internet: canais ao vivo, catálogo sob demanda,
assinaturas com PIX, painel de operação e apps (web/PWA, Android, iOS, Android TV, Samsung, LG).
Em produção com cerca de 20 mil assinantes e 116 canais recebidos do fornecedor em SRT.

Este arquivo é o resumo que basta para começar. Os documentos longos ficam ao lado e devem ser
consultados **só no trecho que a tarefa precisa**: `README.md` (visão geral e configuração),
`SINAL-AO-VIVO.md` (tudo do sinal ao vivo), `INSTALACAO.md` (servidor), `APPS.md` e `LOJAS.md`
(apps e lojas), `ACERVO.md` (catálogo), `ENTREGA.md` (o que foi entregue).

## Tecnologia

- Node 22 (>= 22.13) + Express 5, banco `node:sqlite` (arquivo único), sem framework no front:
  SPA em módulos ES puros (`public/js`), CSS à mão (`public/css/tv.css`).
- Dependências de produção: só `express`, `hls.js` e `qrcode`. Testes com `node:test`.
- Produção em Docker Compose (app + Caddy com HTTPS). O `.env` nunca vai em pacote nem no git.
- Ao vivo: SRT/RTMP do fornecedor → `ffmpeg` em remux (`-c copy`, sem recodificar) → HLS em
  pedaços de 2 s. Custo medido: ~2% de um núcleo e ~60 MB por canal.

## Como rodar

```
npm ci                 # as dependências não vêm no zip
cp .env.exemplo .env   # ajustar TV_SECRET e TV_ADMIN_SENHA
npm run seed           # base de demonstração (opcional)
npm start              # http://localhost:3600  — painel em /admin
npm test               # 223 testes; todos têm de passar
```

## Onde está cada coisa

- `server/index.js`, `server/app.js`, `server/config.js` (toda variável `TV_*`), `server/db.js`.
- `server/routes/`: `auth`, `app` (assinante), `play` (tokens e fontes do player), `conta`,
  `admin*` (painel).
- `server/lib/`: uma preocupação por arquivo. Os mais mexidos:
  - `aovivo.js` — conversão dos canais, canais sempre ligados, descanso, atraso da TV aberta.
  - `monitoramento.js` — de onde veio o travamento (canal, servidor ou internet), com provas.
  - `epg.js`, `programas-canal.js` — grade de programação de várias fontes públicas.
  - `relay.js`, `player.js` — retransmissão HLS, telas simultâneas por plano.
  - `assinaturas.js`, `pix.js` — planos, faturas e cobrança.
  - `sistema.js`, `versoes.js` — atualização por zip pelo painel.
- `public/js/`: `app.js` (rotas da SPA), `inicio-tv.js` (tela inicial e vitrine), `player.js`,
  `ritmo.js` (reserva de vídeo), `zapear.js` (trocar de canal deslizando), `admin*.js` (painel),
  `tv.js` (modo TV com controle remoto), `loja.js` (o que muda dentro dos apps das lojas).
  `public/sw.js` é o service worker.
- `tv-apps/` (Android TV, Samsung Tizen, LG webOS) e `celular-apps/` (Android em Kotlin, iOS em
  Swift). Os apps Android tocam pelo ExoPlayer; iPhone/Safari e as Smart TVs, pelo player nativo.
- `scripts/`: empacotar, instalar, backup, importar canais, logos, grade.
- `test/`: um arquivo por assunto; `ffmpeg-falso.js` e `ffmpeg-parado.js` fazem o papel do ffmpeg.

## Regras de trabalho (combinadas com a dona do projeto)

1. **Nada sobe com falha.** Antes de gerar um pacote: três passadas completas de todos os testes,
   as três sem nenhuma falha. Falha no meio = corrigir e recomeçar as três do zero.
2. **Entrega é por zip.** `bash scripts/empacotar-servidor.sh` gera `dist/PLAYTECHVIP-servidor.zip`
   e carimba `versao.json` (data, com sufixo `-2`, `-3` no mesmo dia). Depois de gerar: extrair,
   comparar arquivo por arquivo com o que foi testado, procurar segredos, rodar os testes de dentro
   do zip e subir o servidor a partir dele. Só então entregar.
3. A instalação é feita pela dona, no painel (Configurações → Sistema), enviando o zip. Leva de
   1 a 3 minutos e o servidor reinicia. Ninguém além dela tem acesso ao servidor.
4. Ela trabalha do celular e manda prints. Responder em português simples, direto, sem jargão.
5. **Tela de Monitoramento enxuta**: três cartões, listas curtas, detalhe dobrado. Não poluir.
6. **Nunca culpar o assinante sem prova.** Diagnóstico de travamento sempre com a evidência.
7. O assinante não pode ver tela que pareça defeito ("Entrando no ar…" foi retirada por isso).
8. Código e comentários em português, com o porquê explicado no comentário, como o resto do código.
9. Ao mudar qualquer arquivo de `public/`, subir `VERSAO` em `public/sw.js`.

## Segurança — não negociável

- Nunca pedir nem aceitar senha, token ou chave por conversa. `.env` é `chmod 600`, fora do git.
- `*.jks` e `key.properties` nunca entram no git nem em pacote (só os `.exemplo`).
- Nunca rodar `docker compose down -v` (apaga banco, vídeos e catálogo).
- Só conteúdo licenciado: nada de listas piratas, catálogo de títulos sem licença, nem extrair
  vídeo do YouTube para o player. Fotos só com licença livre (CC0 / CC BY com crédito na tela).
- `scripts/canais-fornecedor.txt` e os exemplos de `SINAL-AO-VIVO.md` trazem os endereços do sinal
  do fornecedor. Não são senha, mas não devem ser repassados a terceiros.

## Como o ao vivo funciona hoje (números que importam)

- Pedaços de 2 s; lista de 12 pedaços (24 s). O player (hls.js) toca ~20 s atrás da ponta.
- **Conversão sob demanda**: canal liga quando alguém abre e desliga depois de ocioso.
- **Canais sempre ligados** (painel): padrão 10, um número ou "todos"; sobem 6 por rodada de 30 s.
  Sem ninguém assistindo, descansam após 20 min (há opção de 24 horas).
- **TV aberta sempre ligada 24 h** (`TV_AO_VIVO_ABERTA_SEMPRE`, ligado por padrão): canais da
  categoria `aberta` sobem com o servidor, não descansam e vêm na frente da fila.
- **Atraso da TV aberta** (painel: 30, 45 ou 60 s): esses canais guardam mais vídeo e o player
  toca mais atrás, para absorver oscilação — o que os grandes serviços fazem. Vale no navegador;
  nos apps Android/iPhone/TV ainda não.
- **Achado importante**: o Chrome (>= 142) toca HLS nativamente e, nativo, ficava com ~4,6 s de
  reserva em vez de ~19 s. Em navegadores Chromium o player força o hls.js; nativo fica só para
  iPhone/Safari e Smart TV.
- Proteção de sinal com perda: medição por canal e prova de onde a perda aconteceu.

## O que já foi feito (em ordem)

1. Base: configuração, banco, login, perfis; assinaturas, planos, faturas e PIX.
2. Catálogo, canais e grade; player com tokens, retransmissão HLS, vídeo próprio e limite de telas.
3. Painel de operação completo; app do assinante (SPA) com visual de streaming.
4. Modo TV e apps de Samsung, LG, TCL/Android TV; PWA; apps Android e iOS; material das lojas;
   exclusão de conta e política de privacidade (exigências das lojas).
5. Produção: Docker Compose, HTTPS, backup, atualização por zip, revisão de segurança.
6. Ao vivo em SRT/RTMP: conversor, conversão sob demanda, importação dos 116 canais com
   categoria, número e logo.
7. Tela inicial em formato de TV: vitrine dos programas, categorias coloridas, fotos de fundo.
8. Grade de programação publicada sozinha, de várias fontes; fotos de programa conferidas.
9. Trocar de canal deslizando, pelas setas e pelo controle; "assistir na TV" a partir do celular.
10. Monitoramento: origem do travamento com provas, uso de processador por canal, tela enxuta.
11. Canais sempre ligados, descanso, opção 24 horas, proteção contra sinal com perda.
12. 2026.12.09 — atraso da TV aberta no painel; Chrome de volta ao hls.js.
13. 2026.12.10 — TV aberta ligada 24 h; espera sem "Entrando no ar…" (só rodinha e X); vitrine
    da tela inicial desliza com o dedo para os dois lados, mantendo a troca automática de 7 s.
14. 2026.12.11 — apps das lojas (reconhecidos pelo nome do navegador `PlayTechVip-…`): sem preço,
    escolha de plano, PIX, faturas, cadastro, cartazes de filmes nem "Instale o app"; assinatura
    inativa mostra só um aviso. O site continua igual. Topo sem corte em tablet (901–1179 px).
    Material da agência (Sims Tecnologia) montado para Google Play e App Store.
15. 2026.12.14 — política de privacidade e termos de uso com os dados da empresa (razão social,
    CNPJ, endereço, foro de São Paulo/SP, atendimento por e-mail, servidores próprios).
16. 2026.12.16 — ajustes pedidos pela agência nos apps nativos (não mexe no servidor): saiu a
    tela que perguntava o endereço e o botão "Trocar o endereço do servidor" (Android, Android TV
    e iPhone) — cada app abre só o servidor gravado nele; iPhone ganhou `PrivacyInfo.xcprivacy`;
    "iptv" fora das palavras-chave. Android em versionCode 2.

## Pendências

- Confirmar em produção: Globo ainda trava no Chrome de um assinante de teste? Atraso em 30 s?
- Velocidade da porta de rede do servidor (define se cabem os 116 canais ligados 24 h).
- Precisam de decisão ou investimento: várias qualidades por canal (ABR, pede GPU/CPU), CDN ou
  segundo servidor, sinal redundante, atraso também nos apps Android/iPhone/TV.
- A tela de entrada do **site** ainda mostra imitações de cartazes de filmes de estúdio
  (`cartazes-demo.js`); falta a dona decidir tirar.
- Lojas e cadastro: D-U-N-S, resposta da Samsung, cadastro de vendedor na LG. (A política de
  privacidade e os termos já estão com os dados da empresa; se um dia a cobrança passar pelo IXC,
  acrescentar isso nas duas páginas.)
- Propostos e não aprovados: página `/baixar` e login na TV por QR code.
- Canal Sony demora a entrar; fotos de programa marcadas "a conferir" no painel.

## Verificações no navegador

Além de `npm test`, cada pacote passa por roteiros com Chromium de verdade (Playwright) e ffmpeg
de verdade: monitoramento, 24 horas, grade, sinal com perda, canais no ar, atraso e um roteiro
geral (celular com toque, computador, TV com controle, vitrine). Esses roteiros **não estão no
repositório**; uma cópia vai na pasta `verificacoes-navegador/` do `streaming.zip`. Eles usam
caminhos da máquina onde foram escritos e bases de demonstração que precisam ser recriadas
(`npm run seed`) — servem de referência, não rodam sem ajuste.

Lição dos roteiros: usar **uma conexão só** com o navegador para os gestos de toque. Abrir uma a
cada gesto fazia o navegador perder, de vez em quando, o toque seguinte — parecia defeito do app
e não era.
