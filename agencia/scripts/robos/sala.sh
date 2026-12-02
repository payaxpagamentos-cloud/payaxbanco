#!/bin/bash
# Avisa a Sala de Operação. A chave da API fica aqui dentro (lida do .robos.env); quem chama nunca vê a chave.
#   ./sala.sh fila                                   pedidos e ajustes na fila
#   ./sala.sh tarefa <id> <status> [progresso] [mensagem]
#        status: trabalhando | aguardando_aprovacao | concluida | cancelada
#   ./sala.sh sinal <funcionario> "<mensagem>"        funcionario: gerente | trafego-pago | criativos | social-media | relatorios
#   ./sala.sh pedir <funcionario> <cliente> "<o que fazer>" "<detalhes>"   abre um pedido na fila de outro setor
DIR="$(cd "$(dirname "$0")" && pwd)"
. "$DIR/.robos.env"
json() { node -e 'const [k,...v]=process.argv.slice(1);const o={};k.split(",").forEach((c,i)=>{if(v[i]!==undefined&&v[i]!=="")o[c]=c==="progresso"?Number(v[i]):v[i]});process.stdout.write(JSON.stringify(o))' "$@"; }
case "$1" in
  fila)   curl -s -m 15 "$AGENCIA_URL/api/integracao/sala/tarefas?status=fila,ajustes,trabalhando" -H "X-Api-Key: $AGENCIA_API_KEY" ;;
  tarefa) [ -n "$2" ] && [ -n "$3" ] || { echo "uso: ./sala.sh tarefa <id> <status> [progresso] [mensagem]"; exit 1; }
          curl -s -m 15 -X PATCH "$AGENCIA_URL/api/integracao/sala/tarefas/$2" -H "X-Api-Key: $AGENCIA_API_KEY" -H "Content-Type: application/json" \
            -d "$(json status,progresso,mensagem "$3" "$4" "$5")" ;;
  sinal)  [ -n "$2" ] || { echo "uso: ./sala.sh sinal <funcionario> \"<mensagem>\""; exit 1; }
          curl -s -m 15 -X POST "$AGENCIA_URL/api/integracao/sala/sinal" -H "X-Api-Key: $AGENCIA_API_KEY" -H "Content-Type: application/json" \
            -d "$(json funcionario,mensagem "$2" "$3")" ;;
  pedir)  [ -n "$2" ] && [ -n "$3" ] && [ -n "$4" ] || { echo "uso: ./sala.sh pedir <funcionario> <cliente> \"<o que fazer>\" \"<detalhes>\""; exit 1; }
          curl -s -m 15 -X POST "$AGENCIA_URL/api/integracao/sala/tarefas" -H "X-Api-Key: $AGENCIA_API_KEY" -H "Content-Type: application/json" \
            -d "$(json funcionario,cliente,titulo,descricao "$2" "$3" "$4" "$5")" ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
echo
