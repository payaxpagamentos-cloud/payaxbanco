# App PAY AX (Área do Cliente) para iPhone e Android

O app é a mesma Área do Cliente de `payax.com.br/cliente`, empacotada para as lojas com o Capacitor. As telas
vêm dentro do app (pastas `cliente/` e `comum/`) e falam com o servidor pela internet
(`https://payax.com.br/cliente/api`).

O que só existe no app:

- Desbloqueio com Face ID ou digital: depois do primeiro login, o app pergunta uma vez. Fora do app por mais
  de 1 minuto, pede de novo.
- PDF do boleto e arquivos CSV vão para a janela de compartilhar do celular (Salvar em Arquivos, WhatsApp,
  e-mail).
- Ficha do boleto e páginas do servidor abrem no navegador dentro do app.
- Botão Voltar do Android fecha a janela aberta, depois o menu, depois volta de tela.
- A sessão não vai para cópias de segurança do celular nem passa para outro aparelho.

Identificação nas lojas: `br.com.payax.cliente`. Nome na tela do celular: PAY AX.

## Pastas

| Caminho | O que é |
|---|---|
| `fonte/nativo.js`, `fonte/nativo.css` | Ponte entre as telas e o celular (biometria, compartilhar, links, Voltar, entalhe) |
| `scripts/montar.mjs` | Monta `www/` a partir de `cliente/` e `comum/` |
| `assets/` | Ícone e tela de abertura em alta resolução (gerados a partir do desenho da marca) |
| `android/`, `ios/` | Projetos nativos |
| `loja/fotos/` | Fotos de tela para as lojas (dados de demonstração) |
| `../../codemagic.yaml` | Compilação na nuvem (o iPhone só compila em Mac) |

## Comandos (dentro de `pagamentos/app/`, Node 24)

```bash
npm ci
npm run montar        # monta www/ (API em produção)
npx cap sync          # copia www/ e os plugins para android/ e ios/
npm run android       # APK de teste (precisa do Android SDK)
npm run icones        # refaz ícones e tela de abertura a partir de assets/
```

Para testar com um servidor local: `PAYAX_APP_API=http://IP-DO-COMPUTADOR:3600/cliente npm run montar`. O
servidor precisa aceitar a origem do app: `PAYAX_APP_ORIGENS` (padrão `capacitor://localhost,https://localhost`).

## Atenção nas atualizações

- Mudança em `cliente/` ou `comum/` só chega a quem usa o app quando sair uma versão nova do app nas lojas.
  O site recebe na hora; o app, não.
- O servidor precisa continuar aceitando as versões antigas do app: não remover nem mudar rota da API da Área
  do Cliente sem pensar em quem ainda não atualizou.
- O servidor só aceita o app a partir do pacote que tem o `PAYAX_APP_ORIGENS` (dezembro de 2026). Instale esse
  pacote antes de testar o app.

---

# Publicar nas lojas: passo a passo

## 1. Contas (uma vez)

1. **Número D-U-N-S da PAY AX BRASIL LTDA.** As duas lojas pedem para conta de empresa. É gratuito; a Apple
   tem uma página para consultar ou pedir. Leva alguns dias.
2. **Apple Developer Program como organização** (US$ 99 por ano), em nome da PAY AX BRASIL LTDA. A Apple exige
   que app de serviço financeiro seja publicado pela empresa que presta o serviço, não por pessoa física.
3. **Google Play Console como organização** (taxa única de US$ 25). Conta pessoal nova precisa de teste
   fechado com 12 pessoas por 14 dias antes de publicar; conta de organização não. Serviços financeiros
   também pedem conta de organização.
4. **Codemagic** (codemagic.io): entrar com o GitHub e adicionar o repositório. Ele lê o `codemagic.yaml`.

## 2. Ligar o Codemagic à Apple (uma vez)

1. App Store Connect → Usuários e Acesso → Integrações → API do App Store Connect → gerar chave de equipe com
   acesso **App Manager**. Baixar o arquivo `.p8` (só baixa uma vez) e anotar o Issuer ID e o Key ID.
2. Codemagic → Team settings → Integrations → Developer Portal → Manage keys → adicionar a chave com o nome
   exato **PAY AX App Store Connect** (o `.p8`, Issuer ID e Key ID entram só nessa tela).
3. Codemagic → Team settings → Code signing identities → iOS certificates → gerar o certificado de
   distribuição pela própria tela.
4. App Store Connect → Apps → novo app: plataforma iOS, nome, idioma português (Brasil), identificador
   `br.com.payax.cliente`.

## 3. Chave de envio do Android (uma vez)

A Google Play assina o app com a chave dela; a PAY AX só precisa de uma chave de envio. Pode ser criada no
servidor (confira antes: `ls /etc/payax/pagamentos.env /root/ssl-ov/`). O comando pede uma senha duas vezes:
guarde essa senha, ela vai no Codemagic.

```bash
mkdir -p /root/app-chave && cd /root/app-chave && openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -keyout k.pem -out c.pem -subj "/CN=PAY AX Brasil Ltda/O=PAY AX Brasil Ltda/C=BR" && openssl pkcs12 -export -inkey k.pem -in c.pem -name payax -out payax-envio.p12 && rm -f k.pem c.pem && ls -l payax-envio.p12
```

1. Baixar o arquivo para o computador (como os pacotes, pelo `scp`, ao contrário) e guardar uma cópia em
   lugar seguro.
2. Codemagic → Team settings → Code signing identities → Android keystores → enviar `payax-envio.p12`,
   senha, apelido `payax`, mesma senha na chave, nome de referência **payax_upload**.
3. Apagar do servidor: `rm -rf /root/app-chave`.

## 4. Compilar

1. Codemagic → o repositório → Start new build → branch `claude/awesome-hawking-11sx73`.
2. **App PAY AX - iPhone**: compila e já manda para o TestFlight. No iPhone, instale o app TestFlight e
   teste antes de mandar para revisão.
3. **App PAY AX - Android**: gera o `.aab` para baixar no fim da compilação. A primeira vez ele entra à mão
   na Play Console: Testar e lançar → Teste interno → Criar versão → enviar o `.aab`.
4. Versão nova: mude `PAYAX_VERSAO` no `codemagic.yaml` (ex.: `1.0.1`). O número de compilação sobe sozinho.

## 5. Acesso para os revisores

As duas lojas testam o app por dentro e pedem um login. Crie no Backoffice um acesso só para isso:

- Perfil **consulta** (só vê, não emite boleto nem mexe em cadastro).
- **Sem** autenticação em duas etapas (o revisor não tem o celular de vocês).
- O e-mail e a senha entram só nos campos de revisão da App Store Connect e da Play Console.

Texto para o campo de observações da revisão:

```
O app é a Área do Cliente da PAY AX, processadora de pagamentos: empresas clientes emitem boletos e acompanham recebimentos e transferências. As contas são abertas pelo site payax.com.br, depois de análise cadastral; o app não cria contas. O acesso de demonstração é somente leitura.
```

## 6. Textos da loja (prontos para copiar)

**Nome:** `PAY AX` (se a App Store disser que o nome já existe, use `PAY AX Pagamentos`)

**Subtítulo (App Store, até 30 caracteres):** `Boletos e recebimentos`

**Descrição curta (Google Play, até 80 caracteres):**

```
Emita boletos e Bolepix e acompanhe recebimentos e transferências.
```

**Descrição:**

```
Área do Cliente da PAY AX no celular.

Para empresas clientes da PAY AX acompanharem a cobrança do dia a dia:

• Emita boletos e Bolepix (boleto com QR Code PIX).
• Veja a situação de cada boleto: em aberto, pago, vencido ou cancelado.
• Baixe o PDF do boleto e envie para quem vai pagar, por WhatsApp ou e-mail.
• Copie o link do boleto para o pagador.
• Acompanhe o extrato e as transferências para a conta da sua empresa.
• Exporte relatórios em CSV.
• Gerencie os acessos da sua equipe.
• Proteja a conta com autenticação em duas etapas e abra o app com Face ID ou digital.

Para usar o app, sua empresa precisa ser cliente PAY AX. Abra sua conta em payax.com.br.
```

**Palavras-chave (App Store, até 100 caracteres):**

```
boleto,bolepix,pix,cobrança,recebimentos,extrato,pagamentos,empresa,provedor
```

**Categoria:** Finanças. **Classificação etária:** livre (sem conteúdo sensível).

**Política de privacidade:** `https://payax.com.br/privacidade`

**Site de suporte:** `https://payax.com.br`. A Apple exige que essa página tenha um meio de contato; os
contatos de atendimento do site ainda estão pendentes (ver `PENDENCIAS.md`).

## 7. Formulários de privacidade das lojas

Respostas que descrevem o que o app faz hoje. Confira com quem cuida da LGPD antes de enviar.

| Pergunta | Resposta |
|---|---|
| Rastreamento / publicidade | Não. O app não tem anúncios nem ferramentas de rastreamento. |
| Nome e e-mail do usuário | Coletados, ligados à pessoa, para o funcionamento do app (login). |
| Informações financeiras | Coletadas, ligadas à empresa cliente, para o funcionamento do app (boletos, pagadores, valores). |
| Identificadores | Identificador da conta, para o funcionamento do app. |
| Localização, contatos, fotos, câmera, microfone | Não coletados. |
| Biometria | Não sai do celular: o Face ID e a digital são conferidos pelo próprio sistema do aparelho. |
| Criptografia em trânsito | Sim (HTTPS). |
| Pedido de exclusão de dados | Sim, pelo canal do titular na página de privacidade. |

Google Play também pede a **declaração de recursos financeiros** (Conteúdo do app): o app oferece emissão de
cobranças e acompanhamento de recebimentos para empresas; não oferece empréstimo, investimento nem cripto.

## 8. Fotos de tela

Em `loja/fotos/`: `iphone-*.png` (1320 × 2868, tamanho de 6,9") e `android-*.png` (1080 × 2340). Foram tiradas
com dados de demonstração. Nas telas com data, o formato do campo saiu como no computador (mês/dia); para a
versão final, prefira fotos tiradas no próprio iPhone pelo TestFlight.
