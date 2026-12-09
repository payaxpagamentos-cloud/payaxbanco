# Canais ao vivo: receber o sinal do fornecedor

Como o sinal do fornecedor (RTMP ou SRT) vira canal tocando no celular, na TV e no navegador.

---

## O que mandar para quem fornece o sinal

Copie e mande este pedaço:

> **O que precisamos para colocar os canais no ar**
>
> 1. **Protocolo**: SRT de preferência, RTMP também serve.
> 2. **Se for SRT**: nós conectamos em vocês (`caller`) ou vocês empurram para nós (`listener`)?
>    Qual porta? Tem `passphrase` ou `streamid`?
> 3. **Codec**: **H.264 (vídeo) + AAC (áudio)**. É o que toca em todo aparelho sem recodificar.
>    H.265 funciona, mas Smart TV e iPhone antigos não abrem.
> 4. **A lista de canais**: nome, número e o endereço de cada um.
> 5. **Banda de upload** do servidor de origem.

### Por que SRT é melhor que RTMP

| | RTMP | SRT |
|---|---|---|
| Perda de pacote na rede | engasga, congela | recupera sozinho (ARQ) |
| Atraso | 2 a 5 s | 0,5 a 2 s, ajustável |
| Codec | só H.264 + AAC | H.264, H.265, AAC, Opus |
| Criptografia | não tem | AES-128/256 nativo |
| Situação | tecnologia da era do Flash | padrão atual de contribuição |

RTMP funciona e está aceito aqui. Mas se o fornecedor puder escolher, peça SRT — num enlace
com perda, é a diferença entre o canal travar e o canal não travar.

---

## O que a plataforma faz com o sinal

Nem RTMP nem SRT tocam em navegador, celular ou TV. Então, para cada canal ligado, o servidor
mantém um `ffmpeg` conectado na origem **convertendo para HLS**, que é o formato que todo
aparelho abre.

A conversão é **remux** (`-c copy`) sempre que dá:

- os mesmos quadros saem do outro lado — **a qualidade é exatamente a da origem**;
- o gasto de processador é quase zero (~1,8% de um núcleo).

### Quando o sinal não vem perfeito

Copiar **cegamente** quebra canal que vem bom, e era o que a plataforma fazia:

| O que vem da origem | O que a plataforma faz | Custo |
|---|---|---|
| Vídeo H.264 ou H.265 | copia | ~1,8% de um núcleo |
| Áudio AAC ou MP3 | copia | — |
| **Áudio AC-3, E-AC-3, MP2, Opus** | **converte para AAC** | **~1% de um núcleo** |
| Vídeo MPEG-2 ou outro | recusa, e explica no "Testar" | — |

A linha do meio é a que importa na prática. **AC-3 é comum em TV aberta brasileira**, e o
Android e o Chrome não tocam AC-3 dentro de HLS: o canal sairia **mudo**. Converter só o áudio
custa cerca de 1% de um núcleo e faz o canal tocar em todo aparelho — não há motivo para não
fazer, e por isso é automático.

Vídeo é outra conversa: recodificar custa quase **um núcleo inteiro por canal**, contra 1,8% do
remux. Com 116 canais isso não cabe em servidor nenhum, então fica desligado por padrão. Para
ligar num servidor com folga: `TV_AO_VIVO_RECODIFICAR_VIDEO=1`.

Quem decide é o **teste de sinal**: ele guarda os codecs de cada canal, e a conversão usa o que
ficou guardado. Por isso o `testar-canais.js` vem antes de pôr os canais no ar — sem ele, a
plataforma copia tudo, que é o comportamento seguro mas não o melhor.

O assinante nunca vê o endereço da origem: ele recebe o endereço da plataforma, com token
assinado por tela, que expira.

### Custo medido por canal

Medido neste projeto, com sinal real de 720p a 3 Mbps:

| | por canal |
|---|---|
| Processador | **~1,8% de um núcleo** |
| Memória | **~57 MB** |
| Disco | só os segundos que estão na lista (poucos MB) |
| Tempo até entrar no ar | **~6 s** (ver abaixo), ou na hora se for canal quente |

Quem limita é a **memória**, não o processador: 60 canais pesam cerca de 3,5 GB de RAM e pouco
mais de um núcleo. O teto está em `TV_AO_VIVO_MAX=60`; suba ou desça conforme a RAM do servidor.

A **banda de saída** é outra conta, e é a que manda: cada assinante assistindo consome o bitrate
do canal. 3 Mbps × 300 assinantes = 900 Mbps de upload.

### Por que o canal frio demora alguns segundos

O ffmpeg escreve a lista assim que fecha o **primeiro** pedaço, com 4 segundos de vídeo dentro.
Entregar o canal nesse instante é tentador — e foi o que a plataforma fazia. O resultado era o
canal **travando**: o player ficava colado na ponta, sem reserva, correndo atrás de um processo
que produz 4 segundos a cada 4 segundos. Qualquer oscilação da rede do celular parava a imagem.

O HLS (RFC 8216) recomenda começar a tocar a **três pedaços da ponta**, e o hls.js procura
exatamente isso (`liveSyncDurationCount: 3`). Com um pedaço na lista, não há de onde tirar.

Então a plataforma espera **três pedaços** antes de entregar o canal. Com pedaços de 2 segundos
isso dá 6 segundos de folga e ~6 segundos de espera — metade do que era com pedaços de 4 s,
medido nesta bancada: 13,6 s contra 6,5 s. Canal morno (visto nos últimos 5 minutos) entra na
hora, porque a folga já existe.

### Canais que nunca esfriam

**A TV aberta fica sempre ligada.** Todo canal de categoria *TV aberta* converte 24 horas: sobe
quando o servidor liga (antes de qualquer assinante abrir o app), não desliga no descanso da
madrugada e vem na frente da fila dos sempre ligados. São os canais que todo mundo abre primeiro,
e neles a espera de um canal frio parece defeito. Eles contam na quantidade escolhida em
**Configurações → Canais sempre ligados**: com "10 no total" e 7 canais de TV aberta, entram
mais os 3 mais assistidos. `TV_AO_VIVO_ABERTA_SEMPRE=0` desliga a regra. Canal de TV aberta com
tratamento de imagem fica de fora (recodificar custa um núcleo inteiro).

Enquanto um canal desligado sobe, o assinante vê só a rodinha de carregamento e um X para sair —
nenhum texto explicando o funcionamento da plataforma.

Sob demanda economiza memória, mas cobra o preço justamente nos canais mais vistos: quem abre a
Globo espera o canal subir toda vez que ele esfriou. `TV_AO_VIVO_QUENTES` resolve isso — os
números listados ficam convertendo sempre e abrem **na hora**:

```
TV_AO_VIVO_QUENTES=2,4,5,7,9,11,13
```

São os sete da TV aberta, ~400 MB de memória, e cobrem a maior parte do que a casa assiste. O
teto `TV_AO_VIVO_MAX` continua valendo para eles, com cinco vagas sempre reservadas para quem
abrir um canal qualquer.

Medido nesta bancada:

| | antes | depois |
|---|---|---|
| Lista liberada ao player | 3,6 s, com **1** pedaço | 11,7 s, com **3** pedaços |
| Folga de vídeo na entrada | 4 s | **12 s** |
| Pedaços guardados além da lista | 1 (4 s) | **6 (24 s)** |

A última linha é um segundo defeito, independente: o ffmpeg apagava o pedaço quase na hora em
que ele saía da lista. O player que ficasse dois pedaços atrás — comum em rede de celular —
pedia um arquivo já apagado, levava 404 e parava de vez. Guardar seis a mais custa uns 9 MB por
canal convertendo.

Os dois valores são ajustáveis: `TV_AO_VIVO_PEDACOS_INICIO` e `TV_AO_VIVO_PEDACOS_GUARDADOS`.

### Quando ligar canais demais estraga os que já estão no ar

Cada canal ligado é um sinal de 3 a 6 Mbps **entrando** no servidor o tempo todo. O caminho de
entrada (o link do servidor, ou a saída do fornecedor) tem um limite, e quando a soma dos sinais
passa dele os pacotes começam a se perder — de todos os canais, não só do último. Na tela do
assinante isso é imagem quadriculada, verde ou preta, em todos os canais ao mesmo tempo, com o
processador e a memória do servidor sobrando.

A plataforma mede isso e se protege sozinha:

- **A medida.** O ffmpeg avisa cada pacote que o SRT não conseguiu recuperar (`RCV-DROPPED` e
  `Packet corrupt`). Os avisos são contados por canal, segundo a segundo. Em Monitoramento, o
  canal aparece em "Canais com problema" como "sinal com perda"; o cartão "Canais convertendo"
  mostra quantos Mbps de sinal estão entrando; e "Servidor nas últimas 24 horas" tem o gráfico da
  entrada, hora a hora.
- **Perda no caminho não é sinal corrompido na origem.** `RCV-DROPPED` é pacote que se perdeu
  entre o fornecedor e o servidor. `Packet corrupt` sem `RCV-DROPPED` é sinal que já saiu
  quebrado de quem o gera: fica anotado no canal ("sinal corrompido na origem") e nunca muda a
  quantidade de canais ligados.
- **Onde a perda aconteceu.** Um canal só com perda é defeito daquele sinal no fornecedor.
  Vários ao mesmo tempo (pelo menos 3, e pelo menos 1 em cada 10 dos ligados) é o caminho. O
  Monitoramento diz então se o servidor recebeu os pacotes e descartou (contador `RcvbufErrors`
  do sistema — a perda foi dentro dele) ou se não registrou descarte nenhum (a perda foi antes
  dele: link de entrada ou fornecedor), e com quantos Mbps entrando isso aconteceu. Esse número é
  o que se leva ao datacenter ou ao fornecedor.
- **A proteção.** Com perda em vários canais ao mesmo tempo, a plataforma para de ligar canais
  sempre ligados e volta à quantidade com que o sinal estava inteiro, desligando do fim da fila
  (os menos assistidos) os que ninguém está vendo. Se a perda continua, desliga mais 3 por
  rodada, nunca abaixo de 10 (`TV_AO_VIVO_SINAL_PISO`). Canal com assinante assistindo nunca é
  desligado, e os que saíram continuam abrindo normalmente quando alguém escolhe.
- **A nova tentativa.** Depois de 30 minutos com o sinal inteiro ela tenta ligar mais, de 2 em 2
  canais; se a perda voltar, sai na hora o que entrou por último e a espera triplica (1h30,
  4h30, até 6 h). Mudar a quantidade em Configurações → Canais ao vivo recomeça do zero.

O Monitoramento só mostra o cartão vermelho do sinal enquanto há perda geral ou a proteção está
segurando a quantidade de canais; depois, fica uma linha com o que houve nas últimas 24 horas.

---

### Atraso dos canais de TV aberta

Todo canal toca 20 s atrás do ar: é o vídeo que o aparelho guarda adiantado para atravessar uma
oscilação sem parar a imagem. Em **Configurações → Canais ao vivo → Atraso dos canais de TV
aberta** dá para aumentar essa distância para 30, 45 ou 60 s só nos canais de categoria *TV
aberta* — é o que os serviços das emissoras fazem no ao vivo pela internet.

- A lista desses canais passa a guardar o atraso mais 14 s (com 30 s, 22 pedaços em vez de 12).
  São uns 15 MB a mais de disco por canal.
- Vale para quem assiste pelo navegador (computador e celular Android), onde quem toca é o
  hls.js. No iPhone e nos aplicativos de Android e de TV, quem escolhe a distância é o player
  do próprio aparelho, e ali nada muda.
- Ao salvar uma mudança, os canais de TV aberta que estão no ar reiniciam (o tamanho da lista é
  decidido quando a conversão liga). Quem estava assistindo volta sozinho em alguns segundos.
- Canal que acabou de ligar não tem 30 s gravados: começa perto do ar e toca a 95% da
  velocidade até juntar a reserva (uns 3 s por minuto). O mesmo cuidado vale para qualquer canal
  frio, até a reserva de 9 s.
- Depois de um travamento, o player desses canais volta para a distância combinada, e não para
  a ponta do ao vivo, onde não haveria reserva nenhuma.
- O preço é o gol aparecer esse tanto depois da TV de antena.

## Conversão sob demanda (é o que faz 116 canais caberem)

O servidor **não** converte os 116 canais o tempo todo. Converte **só os que alguém está
assistindo naquele momento**, e desliga cada um depois de 5 minutos sem ninguém.

Por que isso não é detalhe:

| | Todos ligados 24 h | Sob demanda |
|---|---|---|
| Memória | 116 × 57 MB = **6,6 GB** | ~40 canais vistos ao mesmo tempo = **2,3 GB** |
| Processador | ~2 núcleos | ~0,7 núcleo |
| Banda **entrando** | ~350 Mbps, dia e noite | só a dos canais em uso |
| Banda entrando por dia | **~3,7 TB**, mesmo de madrugada | uma fração disso |

Como fica para o assinante:

- canal **frio** (ninguém via): entra no ar em ~6 s — o app mostra que está entrando no ar;
- canal **quente** (`TV_AO_VIVO_QUENTES`): entra **na hora**, sempre;
- canal **morno** (alguém viu nos últimos 5 minutos): entra **na hora**;
- zapear entre canais que a casa costuma ver é instantâneo, porque eles ficam mornos.

Para desligar esse comportamento e deixar tudo sempre ligado, `TV_AO_VIVO_SOB_DEMANDA=0` — mas
só com a memória e a banda da tabela acima sobrando.

---

## Importar a lista do fornecedor de uma vez

A lista chega num texto assim:

```
001 - TV_APARECIDA
Input: srt://45.190.156.152:5000?streamid=#!::r=TV_APARECIDA,m=request latency=2000
```

Salve esse texto num arquivo e rode **no servidor**:

```bash
cd /opt/playtechvip
node scripts/importar-canais.js scripts/canais-fornecedor.txt            # só mostra o que faria
node scripts/importar-canais.js scripts/canais-fornecedor.txt --gravar   # cria os canais
```

Sem `--gravar` ele não toca no banco: lê, confere todos os endereços, mostra quantos canais há
em cada categoria e o que corrigiu. Os canais entram **desligados** — teste antes de ligar.

Ele já faz:

- **número e nome** como na lista (`TV_APARECIDA` vira `TV Aparecida`, `TELE_CINE_FUN` vira
  `Telecine Fun`);
- **categoria** pelo nome (infantil, esportes, filmes, notícias, documentários…);
- **classificação indicativa** nos canais adultos, que já nascem fora do perfil infantil;
- **conserto do endereço** (abaixo).

### O que ele conserta no endereço, e por quê

O endereço que o fornecedor manda vem com dois erros que quebram o canal:

```
veio: srt://45.190.156.152:5000?streamid=#!::r=GLOBO_HD,m=request latency=2000
vai : srt://45.190.156.152:5000?streamid=#!::r=GLOBO_HD,m=request&latency=2000000
```

1. **O espaço antes de `latency`.** Sem o `&`, o ` latency=2000` entra junto no `streamid`, a
   origem não reconhece o nome do canal e recusa a conexão. O erro apareceria como "a origem não
   respondeu", e ninguém adivinharia a causa.
2. **`latency=2000` em milissegundos.** O SRT conta em milissegundos (2000 = 2 s); o ffmpeg conta
   em **microssegundos**. Ao pé da letra, `latency=2000` são 2 ms de buffer — o canal picotaria a
   cada oscilação da rede. Vira `2000000`, que é os 2 s que o fornecedor quis dizer.

---

## Passo a passo no painel

1. **Operação → Canais → Novo canal**
2. Em "Como este canal chega", escolha **"Sinal ao vivo em RTMP ou SRT"**
3. Cole o endereço que o fornecedor passou:
   - `rtmp://origem.do.fornecedor/live/canal1`
   - `srt://10.20.0.9:9000?mode=caller`
4. Deixe **"Canal no ar para os assinantes" desmarcado** por enquanto
5. Salve e clique em **"Testar"** — ele conecta, lê os codecs e responde uma destas coisas:
   - *"Sinal pronto para converter sem perda: H264 1280x720 30fps + AAC."* → pode ligar
   - *"O vídeo vem em H.265…"* → funciona, mas aparelho antigo não abre; vale pedir H.264
   - *"O áudio vem em AC-3…"* → peça AAC, ou o canal sai sem som em parte dos aparelhos
   - *"A origem não respondeu…"* → endereço errado, firewall, ou o sinal não está no ar
6. **Editar → marque "Canal no ar"** → a conversão sobe na hora
7. Em poucos segundos a etiqueta muda para **"convertendo"** e **"sinal ok"**
8. **"Prévia"** abre o canal no player do painel, sem gastar tela do plano

### O que as etiquetas querem dizer

| Etiqueta | O que é |
|---|---|
| `convertendo` + `sinal ok` | está tudo certo, o canal está no ar |
| `conectando` | a conversão subiu e ainda não escreveu o primeiro pedaço |
| `conversão parada` + `sinal com falha` | a origem caiu; passe o mouse na etiqueta para ver o erro |
| `aguardando sinal` | o canal existe mas ninguém cadastrou o endereço |

Canal cuja origem cai **reconecta sozinho**, esperando cada vez um pouco mais (2 s, 4 s, 8 s…
até 1 minuto), para não martelar um sinal que está fora do ar. A linha de baixo mostra quantas
tentativas já houve.

---

## Detalhes que evitam dor de cabeça

- **Testar um canal que já está no ar não toca na origem.** Ele lê o pedaço que a nossa própria
  conversão acabou de escrever. Isso é de propósito: muito fornecedor aceita **uma conexão por
  sinal**, e abrir uma segunda derrubaria o canal no ar justamente quando a operação foi olhar.
- **A pasta `data/ao-vivo` não precisa de backup.** É descartável e se refaz sozinha. Os pedaços
  antigos são apagados conforme saem da lista — ao vivo não guarda histórico.
- **Trocar o endereço de um canal derruba e sobe a conversão de novo**, porque o processo só
  conhece o endereço com que subiu. São alguns segundos fora do ar.
- **Reiniciar o servidor devolve todos os canais ao ar sozinho**, sem ninguém clicar em nada.
- **Endereço de rede interna é aceito** (`rtmp://192.168.0.10/...`). A origem costuma ficar no
  data center do próprio provedor, e quem cadastra aqui é a operação, não o assinante.
- **Teto de canais**: passando de `TV_AO_VIVO_MAX`, os canais além do teto ficam marcados com
  falha e um recado dizendo exatamente isso, em vez de a máquina inteira ficar sem memória.


---

## Estado da implantação (27/11/2026)

O que está no ar, medido e conferido no servidor do provedor:

| | |
|---|---|
| Canais do fornecedor | **116**, todos respondendo (0 falhas no teste) |
| Vídeo | **116 em H.264** — nenhum H.265 |
| Áudio | **116 em AAC** — nenhum precisa de conversão |
| Resolução | 74 em 1280x720, 42 em 1920x1080, todos 30fps |
| Logos | **todos**, menos os dois canais próprios da casa |
| Numeração | aberta na antena de SP (2 Cultura … 13 Band); fechada na grade da Claro SP |

Como o sinal vem limpo em todos, a conversão é **remux puro** em todo canal: ~1,8% de um
núcleo cada, qualidade idêntica à origem, e toca em todo aparelho — inclusive Smart TV e iPhone
antigos.

### Ajustes aplicados no `.env` deste servidor

```
TV_AO_VIVO_QUENTES=2,4,5,7,9,11,13     # a TV aberta não esfria: abre na hora
TV_AO_VIVO_MAX=70                      # teto de canais convertendo ao mesmo tempo
```

Para conferir o que está valendo:  `grep TV_AO_VIVO /opt/playtechvip/.env`

### O que ficou em aberto

**Grade de programação (EPG).** A partir da versão 2026.12.04-3 a plataforma publica a grade
sozinha. Servidor que não tem endereço de grade cadastrado ganha, ao subir, seis arquivos XMLTV
públicos e gratuitos (epgshare01 e open-epg, grade dos canais brasileiros), baixa todos, junta e
liga cada canal ao de mesmo nome que tiver a programação mais cheia. A busca se repete de 6 em 6
horas; importação que falha não apaga nada.

Medido no banco com os 116 canais: **103 ficam com a grade completa** (TV aberta inteira, esportes,
filmes, séries, notícias, infantis), de hoje à meia-noite até uns quatro dias à frente. O que já
passou fica guardado por sete dias, então o Guia vai ganhando "Ontem" e os dias anteriores com o
servidor no ar. Ficam sem grade os canais que nenhuma fonte pública traz: os canais próprios em
laço (Chaves, Chapolin, Animes, Clássicos, câmeras de A Fazenda) e os que as fontes dão
como "canal não disponível" (Comedy Central, Nickelodeon, Nick Jr., MTV, MTV Pop, Baby TV). No
Guia eles aparecem como "Programação ao vivo, 24 horas", e o toque abre o canal.

O que é bom saber sobre essas fontes:

- **Não há contrato com elas.** São serviços de terceiros, mantidos por voluntários. Podem sair do
  ar, mudar de endereço ou vir com um canal vazio num dia — por isso são várias, e a plataforma
  troca o canal de fonte sozinha quando a dele vem vazia. Uma fonte que estava com os horários
  deslocados no dia do teste (epg.pw anunciava o jornal da manhã às quatro da tarde) ficou de fora.
- **A grade oficial do fornecedor do sinal continua sendo o melhor caminho**: é a que corresponde
  exatamente ao que está sendo transmitido. Quando ele entregar o endereço, é só trocar em
  **Configurações → Grade de programação (EPG)** — um endereço por linha — e tocar em **Importar a
  grade agora**. Dá para manter as públicas embaixo, completando o que a oficial não trouxer.
- Apagar os endereços desliga a busca; eles não voltam sozinhos. `TV_GRADE_PADRAO=0` no `.env`
  impede que sejam cadastrados num servidor novo, `TV_GRADE_FONTES` troca a lista e
  `TV_GRADE_HORAS` muda o intervalo.

A importação liga os canais à grade pelo nome (o que foi preenchido à mão em "identificador na
grade" não é trocado enquanto esse identificador trouxer programas), e o aviso diz quantos
programas entraram e em quantos canais. Canal que não casou pelo nome recebe o identificador à
mão, em Canais → editar; a grade de um canal também pode ser digitada no painel, programa por
programa.

Pela linha de comando, para ver o que um arquivo traz:

```bash
cd /opt/playtechvip
sudo docker compose exec app node scripts/epg-mapear.js --listar <url>   # ver o que o arquivo traz
sudo docker compose exec app node scripts/epg-mapear.js <url>            # casar e importar
```

**Com a grade no ar, o carrossel da tela inicial muda sozinho**: em vez dos programas em
destaque, passa a anunciar o que cada canal está passando naquele momento ("Jornal Hoje · Globo ·
até 14:45"), com o botão "Assista agora" abrindo o canal. A TV aberta vai na frente. A foto é a
do programa de mesmo nome em Destaques e home → Fotos dos programas; sem foto, o quadro leva o
logo do canal. Sem grade, o carrossel continua como era.

**Dimensionamento para a base inteira.** A máquina atual (7 GB de RAM, 4 núcleos) atende um
piloto de algumas centenas de assinantes simultâneos. O limite não é o processador nem a
conversão: é a **banda de saída**, que é física do link. Com a mistura de 720p e 1080p desta
grade, mil pessoas assistindo ao mesmo tempo pedem cerca de 3,7 Gbps. Para a base de 20 mil, o
caminho é servidor de borda ou CDN — a plataforma já separa origem de entrega para isso.

**Dois canais próprios** (PLAY Destaques e PLAY Cinema) estão desligados, aguardando o conteúdo
da casa. Eles vêm da instalação com sinal de demonstração; quando forem montados de verdade, é
só trocar o endereço e religar.
