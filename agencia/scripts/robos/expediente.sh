#!/bin/bash
# Um expediente dos robôs: pegam a fila da Sala de Operação, trabalham e entregam para aprovação.
# Sozinhos eles NÃO publicam, não lançam campanha e não mexem em verba (bloqueado em .claude/settings.json).
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
. "$DIR/.robos.env"
export PATH="$HOME/.local/bin:$PATH"
LOG="$DIR/expediente.log"

# Editor de vídeo (menu Criação → edição de vídeo): instala uma vez, em segundo plano, se faltar.
# Assim a atualização dos robôs pelo celular também traz o editor, sem precisar do terminal.
if ! command -v ffmpeg >/dev/null && command -v apt-get >/dev/null && [ ! -f "$DIR/.ffmpeg-tentado" ]; then
  touch "$DIR/.ffmpeg-tentado"
  ( DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg ) >> "$DIR/ffmpeg-instalacao.log" 2>&1 &
fi

# Um expediente por vez.
exec 9>"$DIR/.expediente.lock"
flock -n 9 || exit 0   # já tem um expediente rodando: o pedido novo entra no próximo

# Sem nada na fila (pedidos, ajustes ou trabalho interrompido), não gasta nada.
FILA="$(curl -s -m 10 "$AGENCIA_URL/api/integracao/sala/tarefas?status=fila,ajustes,trabalhando" -H "X-Api-Key: $AGENCIA_API_KEY")"
case "$FILA" in
  *'"tarefas":[]'*) exit 0 ;;   # fila vazia: sai sem registrar nada (o automático confere a cada minuto)
  *'"tarefas"'*) ;;
  *) echo "$(date '+%F %T') portal não respondeu: $FILA" >> "$LOG"; exit 1 ;;
esac

"$DIR/sala.sh" sinal gerente "Abrindo o expediente e distribuindo a fila" >/dev/null

echo "===== $(date '+%F %T') expediente =====" >> "$LOG"
# A fila já vai no pedido: o robô não precisa ler arquivos de configuração (a chave fica só no ambiente).
# Texto entre aspas simples no heredoc: aspas e $ aqui dentro não são interpretados pelo bash.
INSTRUCOES="$(cat <<'TXT'
Rode o expediente seguindo .claude/commands/expediente.md, para todos os clientes.

Para avisar a sala use SOMENTE o comando ./sala.sh (ele já tem o endereço e a chave; não use curl com a chave):
  ./sala.sh tarefa <id> trabalhando 10 "começando"        (ao pegar um pedido)
  ./sala.sh tarefa <id> trabalhando 60 "o que está fazendo"
  ./sala.sh tarefa <id> concluida                         (quando a entrega estiver salva em entregas/)
  ./sala.sh sinal <funcionario> "mensagem curta"
  ./sala.sh pedir <funcionario> <cliente> "o que fazer" "detalhes, com Entrega anterior: entregas/..."
Quando um pedido do Gil (gerente) precisar de outro setor (Tati, Caio, Sol, Rui), o Gil NÃO faz o trabalho deles: ele salva a
parte dele, abre um pedido na fila do setor com ./sala.sh pedir (com a "Entrega anterior" e o que já se sabe) e marca o pedido
dele como concluida. O setor pega o pedido no próximo expediente e aparece trabalhando na própria mesa.
Se a entrega de um pedido já existir em entregas/, não refaça: só marque o pedido como concluida.
Se a descrição do pedido trouxer "Entrega anterior: entregas/...", leia esse arquivo antes e continue a partir dele.
Se faltar informação do cliente, termine a entrega com a seção "## Perguntas para o cliente" (lista numerada, perguntas curtas).
Ajuste que começa com "Respostas do cliente" traz as respostas: use-as e tire os [PREENCHER] que elas resolvem.
Salve as entregas em entregas/<cliente>/<AAAA-MM-DD>-<tipo>/ (cliente interno = entregas/interno/), com o cabeçalho
do CLAUDE.md (inclusive titulo e agente) e status aguardando-aprovacao.
Nada de publicar, enviar ou gastar.
TXT
)"
PEDIDO="$INSTRUCOES

A fila da Sala de Operação, lida do portal agora (JSON):
$FILA"
[ -n "$FILA" ] || { echo "$(date '+%F %T') fila vazia ao montar o pedido" >> "$LOG"; exit 1; }
# Modelo rápido por padrão (posts, textos, relatórios). Para usar o mais caprichado: AGENCIA_MODELO=opus em .robos.env.
# Limite de 30 minutos por expediente, para nada ficar preso.
timeout 30m claude -p "$PEDIDO" --model "${AGENCIA_MODELO:-sonnet}" --permission-mode acceptEdits --add-dir "$AGENCIA_ENTREGAS" >> "$LOG" 2>&1
echo "===== $(date '+%F %T') fim (código $?) =====" >> "$LOG"
