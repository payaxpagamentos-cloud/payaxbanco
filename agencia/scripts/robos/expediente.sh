#!/bin/bash
# Um expediente dos robôs: pegam a fila da Sala de Operação, trabalham e entregam para aprovação.
# Sozinhos eles NÃO publicam, não lançam campanha e não mexem em verba (bloqueado em .claude/settings.json).
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
. "$DIR/.robos.env"
export PATH="$HOME/.local/bin:$PATH"
LOG="$DIR/expediente.log"

# Um expediente por vez.
exec 9>"$DIR/.expediente.lock"
flock -n 9 || { echo "$(date '+%F %T') já existe um expediente rodando" >> "$LOG"; exit 0; }

# Sem nada na fila (pedidos ou ajustes), não gasta nada.
FILA="$(curl -s -m 10 "$AGENCIA_URL/api/integracao/sala/tarefas?status=fila,ajustes" -H "X-Api-Key: $AGENCIA_API_KEY")"
case "$FILA" in
  *'"tarefas":[]'*) echo "$(date '+%F %T') fila vazia" >> "$LOG"; exit 0 ;;
  *'"tarefas"'*) ;;
  *) echo "$(date '+%F %T') portal não respondeu: $FILA" >> "$LOG"; exit 1 ;;
esac

curl -s -m 10 -X POST "$AGENCIA_URL/api/integracao/sala/sinal" -H "X-Api-Key: $AGENCIA_API_KEY" -H "Content-Type: application/json" \
  -d '{"funcionario":"gerente","mensagem":"Abrindo o expediente e distribuindo a fila"}' >/dev/null

echo "===== $(date '+%F %T') expediente =====" >> "$LOG"
claude -p "/expediente" --permission-mode acceptEdits --add-dir "$AGENCIA_ENTREGAS" >> "$LOG" 2>&1
echo "===== $(date '+%F %T') fim (código $?) =====" >> "$LOG"
