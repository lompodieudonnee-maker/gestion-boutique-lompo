import { supabase } from './supabaseClient'

const TAILLE_LOT_IDS = 150
const TAILLE_PAGE = 1000

// Lit les articles (sale_items) de toutes les ventes données, par lots d'identifiants et page
// par page, pour ne perdre aucune ligne même sur une très grosse journée ou une longue période
// (Supabase renvoie au maximum 1000 lignes par requête, sans message d'erreur au-delà).
export async function chargerArticlesDesVentes(idsVentes) {
  let tous = []
  for (let i = 0; i < idsVentes.length; i += TAILLE_LOT_IDS) {
    const lot = idsVentes.slice(i, i + TAILLE_LOT_IDS)
    let depart = 0
    while (true) {
      const { data, error } = await supabase
        .from('sale_items')
        .select('id, sale_id, product_id, nom_produit, quantite, prix_unitaire')
        .in('sale_id', lot)
        .order('id', { ascending: true })
        .range(depart, depart + TAILLE_PAGE - 1)
      if (error) return { data: tous, error }
      tous = tous.concat(data || [])
      if (!data || data.length < TAILLE_PAGE) break
      depart += TAILLE_PAGE
    }
  }
  return { data: tous, error: null }
}
