import { supabase } from './supabaseClient'

// ============================================================
//  ESSAI LIMITÉ — réglages
//  Modifiez ces valeurs pour changer les limites de l'essai gratuit.
// ============================================================

// Durée de l'essai gratuit (en jours), appliquée quand l'admin valide une boutique
export const DUREE_ESSAI_JOURS = 14

// Limites pendant l'essai
export const LIMITES_ESSAI = {
  produits: 30, // nombre maximum de produits
  ventes: 50, // nombre maximum de ventes
}

// Pages du menu fermées pendant l'essai (déverrouillées après paiement)
export const PAGES_BLOQUEES_ESSAI = ['inventaire', 'commande', 'proforma', 'fournisseurs', 'depenses', 'prets']

// Numéro WhatsApp de LEADER LOMPO (format international, sans + ni espaces)
export const WHATSAPP_STOCKIA = '22655006657'

// ============================================================

// Lien WhatsApp avec un message déjà écrit
export function lienWhatsApp(message) {
  return `https://wa.me/${WHATSAPP_STOCKIA}?text=${encodeURIComponent(message)}`
}

// Une boutique est "en essai" tant qu'elle a une date de fin d'essai
// (le bouton "Marquer paiement reçu" de l'admin remet cette date à vide).
export function estEnEssai(boutique) {
  return !!boutique?.date_fin_essai
}

// Récupère l'état d'essai d'une boutique + ses compteurs (produits, ventes)
export async function getStatutEssai(boutiqueId) {
  const vide = { enEssai: false, produits: 0, ventes: 0 }
  if (!boutiqueId) return vide

  const { data: boutique } = await supabase
    .from('boutiques')
    .select('date_fin_essai')
    .eq('id', boutiqueId)
    .single()

  if (!estEnEssai(boutique)) return vide

  const [{ count: nbProduits }, { count: nbVentes }] = await Promise.all([
    supabase.from('products').select('id', { count: 'exact', head: true }).eq('boutique_id', boutiqueId),
    supabase.from('sales').select('id', { count: 'exact', head: true }).eq('boutique_id', boutiqueId),
  ])

  return { enEssai: true, produits: nbProduits || 0, ventes: nbVentes || 0 }
}

// Message affiché quand une limite est atteinte
export function messageLimite(type) {
  const quoi = type === 'produits'
    ? `${LIMITES_ESSAI.produits} produits`
    : `${LIMITES_ESSAI.ventes} ventes`
  return (
    `Vous avez atteint la limite de l'essai gratuit (${quoi}).\n\n` +
    `Pour continuer sans limite, abonnez-vous à Stockia (3 000 FCFA/mois).\n` +
    `Contactez-nous sur WhatsApp : +226 55 00 66 57`
  )
}
