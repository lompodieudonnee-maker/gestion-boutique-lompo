// Calculs de l'historique des ventes sur une période (du… au…), séparés de l'affichage pour
// pouvoir être vérifiés facilement.

// Date du jour (AAAA-MM-JJ) à l'heure du téléphone.
export function cleJourLocale(date = new Date()) {
  const d = new Date(date)
  const mois = String(d.getMonth() + 1).padStart(2, '0')
  const jour = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mois}-${jour}`
}

// AAAA-MM-JJ -> JJ/MM/AAAA
export function dateFr(jour) {
  return jour ? jour.split('-').reverse().join('/') : ''
}

// Bornes de lecture [debut, fin[ en heure du téléphone, de 00:00 le premier jour à 00:00 le
// lendemain du dernier jour. null si une date manque ou si les dates sont inversées.
export function bornesPeriode(du, au) {
  if (!du || !au || du > au) return null
  const debut = new Date(`${du}T00:00:00`)
  const fin = new Date(`${au}T00:00:00`)
  fin.setDate(fin.getDate() + 1)
  return { premier: du, dernier: au, debut: debut.toISOString(), fin: fin.toISOString() }
}

// Construit une ligne par article vendu à partir des ventes (non annulées) et de leurs articles.
// Bénéfice d'une ligne = (prix de vente − prix d'achat actuel) × quantité ; null quand le prix
// d'achat n'est pas renseigné (ou quand le bénéfice n'est pas affiché).
export function construireLignes(ventes, articles, prixAchatParProduit, nomEmploye, avecBenefice) {
  const venteParId = {}
  ventes.forEach((v) => { venteParId[v.id] = v })
  return (articles || [])
    .filter((a) => venteParId[a.sale_id])
    .map((a) => {
      const vente = venteParId[a.sale_id]
      const quantite = Number(a.quantite || 0)
      const prixUnitaire = Number(a.prix_unitaire || 0)
      const prixAchat = Number(prixAchatParProduit[a.product_id] || 0)
      return {
        id: a.id,
        venteId: a.sale_id,
        numero: vente.numero_facture ?? vente.id,
        created_at: vente.created_at,
        jour: cleJourLocale(vente.created_at),
        produit: a.nom_produit || '—',
        quantite,
        prixUnitaire,
        montant: quantite * prixUnitaire,
        marge: avecBenefice && prixAchat > 0 ? quantite * (prixUnitaire - prixAchat) : null,
        mode: vente.mode_paiement || '—',
        vendeur: nomEmploye[vente.employe_id] || '—',
      }
    })
    .sort((x, y) => new Date(x.created_at) - new Date(y.created_at) || x.id - y.id)
}

// Totaux de la période. La remise d'une vente est retrouvée par différence (somme des articles
// − total encaissé, jamais négative), comme dans la vue Jour : elle est déduite du total et du
// bénéfice, du jour et du mode de paiement de la vente, mais pas d'un produit précis.
export function calculerPeriode(ventes, lignes) {
  const articlesParVente = {}
  lignes.forEach((l) => { articlesParVente[l.venteId] = (articlesParVente[l.venteId] || 0) + l.montant })
  const remiseParVente = {}
  ventes.forEach((v) => {
    remiseParVente[v.id] = Math.max(0, (articlesParVente[v.id] || 0) - Number(v.total || 0))
  })
  const totalRemises = ventes.reduce((s, v) => s + remiseParVente[v.id], 0)

  const montantArticles = lignes.reduce((s, l) => s + l.montant, 0)
  const totalQuantite = lignes.reduce((s, l) => s + l.quantite, 0)
  const margeArticles = lignes.reduce((s, l) => s + (l.marge ?? 0), 0)
  const total = montantArticles - totalRemises
  const totalMarge = margeArticles - totalRemises

  // Par produit (articles, sans remise).
  const produits = {}
  lignes.forEach((l) => {
    const p = produits[l.produit] || (produits[l.produit] = { nom: l.produit, lignes: 0, quantite: 0, montant: 0, marge: 0, sansPrixAchat: 0 })
    p.lignes += 1
    p.quantite += l.quantite
    p.montant += l.montant
    if (l.marge === null) p.sansPrixAchat += 1
    else p.marge += l.marge
  })
  const parProduit = Object.values(produits).sort((a, b) => b.montant - a.montant || a.nom.localeCompare(b.nom))

  // Par jour (remises de ce jour déduites).
  const jours = {}
  const ventesParJour = {}
  ventes.forEach((v) => {
    const jour = cleJourLocale(v.created_at)
    const j = jours[jour] || (jours[jour] = { nom: jour, ventes: 0, quantite: 0, montant: 0, marge: 0 })
    j.ventes += 1
    j.montant -= remiseParVente[v.id]
    j.marge -= remiseParVente[v.id]
    ventesParJour[v.id] = jour
  })
  lignes.forEach((l) => {
    const j = jours[ventesParJour[l.venteId]]
    if (!j) return
    j.quantite += l.quantite
    j.montant += l.montant
    j.marge += l.marge ?? 0
  })
  const parJour = Object.values(jours).sort((a, b) => a.nom.localeCompare(b.nom))

  // Par mode de paiement (montant réellement encaissé : articles − remise).
  const modes = {}
  ventes.forEach((v) => {
    const nom = v.mode_paiement || '—'
    const m = modes[nom] || (modes[nom] = { nom, ventes: 0, montant: 0 })
    m.ventes += 1
    m.montant += (articlesParVente[v.id] || 0) - remiseParVente[v.id]
  })
  const parMode = Object.values(modes).sort((a, b) => b.montant - a.montant)

  const produitsSansPrixAchat = parProduit.filter((p) => p.sansPrixAchat > 0).map((p) => p.nom)

  return { total, totalQuantite, totalRemises, totalMarge, parProduit, parJour, parMode, produitsSansPrixAchat }
}
