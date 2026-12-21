import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabaseClient'
import { fetchAllRows } from '../lib/fetchAll'

// Historique des ventes d'une journée, affiché en bas de la Caisse.
// - Une ligne par article vendu (ventes annulées exclues).
// - Ligne TOTAL DU JOUR en bas du tableau, puis les encadrés « Total du jour » et « Marge du jour ».
// - La marge n'est visible que par le propriétaire et le super-admin : un employé ne voit
//   jamais la marge, même avec la permission « Voir les finances ».
// - Un employé sans « Voir les finances » ne voit que ses propres ventes (même règle que le
//   Tableau de bord).

const TAILLE_LOT_IDS = 150
const TAILLE_PAGE = 1000

function dateDuJourLocale() {
  const d = new Date()
  const mois = String(d.getMonth() + 1).padStart(2, '0')
  const jour = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mois}-${jour}`
}

function fcfa(valeur) {
  return `${Math.round(Number(valeur || 0)).toLocaleString('fr-FR')} FCFA`
}

// Lit les articles de toutes les ventes données, par lots d'identifiants et page par page,
// pour ne perdre aucune ligne même sur une très grosse journée.
async function chargerArticlesDesVentes(idsVentes) {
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

function HistoriqueVentesJour({ employe, boutiqueId, version }) {
  const [dateChoisie, setDateChoisie] = useState(dateDuJourLocale())
  const [produitFiltre, setProduitFiltre] = useState('')
  const [chargement, setChargement] = useState(true)
  const [erreur, setErreur] = useState('')
  const [ventes, setVentes] = useState([])
  const [lignes, setLignes] = useState([])

  // Marge : propriétaire et super-admin uniquement.
  const afficherMarge = employe?.role === 'proprietaire' || employe?.role === 'superadmin'
  const estEmployeSansFinances = employe?.role === 'employe' && !employe?.voir_finances

  async function chargerHistorique() {
    setChargement(true)
    setErreur('')

    // Bornes de la journée à l'heure du téléphone (heure du Burkina).
    const debut = new Date(`${dateChoisie}T00:00:00`)
    const fin = new Date(debut)
    fin.setDate(fin.getDate() + 1)

    const { data: ventesJour, error: erreurVentes } = await fetchAllRows(
      'sales',
      boutiqueId,
      'id, total, mode_paiement, created_at, employe_id, annulee, numero_facture',
      (q) => {
        let requete = q.gte('created_at', debut.toISOString()).lt('created_at', fin.toISOString())
        if (estEmployeSansFinances) requete = requete.eq('employe_id', employe?.id)
        return requete
      }
    )
    if (erreurVentes) {
      setErreur("Impossible de charger les ventes de cette date : " + erreurVentes.message)
      setChargement(false)
      return
    }
    const ventesValides = (ventesJour || []).filter((v) => !v.annulee)

    const { data: articles, error: erreurArticles } = await chargerArticlesDesVentes(ventesValides.map((v) => v.id))
    if (erreurArticles) {
      setErreur("Impossible de charger le détail des ventes : " + erreurArticles.message)
      setChargement(false)
      return
    }

    // Le prix d'achat n'est demandé que pour ceux qui voient la marge.
    const prixAchatParProduit = {}
    if (afficherMarge) {
      const { data: produits } = await fetchAllRows('products', boutiqueId, 'id, prix_achat')
      ;(produits || []).forEach((p) => { prixAchatParProduit[p.id] = Number(p.prix_achat || 0) })
    }

    const { data: employesData } = await supabase
      .from('employes')
      .select('id, nom')
      .eq('boutique_id', boutiqueId)
    const nomEmploye = {}
    ;(employesData || []).forEach((e) => { nomEmploye[e.id] = e.nom })

    const venteParId = {}
    ventesValides.forEach((v) => { venteParId[v.id] = v })

    const lignesJour = (articles || [])
      .filter((a) => venteParId[a.sale_id])
      .map((a) => {
        const vente = venteParId[a.sale_id]
        const quantite = Number(a.quantite || 0)
        const prixVente = Number(a.prix_unitaire || 0)
        const prixAchat = prixAchatParProduit[a.product_id] || 0
        return {
          id: a.id,
          venteId: a.sale_id,
          numero: vente.numero_facture ?? vente.id,
          created_at: vente.created_at,
          produit: a.nom_produit || '—',
          quantite,
          prixUnitaire: prixVente,
          montant: quantite * prixVente,
          // Marge = (prix de vente − prix d'achat) × quantité, avec le prix d'achat actuel
          // du produit. null quand le prix d'achat n'est pas renseigné, pour ne pas afficher
          // une fausse marge égale au montant.
          marge: prixAchat > 0 ? quantite * (prixVente - prixAchat) : null,
          modePaiement: vente.mode_paiement || '—',
          vendeur: nomEmploye[vente.employe_id] || '—',
        }
      })
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || a.id - b.id)

    setVentes(ventesValides)
    setLignes(lignesJour)
    setChargement(false)
  }

  useEffect(() => {
    // Recharge quand la date change ou après une nouvelle vente (même façon de faire que les autres pages).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    chargerHistorique()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateChoisie, version])

  const produitsDuJour = [...new Set(lignes.map((l) => l.produit))].sort()
  const lignesAffichees = produitFiltre ? lignes.filter((l) => l.produit === produitFiltre) : lignes

  const quantiteAffichee = lignesAffichees.reduce((s, l) => s + l.quantite, 0)
  const montantArticles = lignesAffichees.reduce((s, l) => s + l.montant, 0)
  const margeArticles = lignesAffichees.reduce((s, l) => s + (l.marge || 0), 0)

  // Remises : le total encaissé d'une vente = somme des articles − remise. On retrouve la
  // remise de chaque vente par différence, pour que le total du jour soit l'argent réellement
  // encaissé et que la marge du jour en tienne compte. Elle ne se rattache à aucun produit,
  // donc elle n'est pas comptée quand on filtre sur un produit.
  const montantArticlesParVente = {}
  lignes.forEach((l) => { montantArticlesParVente[l.venteId] = (montantArticlesParVente[l.venteId] || 0) + l.montant })
  const totalRemises = produitFiltre
    ? 0
    : ventes.reduce((s, v) => s + Math.max(0, (montantArticlesParVente[v.id] || 0) - Number(v.total || 0)), 0)

  const totalJour = montantArticles - totalRemises
  const margeJour = margeArticles - totalRemises
  const produitsSansPrixAchat = [...new Set(lignesAffichees.filter((l) => l.marge === null).map((l) => l.produit))]
  const nbColonnes = afficherMarge ? 9 : 8

  const styleTh = { textAlign: 'left', fontSize: '13px', color: '#6B6357' }
  const couleurMarge = (m) => (m === null ? '#9E968A' : m < 0 ? '#B71C1C' : '#2E7D32')

  return (
    <div
      style={{
        marginTop: '25px',
        backgroundColor: 'white',
        border: '1px solid #E6E0D6',
        borderRadius: '10px',
        padding: '18px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '14px' }}>
        <h2 style={{ margin: 0 }}>
          🧾 Historique des ventes{estEmployeSansFinances ? ' (mes ventes)' : ''}
        </h2>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            value={produitFiltre}
            onChange={(e) => setProduitFiltre(e.target.value)}
            style={{ padding: '7px 10px', border: '1px solid #E6E0D6', borderRadius: '6px', fontFamily: 'Poppins, Arial, sans-serif', maxWidth: '220px' }}
          >
            <option value="">Tous les produits</option>
            {produitsDuJour.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <input
            type="date"
            value={dateChoisie}
            onChange={(e) => {
              setDateChoisie(e.target.value || dateDuJourLocale())
              setProduitFiltre('')
            }}
            style={{ padding: '6px 8px', border: '1px solid #E6E0D6', borderRadius: '6px' }}
          />
        </div>
      </div>

      {chargement ? (
        <p style={{ color: '#6B6357' }}>Chargement…</p>
      ) : erreur ? (
        <p style={{ color: '#B71C1C' }}>{erreur}</p>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table cellPadding="8" style={{ borderCollapse: 'collapse', width: '100%', marginBottom: '16px' }}>
              <thead>
                <tr style={{ backgroundColor: '#F7F5F2' }}>
                  <th style={styleTh}>Heure</th>
                  <th style={styleTh}>N°</th>
                  <th style={styleTh}>Produit</th>
                  <th style={styleTh}>Qté</th>
                  <th style={styleTh}>Prix unit.</th>
                  <th style={styleTh}>Montant</th>
                  {afficherMarge && <th style={styleTh}>Marge</th>}
                  <th style={styleTh}>Paiement</th>
                  <th style={styleTh}>Vendeur</th>
                </tr>
              </thead>
              <tbody>
                {lignesAffichees.map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid #E6E0D6' }}>
                    <td>{new Date(l.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</td>
                    <td>{l.numero}</td>
                    <td>{l.produit}</td>
                    <td>{l.quantite}</td>
                    <td>{fcfa(l.prixUnitaire)}</td>
                    <td>{fcfa(l.montant)}</td>
                    {afficherMarge && (
                      <td style={{ color: couleurMarge(l.marge), fontWeight: 600 }}>
                        {l.marge === null ? '—' : fcfa(l.marge)}
                      </td>
                    )}
                    <td>{l.modePaiement}</td>
                    <td>{l.vendeur}</td>
                  </tr>
                ))}
                {lignesAffichees.length === 0 && (
                  <tr>
                    <td colSpan={nbColonnes} style={{ color: '#6B6357' }}>
                      Aucune vente enregistrée pour cette date{produitFiltre ? ` (${produitFiltre})` : ''}.
                    </td>
                  </tr>
                )}
              </tbody>
              {lignesAffichees.length > 0 && (
                <tfoot>
                  {totalRemises > 0 && (
                    <tr style={{ borderTop: '1px solid #E6E0D6', color: '#6B6357' }}>
                      <td colSpan={5}>Remises accordées</td>
                      <td>− {fcfa(totalRemises)}</td>
                      {afficherMarge && <td>− {fcfa(totalRemises)}</td>}
                      <td colSpan={2}></td>
                    </tr>
                  )}
                  <tr style={{ backgroundColor: '#F3E2CB', fontWeight: 700, borderTop: '2px solid #C9822A' }}>
                    <td colSpan={3}>{produitFiltre ? `TOTAL DU JOUR — ${produitFiltre}` : 'TOTAL DU JOUR'}</td>
                    <td>{quantiteAffichee}</td>
                    <td></td>
                    <td>{fcfa(totalJour)}</td>
                    {afficherMarge && <td style={{ color: couleurMarge(margeJour) }}>{fcfa(margeJour)}</td>}
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {lignesAffichees.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ flex: '1 1 200px', padding: '12px 16px', backgroundColor: '#FDF3E3', border: '1px solid #F4E0B9', borderRadius: '8px' }}>
                <div style={{ fontSize: '13px', color: '#6B6357' }}>{produitFiltre ? `Total du jour — ${produitFiltre}` : 'Total du jour'}</div>
                <div style={{ fontSize: '22px', fontWeight: 700 }}>{fcfa(totalJour)}</div>
                {!produitFiltre && (
                  <div style={{ fontSize: '12px', color: '#6B6357', marginTop: '2px' }}>
                    {ventes.length} vente{ventes.length > 1 ? 's' : ''}
                  </div>
                )}
              </div>
              {afficherMarge && (
                <div style={{ flex: '1 1 200px', padding: '12px 16px', backgroundColor: '#EAF5EC', border: '1px solid #4CAF50', borderRadius: '8px' }}>
                  <div style={{ fontSize: '13px', color: '#6B6357' }}>{produitFiltre ? `Marge du jour — ${produitFiltre}` : 'Marge du jour'}</div>
                  <div style={{ fontSize: '22px', fontWeight: 700, color: couleurMarge(margeJour) }}>{fcfa(margeJour)}</div>
                </div>
              )}
            </div>
          )}

          {afficherMarge && produitsSansPrixAchat.length > 0 && (
            <p style={{ fontSize: '13px', color: '#6B6357', marginTop: '12px', marginBottom: 0 }}>
              Prix d'achat non renseigné pour : {produitsSansPrixAchat.join(', ')}. Ces ventes ne sont pas comptées
              dans la marge du jour (ajoutez le prix d'achat dans la page Produits).
            </p>
          )}
        </>
      )}
    </div>
  )
}

export default HistoriqueVentesJour
