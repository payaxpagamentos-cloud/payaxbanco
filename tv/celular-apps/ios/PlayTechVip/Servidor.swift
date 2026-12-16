import Foundation

/// Endereço do servidor da PLAY TECH VIP.
/// Troque pelo domínio de vocês (precisa ser https). O empacotador faz isso sozinho:
/// `node scripts/empacotar-apps.js https://play.seudominio.com.br`
let SERVIDOR = "https://iptv.veluztv.com.br/"

/**
 Onde o app procura a plataforma.

 É um endereço só, gravado no app (a constante acima), e não dá para trocar no aparelho. As
 lojas reprovam aplicativo que aceita qualquer servidor: o que foi analisado tem de ser o que o
 assinante abre. Por isso saíram a pergunta da primeira abertura e o botão "Trocar o endereço
 do servidor" — e, com eles, o único uso de `UserDefaults` que o app tinha.
 */
enum Servidor {
  static var atual: String { SERVIDOR }
}
