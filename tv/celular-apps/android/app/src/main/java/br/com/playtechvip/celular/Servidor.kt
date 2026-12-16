package br.com.playtechvip.celular

import android.content.Context

/**
 * Endereço do servidor que o app abre.
 *
 * É um só, gravado no app (`strings.xml`, escrito pelo empacotador), e não dá para trocar no
 * aparelho. As lojas reprovam aplicativo que aceita qualquer servidor: o que foi analisado tem
 * de ser o que o assinante abre. Por isso saíram a tela que perguntava o endereço e o botão
 * "Trocar o endereço do servidor" — para testar em outro servidor, gera-se outro APK.
 */
object Servidor {
  fun atual(ctx: Context): String = ctx.getString(R.string.servidor)
}
