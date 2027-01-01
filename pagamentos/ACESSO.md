# PAY AX Pagamentos — Acesso ao sistema

Onde fica cada parte do sistema e como entrar. **Este arquivo não tem senhas, tokens nem chaves, e não deve
ter.** Segredos ficam só com os responsáveis, num gerenciador de senhas, nas telas do sistema ou no
servidor.

## 1. Endereços

| Endereço | Para quem | O que é |
|---|---|---|
| https://pagamentos.payax.com.br | Equipe PAY AX | Backoffice (clientes, boletos, repasses, conciliação, resultado, conformidade) |
| https://payax.com.br | Público | Site e formulário de abertura de conta |
| https://payax.com.br/cliente | Clientes | Área do Cliente (boletos, extrato, transferências, usuários) |
| https://acesso.payax.com.br | Clientes novos | Ativação do primeiro acesso (link enviado ao cliente) |
| App "PAY AX" (iPhone e Android) | Clientes | Mesma Área do Cliente, quando publicado nas lojas |

## 2. Quem entra e como

**Equipe PAY AX (Backoffice)**
- O primeiro administrador é criado na instalação, com o e-mail `ti@payax.com.br`.
- Os demais usuários são criados pelo administrador em **Segurança e usuários**, com um destes perfis:

| Perfil | Pode |
|---|---|
| Administrador | Tudo, inclusive usuários, contas bancárias, preços e credenciais |
| Financeiro | Operar o dinheiro: repasses, ajustes, conciliação, resultado |
| Operação | Clientes e boletos (emitir, baixar, sistema do cliente); não move dinheiro |
| Consulta | Só ver |

- Duas etapas (código do aplicativo autenticador): ligar para todos em **Segurança e usuários**.

**Clientes (Área do Cliente e app)**
- O cliente recebe o link de ativação depois que a abertura de conta é aprovada no Backoffice.
- O administrador do cliente cria os outros usuários dele: administrador, operador ou consulta.
- O cliente nunca vê o custo do banco nem a margem da PAY AX.

## 3. Servidor de produção

| Item | Onde |
|---|---|
| Painel do servidor | HestiaCP (endereço e senha com o responsável pelo servidor) |
| Nome que o terminal mostra | `root@payax` |
| Conferir que é o servidor certo | `ls /etc/payax/pagamentos.env /root/ssl-ov/` (os dois têm que existir) |
| Sistema instalado | `/opt/payax/pagamentos` |
| Serviço | `payax-pagamentos` (escuta só em `127.0.0.1`; o nginx do Hestia encaminha os endereços) |
| Configuração e segredos do servidor | `/etc/payax/pagamentos.env` (só `root` lê) |
| Banco de dados, arquivos e cópias | `/var/lib/payax/` |
| Certificado OV do endereço do sistema | `/root/ssl-ov/` (a chave privada **nunca sai do servidor**); vale até 23/06/2027 |

Comandos do dia a dia (no servidor, depois de conferir que é o certo):

```bash
systemctl status payax-pagamentos              # está rodando?
systemctl restart payax-pagamentos             # reiniciar
journalctl -u payax-pagamentos -n 100          # últimas mensagens do sistema
/opt/payax/pagamentos/implantacao/verificar.sh # conferir DNS, HTTPS e certificado
```

Instalar uma versão nova: ver `implantacao/LEIA-ME.md` (pacote `payax-pagamentos-AAAAMMDD-HHMM.tar.gz`).

## 4. Onde ficam as credenciais (sem os valores)

| Credencial | Onde é colocada | Quem guarda |
|---|---|---|
| Client ID e Client Secret da API do banco | Backoffice → Integrações → Banco (cifrado) | Administrador |
| Certificado e-CNPJ A1 (.pfx) e senha | Integrações → Banco (campo a ser criado junto com a autenticação nova do banco) | Administrador |
| Token do IXC de cada cliente | Backoffice → Integrações / sistema do cliente (cifrado) | Equipe |
| Segredo das sessões e chave de cifra | `/etc/payax/pagamentos.env` (`PAYAX_SECRET`, `PAYAX_CHAVE_CREDENCIAIS`) | Servidor |
| SMS e consultas de CNPJ/CEP | Backoffice → Integrações (cifrado) | Administrador |
| Senha do painel HestiaCP e do `root` | Gerenciador de senhas | Responsável pelo servidor |
| Portal de desenvolvedores do banco | Login pessoal do responsável | Responsável |
| Contas das lojas (Apple, Google) e Codemagic | Login da empresa | Responsável |
| Chave de assinatura do app Android | Codemagic (referência `payax_upload`) e cópia guardada | Responsável |

**Atenção:** `PAYAX_CHAVE_CREDENCIAIS` decifra as credenciais guardadas no banco de dados. Se ela se perder,
as credenciais precisam ser cadastradas de novo. Guarde uma cópia dela fora do servidor, em lugar seguro.

## 5. Código

- O código completo está no repositório Git da empresa, pasta `pagamentos/`.
- Documentação técnica: `DOCUMENTACAO-TECNICA.md`. Funcionamento do negócio: `README.md`.
  Pendências: `PENDENCIAS.md`. App: `app/LEIA-ME.md`. Servidor: `implantacao/LEIA-ME.md`.
