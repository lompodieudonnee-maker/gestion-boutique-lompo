import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabaseClient'
import { getBoutiqueId } from '../lib/boutique'
import { fetchAllRows } from '../lib/fetchAll'

// Comptes hebdomadaires des employés.
// - Une semaine va du lundi 00 h au dimanche 23 h 59 (heure du téléphone, donc heure du Burkina).
// - Le compte se fait le lundi suivant : par défaut la page affiche la dernière semaine terminée.
// - Argent attendu = ventes en Espèces + ventes en Orange Money / Moov Money (le Mobile Money
//   arrive sur le téléphone de la boutique, donc l'employé le remet aussi)
//   + versements de crédit reçus par l'employé (y compris l'acompte versé au moment d'une vente à crédit).
// - Les ventes annulées ne comptent pas.
// - Page réservée au propriétaire et au super-admin (contrôlé aussi dans App.jsx).

const TAILLE_LOT_IDS = 150

// Sorties de stock créées automatiquement par l'application : on ne les signale pas
// comme « sorties de stock faites par l'employé ».
const MOTIFS_AUTOMATIQUES = ['Vente n°', 'Réservation commande', 'Annulation', 'Prêt', 'Remboursement', 'Commande fournisseur']

const MODES_MOBILE = ['Orange Money', 'Moov Money']

// Lignes que le propriétaire remplit lors du compte : ce que l'employé remet ou justifie.
// Leur somme donne le « total remis », comparé à l'argent attendu pour calculer l'écart.
const LIGNES_REMISES = [
  { cle: 'remis_especes', label: 'Argent liquide' },
  { cle: 'remis_mobile_money', label: 'Orange Money / Moov Money' },
  { cle: 'depenses', label: 'Dépenses' },
  { cle: 'argent_boisson', label: 'Argent pour la boisson' },
  { cle: 'argent_carnet', label: 'Argent pour le carnet' },
]

function saisieVide() {
  const vide = { observation: '' }
  LIGNES_REMISES.forEach((l) => { vide[l.cle] = '' })
  return vide
}

function totalSaisie(valeurs) {
  return LIGNES_REMISES.reduce((t, l) => t + (Number(valeurs[l.cle]) || 0), 0)
}

function estColonneAbsente(error) {
  if (!error) return false
  const texte = `${error.code || ''} ${error.message || ''}`
  return texte.includes('PGRST204') || LIGNES_REMISES.some((l) => texte.includes(l.cle))
}

// Nombre de semaines affichées dans la grille de suivi (la semaine en cours comprise).
const SEMAINES_GRILLE = 8

function lundiDe(date) {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  const ecartLundi = (d.getDay() + 6) % 7 // lundi = 0, dimanche = 6
  d.setDate(d.getDate() - ecartLundi)
  return d
}

function ajouterJours(date, jours) {
  const d = new Date(date)
  d.setDate(d.getDate() + jours)
  return d
}

function dateISOlocale(date) {
  const mois = String(date.getMonth() + 1).padStart(2, '0')
  const jour = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${mois}-${jour}`
}

function dateDepuisISO(texte) {
  const [a, m, j] = texte.split('-').map(Number)
  return new Date(a, m - 1, j)
}

function fcfa(valeur) {
  return `${Math.round(Number(valeur || 0)).toLocaleString('fr-FR')} F`
}

function ecartTexte(ecart) {
  const e = Math.round(Number(ecart || 0))
  if (e === 0) return '0 F'
  return `${e > 0 ? '+ ' : '– '}${Math.abs(e).toLocaleString('fr-FR')} F`
}

function couleurEcart(ecart) {
  const e = Math.round(Number(ecart || 0))
  if (e < 0) return '#C0392B'
  return '#1E7B45'
}

function libelleSemaine(lundi) {
  const dimanche = ajouterJours(lundi, 6)
  const optionsJour = { day: 'numeric', month: 'long' }
  return `du lundi ${lundi.toLocaleDateString('fr-FR', optionsJour)} au dimanche ${dimanche.toLocaleDateString('fr-FR', { ...optionsJour, year: 'numeric' })}`
}

function libelleCourtSemaine(texteLundi) {
  const lundi = dateDepuisISO(texteLundi)
  const dimanche = ajouterJours(lundi, 6)
  const court = { day: 'numeric', month: 'short' }
  return `${lundi.toLocaleDateString('fr-FR', court)} – ${dimanche.toLocaleDateString('fr-FR', court)}`
}

// Personnel de la boutique : tout compte qui n'est ni le propriétaire ni le super-admin.
function estPersonnel(employe) {
  return employe?.role !== 'proprietaire' && employe?.role !== 'superadmin'
}

function estTableAbsente(error) {
  if (!error) return false
  const texte = `${error.code || ''} ${error.message || ''}`
  return texte.includes('42P01') || texte.includes('PGRST205') || texte.includes('comptes_employes')
}

// Lit les paiements de crédit de toutes les fiches de crédit données, par lots.
async function chargerPaiementsDesCredits(idsCredits) {
  let tous = []
  for (let i = 0; i < idsCredits.length; i += TAILLE_LOT_IDS) {
    const lot = idsCredits.slice(i, i + TAILLE_LOT_IDS)
    const { data, error } = await supabase
      .from('credit_paiements')
      .select('id, credit_id, montant')
      .in('credit_id', lot)
    if (error) return { data: tous, error }
    tous = tous.concat(data || [])
  }
  return { data: tous, error: null }
}

function ComptesEmployes() {
  const boutiqueId = getBoutiqueId()
  const employeConnecte = JSON.parse(localStorage.getItem('employeConnecte'))

  // Par défaut : la dernière semaine terminée (celle dont on fait le compte ce lundi).
  const [lundiChoisi, setLundiChoisi] = useState(() => ajouterJours(lundiDe(new Date()), -7))
  const [chargement, setChargement] = useState(true)
  const [erreur, setErreur] = useState('')
  const [tableAbsente, setTableAbsente] = useState(false)
  const [comptes, setComptes] = useState([]) // calcul de la semaine, un par employé
  const [comptesEnregistres, setComptesEnregistres] = useState({}) // employe_id -> ligne comptes_employes
  const [historique, setHistorique] = useState([])
  const [nomsEmployes, setNomsEmployes] = useState({})
  const [grille, setGrille] = useState(null) // { semaines: ['AAAA-MM-JJ', ...], lignes: [...], premiereSemaineSuivie }
  const [saisies, setSaisies] = useState({}) // employe_id -> { remis_especes, ..., observation }
  const [colonnesAbsentes, setColonnesAbsentes] = useState(false)
  const [enModification, setEnModification] = useState({})
  const [detailOuvert, setDetailOuvert] = useState({})
  const [envoiEnCours, setEnvoiEnCours] = useState(null)

  const lundiCourant = lundiDe(new Date())
  const semaineTerminee = lundiChoisi < lundiCourant
  const peutAvancer = lundiChoisi < lundiCourant
  const texteLundi = dateISOlocale(lundiChoisi)

  async function chargerTout() {
    setChargement(true)
    setErreur('')

    const debut = lundiChoisi
    const fin = ajouterJours(lundiChoisi, 7)
    const dimancheTexte = dateISOlocale(ajouterJours(lundiChoisi, 6))
    const filtreSemaine = (q) => q.gte('created_at', debut.toISOString()).lt('created_at', fin.toISOString())

    const { data: employesData, error: erreurEmployes } = await supabase
      .from('employes')
      .select('id, nom, role, created_at')
      .eq('boutique_id', boutiqueId)
      .order('created_at', { ascending: true })

    if (erreurEmployes) {
      setErreur('Impossible de charger les employés : ' + erreurEmployes.message)
      setChargement(false)
      return
    }

    const [ventesRes, paiementsRes, creditsRes, mouvementsRes, pointagesRes] = await Promise.all([
      fetchAllRows('sales', boutiqueId, 'id, total, mode_paiement, employe_id, annulee, created_at', filtreSemaine),
      fetchAllRows('credit_paiements', boutiqueId, 'id, credit_id, montant, employe_id, created_at', filtreSemaine),
      fetchAllRows('credits', boutiqueId, 'id, sale_id, employe_id, montant_paye, created_at', filtreSemaine),
      fetchAllRows('stock_mouvements', boutiqueId, 'id, produit_id, employe_id, type_mouvement, quantite, motif, created_at', (q) =>
        filtreSemaine(q).eq('type_mouvement', 'Sortie')
      ),
      fetchAllRows('pointages', boutiqueId, 'id, employe_id, date, heure_arrivee', (q) =>
        q.gte('date', texteLundi).lte('date', dimancheTexte)
      ),
    ])

    const erreurLecture = ventesRes.error || paiementsRes.error || creditsRes.error
    if (erreurLecture) {
      setErreur('Impossible de charger les ventes et les crédits : ' + erreurLecture.message)
      setChargement(false)
      return
    }

    // Acompte versé au moment d'une vente à crédit : il est dans credits.montant_paye mais
    // pas dans credit_paiements. Acompte = montant_paye − total des versements enregistrés.
    const creditsVente = (creditsRes.data || []).filter((c) => c.sale_id)
    const { data: paiementsDesCredits } = await chargerPaiementsDesCredits(creditsVente.map((c) => c.id))
    const verseParCredit = {}
    ;(paiementsDesCredits || []).forEach((p) => {
      verseParCredit[p.credit_id] = (verseParCredit[p.credit_id] || 0) + Number(p.montant || 0)
    })

    // Noms des produits, pour le détail des sorties de stock.
    const sortiesManuelles = (mouvementsRes.data || []).filter(
      (m) => !MOTIFS_AUTOMATIQUES.some((prefixe) => (m.motif || '').startsWith(prefixe))
    )
    const nomProduit = {}
    if (sortiesManuelles.length > 0) {
      const { data: produits } = await fetchAllRows('products', boutiqueId, 'id, nom')
      ;(produits || []).forEach((p) => { nomProduit[p.id] = p.nom })
    }

    const parEmploye = {}
    const fiche = (id) => {
      if (!parEmploye[id]) {
        parEmploye[id] = {
          employeId: id,
          nombreVentes: 0,
          totalVentes: 0,
          especes: 0,
          mobile: 0,
          credit: 0,
          versements: 0,
          sorties: [],
          joursPresence: new Set(),
        }
      }
      return parEmploye[id]
    }

    ;(ventesRes.data || []).forEach((v) => {
      if (v.annulee || !v.employe_id) return
      const f = fiche(v.employe_id)
      const montant = Number(v.total || 0)
      f.nombreVentes += 1
      f.totalVentes += montant
      if (v.mode_paiement === 'Espèces') f.especes += montant
      else if (MODES_MOBILE.includes(v.mode_paiement)) f.mobile += montant
      else if (v.mode_paiement === 'Crédit client') f.credit += montant
    })

    const ventesAnnulees = new Set((ventesRes.data || []).filter((v) => v.annulee).map((v) => v.id))

    ;(paiementsRes.data || []).forEach((p) => {
      if (!p.employe_id) return
      fiche(p.employe_id).versements += Number(p.montant || 0)
    })

    creditsVente.forEach((c) => {
      if (!c.employe_id || ventesAnnulees.has(c.sale_id)) return
      const acompte = Number(c.montant_paye || 0) - (verseParCredit[c.id] || 0)
      if (acompte > 0) fiche(c.employe_id).versements += acompte
    })

    sortiesManuelles.forEach((m) => {
      if (!m.employe_id) return
      fiche(m.employe_id).sorties.push({
        id: m.id,
        date: new Date(m.created_at),
        produit: nomProduit[m.produit_id] || 'Produit',
        quantite: Math.abs(Number(m.quantite || 0)),
        motif: m.motif || '',
      })
    })

    ;(pointagesRes.data || []).forEach((p) => {
      if (!p.employe_id || !p.heure_arrivee) return
      fiche(p.employe_id).joursPresence.add(p.date)
    })

    const noms = {}
    ;(employesData || []).forEach((e) => { noms[e.id] = e.nom })
    setNomsEmployes(noms)

    // On affiche les employés simples, plus toute personne (propriétaire compris) qui a vendu
    // ou reçu de l'argent cette semaine.
    const idsAffiches = (employesData || [])
      .filter((e) => estPersonnel(e) || (parEmploye[e.id] && (parEmploye[e.id].totalVentes > 0 || parEmploye[e.id].versements > 0)))
      .map((e) => e.id)

    const calcules = idsAffiches.map((id) => {
      const f = fiche(id)
      return {
        ...f,
        nom: noms[id] || '—',
        attendu: f.especes + f.mobile + f.versements,
        joursPresence: f.joursPresence.size,
      }
    })
    setComptes(calcules)

    // Comptes déjà validés pour cette semaine + historique.
    const { data: enregistres, error: erreurComptes } = await supabase
      .from('comptes_employes')
      .select('*')
      .eq('boutique_id', boutiqueId)
      .eq('semaine_debut', texteLundi)

    if (erreurComptes) {
      if (estTableAbsente(erreurComptes)) {
        setTableAbsente(true)
      } else {
        setErreur('Impossible de charger les comptes enregistrés : ' + erreurComptes.message)
      }
      setComptesEnregistres({})
      setHistorique([])
      setGrille(null)
      setChargement(false)
      return
    }
    setTableAbsente(false)

    await chargerGrille(employesData || [], noms)

    const parId = {}
    ;(enregistres || []).forEach((c) => { parId[c.employe_id] = c })
    setComptesEnregistres(parId)

    const { data: hist } = await supabase
      .from('comptes_employes')
      .select('id, employe_id, semaine_debut, total_attendu, montant_remis, ecart, observation')
      .eq('boutique_id', boutiqueId)
      .lt('semaine_debut', texteLundi)
      .order('semaine_debut', { ascending: false })
      .order('employe_id', { ascending: true })
      .limit(60)
    setHistorique(hist || [])

    setSaisies({})
    setEnModification({})
    setChargement(false)
  }

  // Grille de suivi : une case par employé et par semaine, sur les dernières semaines.
  async function chargerGrille(employesData, noms) {
    const semaines = []
    for (let i = SEMAINES_GRILLE - 1; i >= 0; i--) {
      semaines.push(dateISOlocale(ajouterJours(lundiCourant, -7 * i)))
    }

    const { data: faits } = await supabase
      .from('comptes_employes')
      .select('id, employe_id, semaine_debut, ecart')
      .eq('boutique_id', boutiqueId)
      .gte('semaine_debut', semaines[0])

    // Première semaine où un compte a été fait dans cette boutique : avant elle, une semaine
    // sans compte n'est pas « oubliée » (le suivi n'existait pas encore).
    const { data: premier } = await supabase
      .from('comptes_employes')
      .select('semaine_debut')
      .eq('boutique_id', boutiqueId)
      .order('semaine_debut', { ascending: true })
      .limit(1)
    const premiereSemaineSuivie = premier && premier.length > 0 ? premier[0].semaine_debut : null

    const parCle = {}
    ;(faits || []).forEach((c) => { parCle[`${c.employe_id}|${c.semaine_debut}`] = c })

    const idsAvecCompte = new Set((faits || []).map((c) => c.employe_id))
    const lignes = employesData
      .filter((e) => estPersonnel(e) || idsAvecCompte.has(e.id))
      .map((e) => ({
        id: e.id,
        nom: noms[e.id] || e.nom || '—',
        // Semaine d'arrivée de l'employé : avant elle, pas de case à remplir.
        semaineArrivee: e.created_at ? dateISOlocale(lundiDe(new Date(e.created_at))) : null,
      }))

    setGrille({ semaines, lignes, parCle, premiereSemaineSuivie })
  }

  function etatCase(ligne, semaine) {
    const fait = grille.parCle[`${ligne.id}|${semaine}`]
    if (fait) return { etat: 'fait', ecart: Number(fait.ecart || 0) }
    const texteCourant = dateISOlocale(lundiCourant)
    if (semaine >= texteCourant) return { etat: 'en_cours' }
    if (ligne.semaineArrivee && semaine < ligne.semaineArrivee) return { etat: 'aucun' }
    const derniereTerminee = dateISOlocale(ajouterJours(lundiCourant, -7))
    if (semaine === derniereTerminee) return { etat: 'a_faire' }
    if (grille.premiereSemaineSuivie && semaine >= grille.premiereSemaineSuivie) return { etat: 'oublie' }
    return { etat: 'aucun' }
  }

  function ouvrirSemaine(semaine) {
    setLundiChoisi(dateDepuisISO(semaine))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  useEffect(() => {
    // Recharge quand on change de semaine (même façon de faire que les autres pages).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    chargerTout()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texteLundi, boutiqueId])

  function changerSemaine(decalage) {
    const nouveau = ajouterJours(lundiChoisi, decalage * 7)
    if (nouveau > lundiCourant) return
    setLundiChoisi(nouveau)
  }

  function saisie(employeId) {
    return saisies[employeId] || saisieVide()
  }

  function modifierSaisie(employeId, champ, valeur) {
    setSaisies({ ...saisies, [employeId]: { ...saisie(employeId), [champ]: valeur } })
  }

  function commencerModification(compte, enregistre) {
    setSaisies({
      ...saisies,
      [compte.employeId]: (() => {
        const valeurs = saisieVide()
        LIGNES_REMISES.forEach((l) => {
          const v = Number(enregistre[l.cle] || 0)
          valeurs[l.cle] = v ? String(Math.round(v)) : ''
        })
        // Compte validé avant le détail par ligne : on met l'ancien montant remis en argent liquide.
        if (totalSaisie(valeurs) === 0 && Number(enregistre.montant_remis || 0) > 0) {
          valeurs.remis_especes = String(Math.round(Number(enregistre.montant_remis)))
        }
        valeurs.observation = enregistre.observation || ''
        return valeurs
      })(),
    })
    setEnModification({ ...enModification, [compte.employeId]: true })
  }

  async function validerCompte(compte) {
    const valeurs = saisie(compte.employeId)
    const observation = valeurs.observation || ''
    const lignesRemplies = LIGNES_REMISES.filter((l) => valeurs[l.cle] !== '')
    if (lignesRemplies.length === 0) {
      alert('Remplissez au moins une ligne (argent liquide, Orange Money, dépenses...) pour ' + compte.nom + '. Mettez 0 si rien n\'a été remis.')
      return
    }
    if (LIGNES_REMISES.some((l) => valeurs[l.cle] !== '' && (Number.isNaN(Number(valeurs[l.cle])) || Number(valeurs[l.cle]) < 0))) {
      alert('Un des montants n\'est pas valide. Entrez des nombres positifs.')
      return
    }
    const remis = totalSaisie(valeurs)
    const detail = {}
    LIGNES_REMISES.forEach((l) => { detail[l.cle] = Number(valeurs[l.cle]) || 0 })
    const ecart = remis - compte.attendu
    const message = ecart === 0
      ? `Valider le compte de ${compte.nom} : ${fcfa(remis)} remis, aucun écart ?`
      : `Valider le compte de ${compte.nom} : ${fcfa(remis)} remis pour ${fcfa(compte.attendu)} attendus, soit ${ecart < 0 ? 'un manquant' : 'un excédent'} de ${fcfa(Math.abs(ecart))} ?`
    if (!confirm(message)) return

    setEnvoiEnCours(compte.employeId)
    const { error } = await supabase
      .from('comptes_employes')
      .upsert(
        {
          boutique_id: boutiqueId,
          employe_id: compte.employeId,
          semaine_debut: texteLundi,
          nombre_ventes: compte.nombreVentes,
          total_ventes: compte.totalVentes,
          especes: compte.especes,
          mobile_money: compte.mobile,
          credit_client: compte.credit,
          versements_credit: compte.versements,
          total_attendu: compte.attendu,
          montant_remis: remis,
          ...detail,
          ecart,
          observation: observation.trim() || null,
          fait_par_employe_id: employeConnecte?.role === 'superadmin' ? null : employeConnecte?.id ?? null,
          fait_par_nom: employeConnecte?.nom || null,
          fait_le: new Date().toISOString(),
        },
        { onConflict: 'employe_id,semaine_debut' }
      )
    setEnvoiEnCours(null)

    if (error) {
      if (estColonneAbsente(error)) {
        setColonnesAbsentes(true)
        alert("Le compte n'a pas été enregistré : les nouvelles lignes n'existent pas encore dans la base. Voir le message en haut de la page.")
      } else if (estTableAbsente(error)) {
        setTableAbsente(true)
        alert("Le compte n'a pas été enregistré : le tableau des comptes n'existe pas encore dans la base. Voir le message en haut de la page.")
      } else {
        alert("Le compte n'a pas été enregistré : " + error.message)
      }
      return
    }
    chargerTout()
  }

  const nombreFaits = comptes.filter((c) => comptesEnregistres[c.employeId]).length

  const styleCarte = { padding: '18px 20px', marginBottom: '16px' }
  const styleLigne = { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '4px 0' }
  const styleSousTitre = { fontSize: '13px', fontWeight: 700, color: '#1F4E78', letterSpacing: '0.03em', margin: '14px 0 6px' }
  const styleChamp = { padding: '9px 10px', border: '1px solid #D8D0C2', borderRadius: '8px', fontFamily: 'Poppins, Arial, sans-serif', fontSize: '15px' }
  const styleBadge = (fond, couleur) => ({ backgroundColor: fond, color: couleur, padding: '4px 12px', borderRadius: '999px', fontSize: '13px', fontWeight: 600, whiteSpace: 'nowrap' })
  const styleBoutonSemaine = { background: 'none', border: 'none', fontSize: '22px', color: '#1F4E78', cursor: 'pointer', padding: '4px 10px' }

  return (
    <div style={{ maxWidth: '860px', margin: '0 auto', padding: '10px' }}>
      <h1 style={{ marginBottom: '6px' }}>Comptes des employés</h1>
      <p style={{ color: '#6B6357', marginTop: 0 }}>
        Le compte de chaque employé, semaine par semaine (du lundi au dimanche). Il se fait le lundi suivant.
      </p>

      {!tableAbsente && grille && grille.lignes.length === 0 && (
        <div className="carte" style={styleCarte}>
          <h2 style={{ margin: '0 0 4px', fontSize: '18px' }}>Suivi des comptes</h2>
          <p style={{ color: '#6B6357', margin: 0, fontSize: '14px' }}>
            Aucun employé dans cette boutique pour l'instant. Ajoutez vos employés dans « Gestion Employés » :
            la grille affichera alors une case par employé et par semaine.
          </p>
        </div>
      )}

      {!tableAbsente && grille && grille.lignes.length > 0 && (
        <div className="carte" style={styleCarte}>
          <h2 style={{ margin: '0 0 4px', fontSize: '18px' }}>Suivi des comptes</h2>
          <p style={{ color: '#6B6357', marginTop: 0, fontSize: '14px' }}>
            Une case par employé et par semaine. Touchez une case pour ouvrir le compte de cette semaine.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', fontSize: '13px', minWidth: '100%' }}>
              <thead>
                <tr style={{ backgroundColor: '#EEF2F8', color: '#1F4E78' }}>
                  <th style={{ textAlign: 'left', padding: '8px', position: 'sticky', left: 0, backgroundColor: '#EEF2F8' }}>Employé</th>
                  {grille.semaines.map((sem) => (
                    <th
                      key={sem}
                      style={{
                        padding: '8px 4px',
                        whiteSpace: 'nowrap',
                        fontWeight: sem === texteLundi ? 800 : 600,
                        textDecoration: sem === texteLundi ? 'underline' : 'none',
                      }}
                    >
                      {libelleCourtSemaine(sem)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grille.lignes.map((ligne) => (
                  <tr key={ligne.id} style={{ borderBottom: '1px solid #E2DBCF' }}>
                    <td style={{ padding: '8px', fontWeight: 600, whiteSpace: 'nowrap', position: 'sticky', left: 0, backgroundColor: 'white' }}>{ligne.nom}</td>
                    {grille.semaines.map((sem) => {
                      const { etat, ecart } = etatCase(ligne, sem)
                      const styles = {
                        fait: { backgroundColor: '#1E7B45', color: 'white', border: '2px solid #1E7B45' },
                        a_faire: { backgroundColor: 'white', color: '#D9822B', border: '3px solid #D9822B' },
                        oublie: { backgroundColor: '#FDECEA', color: '#C0392B', border: '2px solid #C0392B' },
                        en_cours: { backgroundColor: '#F3F1EC', color: '#9A9286', border: '2px solid #E2DBCF' },
                        aucun: { backgroundColor: 'transparent', color: '#B8B0A3', border: '2px dashed #E2DBCF' },
                      }[etat]
                      const symbole = { fait: '✔', a_faire: '', oublie: '!', en_cours: '', aucun: '–' }[etat]
                      const titre = {
                        fait: Math.round(ecart) === 0 ? 'Compte fait, aucun écart' : `Compte fait, écart ${ecartTexte(ecart)}`,
                        a_faire: 'Compte à faire',
                        oublie: 'Compte pas fait pour cette semaine',
                        en_cours: 'Semaine en cours',
                        aucun: 'Pas de compte pour cette semaine',
                      }[etat]
                      return (
                        <td key={sem} style={{ textAlign: 'center', padding: '6px 4px' }}>
                          <button
                            onClick={() => ouvrirSemaine(sem)}
                            title={titre}
                            aria-label={`${ligne.nom}, semaine ${libelleCourtSemaine(sem)} : ${titre}`}
                            style={{
                              ...styles,
                              width: '32px',
                              height: '32px',
                              borderRadius: '6px',
                              fontWeight: 700,
                              fontSize: '16px',
                              cursor: 'pointer',
                              padding: 0,
                              position: 'relative',
                            }}
                          >
                            {symbole}
                            {etat === 'fait' && Math.round(ecart) < 0 && (
                              <span style={{ position: 'absolute', top: '-5px', right: '-5px', width: '11px', height: '11px', borderRadius: '50%', backgroundColor: '#C0392B', border: '2px solid white' }} />
                            )}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 18px', marginTop: '10px', fontSize: '13px', color: '#6B6357' }}>
            <span><span style={{ display: 'inline-block', width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#1E7B45', marginRight: '6px' }} />Compte fait</span>
            <span><span style={{ display: 'inline-block', width: '12px', height: '12px', borderRadius: '50%', backgroundColor: '#C0392B', marginRight: '6px' }} />Fait, avec un manquant</span>
            <span><span style={{ display: 'inline-block', width: '10px', height: '10px', border: '2px solid #D9822B', borderRadius: '3px', marginRight: '6px' }} />À faire</span>
            <span><span style={{ display: 'inline-block', width: '10px', height: '10px', border: '2px solid #C0392B', backgroundColor: '#FDECEA', borderRadius: '3px', marginRight: '6px' }} />Pas fait</span>
            <span><span style={{ display: 'inline-block', width: '10px', height: '10px', border: '2px solid #E2DBCF', backgroundColor: '#F3F1EC', borderRadius: '3px', marginRight: '6px' }} />Semaine en cours</span>
          </div>
        </div>
      )}

      <div className="carte" style={{ ...styleCarte, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <button style={styleBoutonSemaine} onClick={() => changerSemaine(-1)} aria-label="Semaine précédente">◀</button>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontWeight: 700, fontSize: '17px' }}>Semaine {libelleSemaine(lundiChoisi)}</div>
          <div style={{ color: '#6B6357', fontSize: '14px', marginTop: '4px' }}>
            {semaineTerminee
              ? `Compte à faire le lundi ${ajouterJours(lundiChoisi, 7).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} · ${nombreFaits} compte(s) fait(s) sur ${comptes.length}`
              : 'Semaine en cours : le compte pourra être validé lundi prochain'}
          </div>
        </div>
        <button
          style={{ ...styleBoutonSemaine, visibility: peutAvancer ? 'visible' : 'hidden' }}
          onClick={() => changerSemaine(1)}
          aria-label="Semaine suivante"
        >
          ▶
        </button>
      </div>

      {tableAbsente && (
        <div className="carte" style={{ ...styleCarte, backgroundColor: '#FFF8EC', borderColor: '#F0D9B5' }}>
          <strong>Il reste une étape à faire dans Supabase.</strong>
          <p style={{ margin: '6px 0 0', color: '#6B6357' }}>
            Les calculs de la semaine s'affichent, mais les comptes ne peuvent pas encore être enregistrés :
            le tableau « comptes_employes » n'existe pas encore. Exécutez le script
            creation-table-comptes-employes.sql dans le SQL Editor de Supabase, puis rechargez la page.
          </p>
        </div>
      )}

      {colonnesAbsentes && !tableAbsente && (
        <div className="carte" style={{ ...styleCarte, backgroundColor: '#FFF8EC', borderColor: '#F0D9B5' }}>
          <strong>Il reste une étape à faire dans Supabase.</strong>
          <p style={{ margin: '6px 0 0', color: '#6B6357' }}>
            Les nouvelles lignes (argent liquide, Orange Money, dépenses, boisson, carnet) ne peuvent pas encore être enregistrées.
            Exécutez le script ajout-lignes-comptes-employes.sql dans le SQL Editor de Supabase, puis rechargez la page.
          </p>
        </div>
      )}

      {erreur && <p style={{ color: '#C0392B' }}>{erreur}</p>}

      {chargement ? (
        <p>Chargement des comptes...</p>
      ) : comptes.length === 0 ? (
        <p style={{ color: '#6B6357' }}>Aucun employé dans cette boutique.</p>
      ) : (
        comptes.map((compte) => {
          const enregistre = comptesEnregistres[compte.employeId]
          const modifie = !!enModification[compte.employeId]
          const afficherFormulaire = semaineTerminee && (!enregistre || modifie)
          const valeurSaisie = saisie(compte.employeId)
          const auMoinsUneLigne = LIGNES_REMISES.some((l) => valeurSaisie[l.cle] !== '')
          const totalRemisProvisoire = totalSaisie(valeurSaisie)
          const ecartProvisoire = auMoinsUneLigne ? totalRemisProvisoire - compte.attendu : null

          return (
            <div
              key={compte.employeId}
              className="carte"
              style={{ ...styleCarte, ...(enregistre && !modifie ? { backgroundColor: '#F3FAF5', borderColor: '#BFE3CC' } : {}) }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                <div>
                  <div style={{ fontSize: '20px', fontWeight: 700 }}>{compte.nom}</div>
                  <div style={{ color: '#6B6357', fontSize: '14px' }}>
                    {enregistre && !modifie
                      ? `Fait le ${new Date(enregistre.fait_le).toLocaleDateString('fr-FR')} à ${new Date(enregistre.fait_le).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}${enregistre.fait_par_nom ? ' par ' + enregistre.fait_par_nom : ''}`
                      : `Présent(e) ${compte.joursPresence} jour(s) sur 7 (pointage)`}
                  </div>
                </div>
                {enregistre && !modifie ? (
                  <span style={styleBadge('#DDF1E4', '#1E7B45')}>Compte fait</span>
                ) : semaineTerminee ? (
                  <span style={styleBadge('#FFF1E0', '#D9822B')}>Compte à faire</span>
                ) : (
                  <span style={styleBadge('#EEF2F8', '#1F4E78')}>Semaine en cours</span>
                )}
              </div>

              {enregistre && !modifie ? (
                <div style={{ marginTop: '10px' }}>
                  <div style={styleLigne}><span>Total des ventes ({enregistre.nombre_ventes} ventes)</span><strong>{fcfa(enregistre.total_ventes)}</strong></div>
                  <div style={styleLigne}><span style={{ color: '#6B6357' }}>Argent attendu</span><strong>{fcfa(enregistre.total_attendu)}</strong></div>
                  <div style={styleLigne}><span style={{ color: '#6B6357' }}>Total remis</span><strong>{fcfa(enregistre.montant_remis)}</strong></div>
                  {LIGNES_REMISES.map((l) => (
                    <div key={l.cle} style={{ ...styleLigne, paddingLeft: '16px', color: '#6B6357', fontSize: '14px' }}>
                      <span>dont {l.label}</span><span>{fcfa(enregistre[l.cle])}</span>
                    </div>
                  ))}
                  <div style={styleLigne}>
                    <span>Écart</span>
                    <strong style={{ color: couleurEcart(enregistre.ecart) }}>
                      {Math.round(Number(enregistre.ecart)) === 0 ? '0 F ✔' : `${Number(enregistre.ecart) < 0 ? 'Manquant ' : 'Excédent '}${ecartTexte(enregistre.ecart)}`}
                    </strong>
                  </div>
                  {enregistre.observation && (
                    <div style={{ color: '#6B6357', fontSize: '14px', marginTop: '6px' }}>Observation : {enregistre.observation}</div>
                  )}
                  {Math.round(Number(enregistre.total_attendu)) !== Math.round(compte.attendu) && (
                    <div style={{ color: '#D9822B', fontSize: '14px', marginTop: '6px' }}>
                      ⚠️ Depuis la validation, les ventes de cette semaine ont changé : aujourd'hui Stockia attend {fcfa(compte.attendu)}.
                      Appuyez sur « Modifier » pour refaire le compte avec les nouveaux chiffres.
                    </div>
                  )}
                  <button
                    onClick={() => commencerModification(compte, enregistre)}
                    style={{ marginTop: '10px', background: 'none', border: '1px solid #D8D0C2', borderRadius: '8px', padding: '7px 14px', cursor: 'pointer', fontFamily: 'Poppins, Arial, sans-serif' }}
                  >
                    Modifier
                  </button>
                </div>
              ) : (
                <>
                  <div style={styleSousTitre}>VENTES DE LA SEMAINE</div>
                  <div style={styleLigne}><span>Total des ventes ({compte.nombreVentes} ventes)</span><strong>{fcfa(compte.totalVentes)}</strong></div>
                  <div style={{ ...styleLigne, paddingLeft: '16px', color: '#6B6357' }}><span>dont Espèces</span><strong style={{ color: '#2B2620' }}>{fcfa(compte.especes)}</strong></div>
                  <div style={{ ...styleLigne, paddingLeft: '16px', color: '#6B6357' }}><span>dont Orange Money / Moov Money</span><strong style={{ color: '#2B2620' }}>{fcfa(compte.mobile)}</strong></div>
                  <div style={{ ...styleLigne, paddingLeft: '16px', color: '#6B6357' }}><span>dont Crédit client</span><strong style={{ color: '#2B2620' }}>{fcfa(compte.credit)}</strong></div>
                  <div style={{ ...styleLigne, color: '#6B6357' }}><span>Versements de crédit reçus par {compte.nom}</span><strong style={{ color: '#2B2620' }}>{fcfa(compte.versements)}</strong></div>

                  <div style={{ borderTop: '1px solid #E2DBCF', margin: '10px 0' }} />
                  <div style={styleSousTitre}>ARGENT À REMETTRE</div>
                  <div style={styleLigne}>
                    <span>Argent attendu (espèces + Mobile Money + versements)</span>
                    <strong>{fcfa(compte.attendu)}</strong>
                  </div>

                  {afficherFormulaire && (
                    <>
                      <div style={{ ...styleSousTitre, marginTop: '16px' }}>CE QUE {compte.nom.toUpperCase()} REMET</div>
                      {LIGNES_REMISES.map((l) => (
                        <div key={l.cle} style={{ ...styleLigne, alignItems: 'center', marginTop: '4px' }}>
                          <label htmlFor={`${l.cle}-${compte.employeId}`}>{l.label}</label>
                          <input
                            id={`${l.cle}-${compte.employeId}`}
                            type="number"
                            inputMode="numeric"
                            min="0"
                            value={valeurSaisie[l.cle]}
                            onChange={(e) => modifierSaisie(compte.employeId, l.cle, e.target.value)}
                            placeholder="0"
                            style={{ ...styleChamp, width: '150px', textAlign: 'right' }}
                          />
                        </div>
                      ))}
                      <div style={{ ...styleLigne, marginTop: '8px', borderTop: '1px solid #E2DBCF', paddingTop: '8px' }}>
                        <span style={{ fontWeight: 600 }}>Total remis</span>
                        <strong>{fcfa(totalRemisProvisoire)}</strong>
                      </div>
                      {ecartProvisoire !== null && (
                        <div
                          style={{
                            ...styleLigne,
                            marginTop: '8px',
                            padding: '10px 12px',
                            borderRadius: '8px',
                            backgroundColor: Math.round(ecartProvisoire) < 0 ? '#FDECEA' : '#EAF6EE',
                            color: couleurEcart(ecartProvisoire),
                            fontWeight: 700,
                          }}
                        >
                          <span>
                            {Math.round(ecartProvisoire) === 0 ? 'Écart : aucun' : Math.round(ecartProvisoire) < 0 ? 'Écart : manquant' : 'Écart : excédent'}
                          </span>
                          <span>{ecartTexte(ecartProvisoire)}</span>
                        </div>
                      )}
                    </>
                  )}

                  {compte.sorties.length > 0 && (
                    <div style={{ marginTop: '10px', fontSize: '14px', color: '#6B6357' }}>
                      Sorties de stock faites par {compte.nom} : {compte.sorties.length}{' '}
                      <button
                        onClick={() => setDetailOuvert({ ...detailOuvert, [compte.employeId]: !detailOuvert[compte.employeId] })}
                        style={{ background: 'none', border: 'none', color: '#1F4E78', cursor: 'pointer', textDecoration: 'underline', padding: 0, fontSize: '14px' }}
                      >
                        {detailOuvert[compte.employeId] ? 'masquer' : 'voir le détail'}
                      </button>
                      {detailOuvert[compte.employeId] && (
                        <ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>
                          {compte.sorties.map((s) => (
                            <li key={s.id}>
                              {s.date.toLocaleDateString('fr-FR')} : {s.produit} × {s.quantite}{s.motif ? ` (${s.motif})` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {afficherFormulaire && (
                    <>
                      <div style={{ ...styleLigne, alignItems: 'center', marginTop: '10px' }}>
                        <label htmlFor={`obs-${compte.employeId}`}>Observation</label>
                        <input
                          id={`obs-${compte.employeId}`}
                          type="text"
                          value={valeurSaisie.observation}
                          onChange={(e) => modifierSaisie(compte.employeId, 'observation', e.target.value)}
                          placeholder="Facultatif"
                          style={{ ...styleChamp, flex: 1, maxWidth: '520px' }}
                        />
                      </div>
                      <div style={{ textAlign: 'center', marginTop: '14px', display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
                        <button
                          className="btn-primaire"
                          style={{ backgroundColor: '#1E7B45' }}
                          disabled={envoiEnCours === compte.employeId || tableAbsente}
                          onClick={() => validerCompte(compte)}
                        >
                          {envoiEnCours === compte.employeId ? 'Enregistrement...' : '✔ Valider le compte'}
                        </button>
                        {modifie && (
                          <button
                            onClick={() => setEnModification({ ...enModification, [compte.employeId]: false })}
                            style={{ background: 'none', border: '1px solid #D8D0C2', borderRadius: '8px', padding: '10px 18px', cursor: 'pointer', fontFamily: 'Poppins, Arial, sans-serif' }}
                          >
                            Annuler
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )
        })
      )}

      {!tableAbsente && (
        <div className="carte" style={styleCarte}>
          <h2 style={{ margin: '0 0 4px' }}>Historique des comptes</h2>
          <p style={{ color: '#6B6357', marginTop: 0, fontSize: '14px' }}>Les semaines passées, pour chaque employé.</p>
          {historique.length === 0 ? (
            <p style={{ color: '#6B6357' }}>Aucun compte validé avant cette semaine.</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                <thead>
                  <tr style={{ backgroundColor: '#EEF2F8', color: '#1F4E78' }}>
                    <th style={{ textAlign: 'left', padding: '8px' }}>Semaine</th>
                    <th style={{ textAlign: 'left', padding: '8px' }}>Employé</th>
                    <th style={{ textAlign: 'right', padding: '8px' }}>Attendu</th>
                    <th style={{ textAlign: 'right', padding: '8px' }}>Remis</th>
                    <th style={{ textAlign: 'right', padding: '8px' }}>Écart</th>
                  </tr>
                </thead>
                <tbody>
                  {historique.map((h) => (
                    <tr key={h.id} style={{ borderBottom: '1px solid #E2DBCF' }} title={h.observation || ''}>
                      <td style={{ padding: '8px' }}>{libelleCourtSemaine(h.semaine_debut)}</td>
                      <td style={{ padding: '8px' }}>{nomsEmployes[h.employe_id] || '—'}</td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>{fcfa(h.total_attendu)}</td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>{fcfa(h.montant_remis)}</td>
                      <td style={{ padding: '8px', textAlign: 'right', fontWeight: 700, color: couleurEcart(h.ecart) }}>{ecartTexte(h.ecart)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p style={{ color: '#6B6357', fontSize: '13px', marginBottom: 0 }}>Visible seulement par le propriétaire et le super-admin.</p>
        </div>
      )}
    </div>
  )
}

export default ComptesEmployes
