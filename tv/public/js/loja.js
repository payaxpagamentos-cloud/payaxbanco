/**
 * Aplicativo das lojas (Google Play e App Store).
 *
 * Os apps de Android, iPhone e Android TV são uma casca que abre este mesmo site, e avisam quem
 * são no nome do navegador ("PlayTechVip-iOS/1.0", "PlayTechVip-Android/1.0",
 * "PlayTechVip-AndroidTV/1.0"). As duas lojas reprovam aplicativo que vende assinatura por fora
 * da cobrança delas (Apple 3.1.1, política de pagamentos do Google Play): dentro do app não pode
 * haver preço, escolha de plano, PIX nem cadastro que leve à compra. Lá o app só deixa entrar
 * quem já é assinante — a contratação e o pagamento continuam no site e com o provedor.
 *
 * No navegador (e no app instalado pelo navegador) nada muda.
 */
export const appDeLoja = /PlayTechVip-(?:iOS|Android|AndroidTV)\//.test(navigator.userAgent);
