# Pendências

## Repasse manual (28/12/2026, para o próximo pacote)

- Enquanto a API do banco não está ligada, o PIX ao cliente é feito à mão no internet banking.
  Backoffice → Repasses mostra **A pagar hoje** (cliente, chave ou conta de destino, recebido − tarifas = a pagar)
  e o botão **Paguei** registra o PIX com a identificação do comprovante. Lista também em CSV.
- Liga sozinho no modo arquivo sem credenciais da API; `PAYAX_REPASSE_MANUAL=0` desliga, `1` força.
- Quando a API ligar, o repasse volta a ser automático sem mudar nada (a lista some).
- Pagar no mesmo dia em que o banco creditar: a Conformidade acusa valor de cliente parado desde ontem.

## Entrou neste pacote (para o teste no IXC)

- Boleto em PDF de verdade (arquivo), no painel, na Área do Cliente e no link do pagador (`...pdf`).
  O PDF mostra sempre a situação do momento: pago ou cancelado vira um aviso, sem código de barras.
- Entrega do boleto no sistema do cliente: link no campo "Link gateway" do título, PDF nos arquivos do
  cliente (ou da fatura) e e-mail com o PDF anexado pelo servidor de e-mail do próprio cliente.
- Baixa no IXC pela rota oficial (`fn_areceber_recebimentos_baixas_novo`), com conferência depois.
- Acompanhamento da fatura: cancelada, recebida por outro meio ou alterada no IXC → o boleto é baixado no
  banco e, se mudou valor ou vencimento, reemitido.
- Diagnóstico do sistema do cliente num título de teste (o que o IXC aceita gravar).
- Alterar título no IXC sem esconder a fatura (`liberado = S` e os valores atuais dos outros campos).
- Consulta de CNPJ: tenta a fonte pública quando a API Brasil não acha; mensagem clara para empresa
  aberta há pouco tempo; o campo mostra o CNPJ e o CEP no formato de sempre.
- Complemento do endereço; logo da PAY AX menor no boleto; nome do banco em preto; site sem o nome do
  banco parceiro; mesmo IXC atendendo duas empresas (uma carteira para cada).

Roteiro do teste: `ROTEIRO-TESTE-IXC.md`.

## Depende do teste no IXC

- A carteira "Importado gateway" funciona sem gateway por trás? O que faz o botão "Imprimir boleto"?
- A edição completa do título (PUT `fn_areceber`) guarda o link sem mexer em valor, vencimento e situação?
- A rota de arquivos da fatura (`fn_areceber_arquivos`) existe? Senão, o PDF fica nos arquivos do cliente.
- Conta e planejamento da baixa: os padrões (conta da carteira e planejamento do título) servem?

## API do banco (em andamento desde 18/11/2026)

- Portal de desenvolvedores do banco: cadastro feito; assinaturas pedidas para "Cobrança" e "Cobrança com
  QR Code", em Sandbox (aprovadas) e Produção. E-mail enviado ao contato.
- As assinaturas de Produção foram **recusadas** pelo banco em 19/11/2026 (visto no portal em 11/12/2026, nos
  detalhes da assinatura de "Cobrança com QR Code"; a de "Cobrança" aparece recusada na lista, motivo a
  conferir). Motivo informado: "O e-mail cadastrado no Portal não está vinculado ao CNPJ no Banco. Se for TI
  terceira, convide um usuário da empresa no Portal Developers. Se for da empresa e tiver poderes, atualize o
  e-mail no Net Empresa (Outros Serviços → Dados Cadastrais). Em caso de dúvidas, contate o gerente
  operacional. Após o ajuste, solicite nova assinatura."
- Em 11/12/2026 foi enviado e-mail ao contato do banco pedindo o vínculo do e-mail do portal ao CNPJ, a
  confirmação dos indicadores 175 e 182 e o aviso quando estiver ajustado. O banco respondeu que atualizou
  o e-mail (resposta sobre os indicadores 175 e 182 a conferir).
- Em 11/12/2026 as duas assinaturas recusadas de Produção foram canceladas (o portal não aceita novo pedido
  enquanto a recusada existir) e foram pedidas de novo, equipe "Default Team": "Cobrança" e "Cobrança com
  QR Code" estão **pendentes** de aprovação do banco. As de Sandbox continuam aprovadas.
- Resposta do banco em 11/12/2026 (chamado WF 104778, "Cadastro webhook | API Cobrança com QR Code"): há uma
  indisponibilidade temporária no portal para geração de credenciais; é preciso aguardar a normalização do
  serviço. O banco ficou de dar o posicionamento da área responsável.
- Em 23/12/2026 o portal voltou ao ar; as duas assinaturas de Produção continuam **pendentes**. No mesmo dia foi
  respondido o e-mail do chamado WF 104778 pedindo a aprovação e a confirmação dos indicadores 175 e 182.
- Em 23/12/2026 o banco **recusou** a assinatura "Cobrança com QR Code - Produção". Motivo: "não há um processo
  de implementação em aberto. Para prosseguir, solicite ao seu gerente de relacionamento a abertura do Forms de
  Implementação API. Após essa etapa, você poderá solicitar uma nova assinatura." A de "Cobrança" deve ter o
  mesmo destino. Próximo passo: pedir ao gerente a abertura do formulário; depois cancelar as recusadas e pedir
  as assinaturas de novo.
- Em 28/12/2026 o banco (chamado WF 104778, e-mail "CAD PRD | WEBHOOK - API COBRANÇA COM QRCODE") respondeu
  com o retorno da Governança API: "aprovado para Cobrança com QR code. Para você atuar com a API de cobrança o
  CASH precisa abrir uma demanda a parte." Mandou o passo a passo (extração do certificado público, geração de
  credenciais, registro de aplicação e pedido da credencial, PDF anexo) e ofereceu uma reunião no Teams com
  compartilhamento da tela do portal (pede três datas e horários). Próximos passos: marcar a reunião; ter o
  e-CNPJ A1 em mãos antes dela (a extração do certificado público depende dele); pedir a demanda à parte para
  a API de Cobrança (boleto sem QR Code) e perguntar o caminho da API de pagamento por PIX (repasse automático).
  Na hora de gerar a credencial, parar de compartilhar a tela: o Client Secret vai direto para Integrações → Banco.
- Em 28/12/2026 o gerente abriu a demanda (formulário de implementação) para a API de Cobrança e a de envio
  por PIX, e confirmou que os indicadores 175 e 182 do contrato de cobrança estão ativos.
- A fazer quando aprovarem: registrar a aplicação "PAY AX Pagamentos" nos dois produtos
  (assinatura de Produção) e pedir a credencial. Sem assinatura de Produção aprovada, o botão
  "Solicitar Credencial" fica apagado e não há Client ID nem Client Secret de Produção.
- Pré-requisitos de Produção que a página do produto "Cobrança com QR Code" mostra: ser cliente pessoa
  jurídica do banco, ter contrato de cobrança ativo com os indicadores 175 e 182 habilitados e ter acessado
  o internet banking de empresas pelo menos uma vez. Não foi o motivo da recusa, mas vale confirmar com o
  gerente se os indicadores estão habilitados, para o novo pedido não voltar recusado.
- Aplicação "PAY AX Pagamentos" criada no portal em 10/12/2026, ainda sem recurso ligado.
- Falta: gerar as credenciais (Client ID e Client Secret entram só em Integrações → Banco), e o certificado
  (seguir o anexo do banco).
- Falta: receber o manual/especificação dos dois produtos (versões 1.7.2 e 1.8.3 no portal) e ajustar o
  modo API do sistema, escrito antes da documentação oficial: as rotas e os nomes de campos do produto com
  QR Code são outros. Testar no Sandbox antes de ligar em produção.
- Autenticação (visto na documentação do portal em 19/11/2026, "Autenticação – Gerar Bearer Token", manual
  "Desenvolvedor mTLS" versão 1.0.0 de 06/07/2026): o token agora é por mTLS, em
  `/auth/server-mtls/v2/token`; produção em `https://openapi.bradesco.com.br`, sandbox em
  `https://openapisandbox.prebanco.com.br`. O sistema ainda usa `/auth/server/v1.1/token` e o endereço
  antigo de homologação: trocar quando o manual chegar.
- Webhook (aviso de pagamento): o banco exige SSL OV ou EV no domínio da notificação, com validade acima
  de 4 meses. Pedido feito em 19/11/2026: Sectigo InstantSSL (OV) para pagamentos.payax.com.br. Em 26/11/2026
  o CSR foi gerado no servidor (a chave fica em /root/ssl-ov) e o registro CNAME de validação do domínio
  foi criado no Registro.br. Em 07/12/2026 a certificadora concluiu a validação da empresa e emitiu o
  certificado (chegou por e-mail, em .zip), e o banco confirmou o recebimento: vai configurar na janela
  de quarta-feira, 09/12/2026, depois das 20h. Em 09/12/2026 o certificado foi instalado no servidor
  com `implantacao/certificado.sh` (pacote 20261209-1510): o endereço já entrega o certificado próprio,
  com a cadeia completa, e o Let's Encrypt ficou desligado só nesse endereço. Vale até 23/06/2027.
  Em 10/12/2026 o banco respondeu: "Certificado instalado, favor seguir com a validação". Falta a
  validação, que é receber de verdade um aviso do banco: depende da API ligada (credenciais de Produção,
  e-CNPJ A1 e manuais). A confirmar com o banco em que consiste a validação. O registro CNAME de validação do
  domínio já pode ser apagado. O certificado não renova sozinho: o
  `verificar.sh` avisa 45 dias antes do vencimento (reemitir, instalar de novo e avisar o banco).

## Do relatório "Terceiro habilitador no convênio" (para o próximo pacote)

- Remessa: incluir o registro Tipo 7 (endereço do beneficiário final) e alertas para as rejeições 53, 54
  e A3 no retorno. Antes, confirmar com o banco se o convênio está habilitado para beneficiário final por
  arquivo (condição de aceite "S" ou "A"; o manual pede pedido prévio na agência).
- PDF: endereço da PAY AX e do provedor; nome e CNPJ da PAY AX exatamente como o banco imprime; mais
  destaque para o beneficiário final; linha "Boleto emitido por ordem de [provedor]". Sem trocar rótulos.
- Conferir no extrato a tarifa "TAR MAN SAC AVA" (R$ 97,55 por título numa tabela de 2021; não confirmado).

## App da Área do Cliente nas lojas (pasta `app/`, desde 16/12/2026)

- Feito: app para iPhone e Android com as mesmas telas da Área do Cliente, desbloqueio com Face ID ou
  digital, PDF e CSV pela janela de compartilhar, ícone e tela de abertura, fotos de tela para as lojas,
  compilação na nuvem (`codemagic.yaml`). O APK de teste e o pacote do Android compilaram aqui; o do iPhone
  só compila no Mac do Codemagic. Ainda não foi aberto num celular de verdade.
- O servidor só aceita o app a partir do próximo pacote (`PAYAX_APP_ORIGENS`): instalar antes de testar.
- Falta (dono): D-U-N-S da empresa; contas de desenvolvedor da Apple e da Google como organização; Codemagic
  ligado ao GitHub e à Apple; chave de envio do Android; acesso de revisão (perfil consulta, sem 2FA). Passo
  a passo em `app/LEIA-ME.md`.
- Para a Apple: o site precisa de um contato de atendimento (página de suporte).
- Próxima fase: notificações no celular (boleto pago, transferência enviada).

## Ainda não feito

- WhatsApp com o PDF anexado (depende da ferramenta do provedor: Opa! Suite ou API oficial).
- Página de 2ª via para o assinante (CPF + código por SMS) e API de 2ª via para robôs de atendimento.
- Registro pela API do banco (o sistema tem o modo pronto; falta o banco liberar as credenciais).
- Acompanhamento em volume grande: hoje confere até 200 faturas por cliente a cada ciclo.

## Esperando resposta de fora

- Banco: liberação das APIs de Cobrança e Pix; homologação do arquivo CNAB 400; rateio na liquidação;
  contrato de terceiro habilitador (Resolução BCB 443, art. 14).
- Advogado regulatório: enquadramento do recebimento e repasse (Resolução BCB 494/2025).
- IXC: versão dos provedores (trava de vencimentos a partir de 01/01/2027); parceria de gateway.
- Dados de contato para os botões "Atendimento" do site.
