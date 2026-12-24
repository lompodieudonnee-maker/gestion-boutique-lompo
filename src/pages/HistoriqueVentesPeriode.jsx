import { useState, useEffect } from 'react'
import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import { supabase } from '../lib/supabaseClient'
import { fetchAllRows } from '../lib/fetchAll'
import { chargerArticlesDesVentes } from '../lib/articlesVentes'
import { bornesPeriode, calculerPeriode, cleJourLocale, construireLignes, dateFr } from '../lib/calculPeriode'

// Historique des ventes d'une date à une autre (bouton « Période » en bas de la Caisse) :
// total de la période, détail par mode de paiement, par jour et par produit vendu, liste de
// toutes les ventes, et un PDF résumé ou détaillé sur les mêmes dates.
// - Mêmes règles que la vue Jour : ventes annulées exclues, remises déduites, un employé sans
//   « Voir les finances » ne voit que ses propres ventes.
// - Le bénéfice n'est visible que par le propriétaire et le super-admin, à l'écran comme dans
//   le PDF : bénéfice = (prix de vente − prix d'achat) × quantité, avec le prix d'achat actuel.

function fcfa(valeur) {
  return `${Math.round(Number(valeur || 0)).toLocaleString('fr-FR')} FCFA`
}

// La police par défaut de jsPDF ne sait pas dessiner les espaces insécables de toLocaleString('fr-FR').
const textePdf = (x) => String(x ?? '').replace(/[\u202f\u00a0]/g, ' ')

function HistoriqueVentesPeriode({ employe, boutiqueId, nomBoutique = '', version, bascule = null }) {
  const aujourdHui = cleJourLocale()
  const [du, setDu] = useState(`${aujourdHui.slice(0, 7)}-01`)
  const [au, setAu] = useState(aujourdHui)
  const [chargement, setChargement] = useState(true)
  const [erreur, setErreur] = useState('')
  const [ventes, setVentes] = useState([])
  const [lignes, setLignes] = useState([])
  const [detailVisible, setDetailVisible] = useState(false)

  const afficherBenefice = employe?.role === 'proprietaire' || employe?.role === 'superadmin'
  const estEmployeSansFinances = employe?.role === 'employe' && !employe?.voir_finances
  const bornes = bornesPeriode(du, au)
  const datesInversees = du && au && du > au

  useEffect(() => {
    if (!bornes) {
      setVentes([])
      setLignes([])
      setChargement(false)
      return undefined
    }
    let abandonne = false
    async function charger() {
      setChargement(true)
      setErreur('')

      const { data: ventesPeriode, error: erreurVentes } = await fetchAllRows(
        'sales',
        boutiqueId,
        'id, total, mode_paiement, created_at, employe_id, annulee, numero_facture',
        (q) => {
          let requete = q.gte('created_at', bornes.debut).lt('created_at', bornes.fin)
          if (estEmployeSansFinances) requete = requete.eq('employe_id', employe?.id)
          return requete
        }
      )
      if (abandonne) return
      if (erreurVentes) {
        setErreur('Impossible de charger toutes les ventes de la période. Vérifiez la connexion puis réessayez.')
        setChargement(false)
        return
      }
      const ventesValides = (ventesPeriode || []).filter((v) => !v.annulee)

      const { data: articles, error: erreurArticles } = await chargerArticlesDesVentes(ventesValides.map((v) => v.id))
      if (abandonne) return
      if (erreurArticles) {
        setErreur('Impossible de charger le détail des ventes de la période. Vérifiez la connexion puis réessayez.')
        setChargement(false)
        return
      }

      // Le prix d'achat n'est demandé que pour ceux qui voient le bénéfice.
      const prixAchatParProduit = {}
      if (afficherBenefice) {
        const { data: produits } = await fetchAllRows('products', boutiqueId, 'id, prix_achat')
        ;(produits || []).forEach((p) => { prixAchatParProduit[p.id] = Number(p.prix_achat || 0) })
      }

      const { data: employesData } = await supabase
        .from('employes')
        .select('id, nom')
        .eq('boutique_id', boutiqueId)
      if (abandonne) return
      const nomEmploye = {}
      ;(employesData || []).forEach((e) => { nomEmploye[e.id] = e.nom })

      setVentes(ventesValides)
      setLignes(construireLignes(ventesValides, articles, prixAchatParProduit, nomEmploye, afficherBenefice))
      setChargement(false)
    }
    charger()
    return () => { abandonne = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bornes?.debut, bornes?.fin, boutiqueId, version])

  const { total, totalQuantite, totalRemises, totalMarge, parProduit, parJour, parMode, produitsSansPrixAchat } =
    calculerPeriode(ventes, lignes)

  const libellePeriode = !bornes
    ? ''
    : bornes.premier === bornes.dernier
    ? `le ${dateFr(bornes.premier)}`
    : `du ${dateFr(bornes.premier)} au ${dateFr(bornes.dernier)}`
  const enCours = bornes && bornes.dernier >= aujourdHui
  const margeProduit = (p) => (p.sansPrixAchat === p.lignes ? '—' : fcfa(p.marge))
  const couleurMarge = (m) => (m < 0 ? '#B71C1C' : '#2E7D32')
  const heure = (l) => new Date(l.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const vide = chargement || !!erreur || !bornes || ventes.length === 0

  function telechargerPdf(detaille) {
    const doc = new jsPDF()
    doc.setFontSize(18)
    doc.setTextColor(201, 130, 42)
    doc.text('Stockia - Historique des ventes', 14, 18)
    doc.setFontSize(11)
    doc.setTextColor(60, 60, 60)
    doc.text(textePdf(`Boutique : ${nomBoutique}`), 14, 27)
    doc.text(textePdf(`Période : ${libellePeriode}${enCours ? ` (arrêté au ${dateFr(aujourdHui)})` : ''}`), 14, 33)
    let yEntete = 39
    if (estEmployeSansFinances) {
      doc.text(textePdf(`Ventes de : ${employe?.nom || ''}`), 14, yEntete)
      yEntete += 6
    }
    doc.setFontSize(12)
    doc.setTextColor(43, 38, 32)
    doc.text(textePdf(`Total de la période : ${fcfa(total)} - ${ventes.length} vente${ventes.length > 1 ? 's' : ''}`), 14, yEntete + 4)
    let y = yEntete + 13
    if (afficherBenefice) {
      doc.text(textePdf(`Bénéfice de la période : ${fcfa(totalMarge)}`), 14, yEntete + 11)
      y = yEntete + 20
      if (produitsSansPrixAchat.length > 0) {
        doc.setFontSize(9)
        const note = doc.splitTextToSize(
          textePdf(`Prix d'achat non renseigné, ventes non comptées dans le bénéfice : ${produitsSansPrixAchat.join(', ')}.`),
          182
        )
        doc.text(note, 14, y - 3)
        y = y - 3 + note.length * 4.5 + 5
      }
    }

    const tableau = (titre, colonnes, corps, pieds, droite) => {
      if (y > 255) { doc.addPage(); y = 20 }
      doc.setFontSize(12)
      doc.setTextColor(43, 38, 32)
      doc.text(textePdf(titre), 14, y)
      const alignement = Object.fromEntries(droite.map((i) => [i, { halign: 'right' }]))
      autoTable(doc, {
        startY: y + 3,
        head: [colonnes.map(textePdf)],
        body: corps.map((l) => l.map(textePdf)),
        foot: pieds.length ? pieds.map((l) => l.map(textePdf)) : undefined,
        showFoot: 'lastPage',
        styles: { fontSize: 9 },
        headStyles: { fillColor: [201, 130, 42] },
        footStyles: { fillColor: [243, 226, 203], textColor: [0, 0, 0] },
        columnStyles: alignement,
        didParseCell: (c) => { if (c.section !== 'body' && droite.includes(c.column.index)) c.cell.styles.halign = 'right' },
      })
      y = doc.lastAutoTable.finalY + 11
    }
    const avecB = (ligne, valeur) => (afficherBenefice ? [...ligne, valeur] : ligne)
    const ligneRemises = (avantMontant, apresMontant) =>
      totalRemises > 0 ? [avecB(['Remises accordées', ...avantMontant, `- ${fcfa(totalRemises)}`, ...apresMontant], `- ${fcfa(totalRemises)}`)] : []

    tableau(
      'Par mode de paiement',
      ['Paiement', 'Ventes', 'Montant'],
      parMode.map((m) => [m.nom, m.ventes, fcfa(m.montant)]),
      [['TOTAL', ventes.length, fcfa(total)]],
      [1, 2]
    )
    tableau(
      'Produits vendus',
      avecB(['Produit', 'Qté', 'Montant'], 'Bénéfice'),
      parProduit.map((p) => avecB([p.nom, p.quantite, fcfa(p.montant)], margeProduit(p))),
      [...ligneRemises([''], []), avecB(['TOTAL', totalQuantite, fcfa(total)], fcfa(totalMarge))],
      afficherBenefice ? [1, 2, 3] : [1, 2]
    )
    tableau(
      'Par jour',
      avecB(['Date', 'Ventes', 'Qté', 'Montant'], 'Bénéfice'),
      parJour.map((j) => avecB([dateFr(j.nom), j.ventes, j.quantite, fcfa(j.montant)], fcfa(j.marge))),
      [avecB(['TOTAL', ventes.length, totalQuantite, fcfa(total)], fcfa(totalMarge))],
      afficherBenefice ? [1, 2, 3, 4] : [1, 2, 3]
    )
    if (detaille) {
      tableau(
        'Détail de toutes les ventes',
        afficherBenefice
          ? ['Date', 'Heure', 'N°', 'Produit', 'Qté', 'Montant', 'Bénéfice', 'Paiement', 'Vendeur']
          : ['Date', 'Heure', 'N°', 'Produit', 'Qté', 'Montant', 'Paiement', 'Vendeur'],
        lignes.map((l) =>
          afficherBenefice
            ? [dateFr(l.jour), heure(l), l.numero, l.produit, l.quantite, fcfa(l.montant), l.marge === null ? '—' : fcfa(l.marge), l.mode, l.vendeur]
            : [dateFr(l.jour), heure(l), l.numero, l.produit, l.quantite, fcfa(l.montant), l.mode, l.vendeur]
        ),
        [
          ...(totalRemises > 0
            ? [afficherBenefice
              ? ['Remises accordées', '', '', '', '', `- ${fcfa(totalRemises)}`, `- ${fcfa(totalRemises)}`, '', '']
              : ['Remises accordées', '', '', '', '', `- ${fcfa(totalRemises)}`, '', '']]
            : []),
          afficherBenefice
            ? ['TOTAL', '', '', '', totalQuantite, fcfa(total), fcfa(totalMarge), '', '']
            : ['TOTAL', '', '', '', totalQuantite, fcfa(total), '', ''],
        ],
        afficherBenefice ? [4, 5, 6] : [4, 5]
      )
    }

    const pages = doc.getNumberOfPages()
    doc.setFontSize(8)
    doc.setTextColor(107, 99, 87)
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i)
      doc.text(`Page ${i} / ${pages}`, 196, 290, { align: 'right' })
    }
    doc.save(`Stockia_Ventes_${bornes.premier}_au_${bornes.dernier}_${detaille ? 'detail' : 'resume'}.pdf`)
  }

  const styleTh = { textAlign: 'left', fontSize: '13px', color: '#6B6357' }
  const styleTable = { borderCollapse: 'collapse', width: '100%', marginBottom: '20px' }
  const stylePied = { backgroundColor: '#F3E2CB', fontWeight: 700, borderTop: '2px solid #C9822A' }
  const styleBouton = (principal) => ({
    padding: '8px 14px',
    borderRadius: '6px',
    border: '1px solid #C9822A',
    backgroundColor: principal ? '#C9822A' : 'white',
    color: principal ? 'white' : '#C9822A',
    fontFamily: 'Poppins, Arial, sans-serif',
    fontWeight: 600,
    cursor: vide ? 'not-allowed' : 'pointer',
    opacity: vide ? 0.5 : 1,
  })
  const styleDate = { padding: '6px 8px', border: '1px solid #E6E0D6', borderRadius: '6px' }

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
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>
            🧾 Historique des ventes{estEmployeSansFinances ? ' (mes ventes)' : ''}
          </h2>
          {bascule}
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            Du
            <input type="date" aria-label="Date de début" value={du} max={au || aujourdHui} onChange={(e) => e.target.value && setDu(e.target.value)} style={styleDate} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            au
            <input type="date" aria-label="Date de fin" value={au} min={du} max={aujourdHui} onChange={(e) => e.target.value && setAu(e.target.value)} style={styleDate} />
          </label>
          <button type="button" style={styleBouton(true)} onClick={() => telechargerPdf(false)} disabled={vide}>PDF résumé</button>
          <button type="button" style={styleBouton(false)} onClick={() => telechargerPdf(true)} disabled={vide}>PDF détaillé</button>
        </div>
      </div>

      {datesInversees ? (
        <p style={{ color: '#B71C1C' }}>La date de début doit être avant la date de fin.</p>
      ) : chargement ? (
        <p style={{ color: '#6B6357' }}>Chargement…</p>
      ) : erreur ? (
        <p style={{ color: '#B71C1C' }}>{erreur}</p>
      ) : ventes.length === 0 ? (
        <p style={{ color: '#6B6357' }}>Aucune vente enregistrée {libellePeriode}.</p>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '10px' }}>
            <div style={{ flex: '1 1 200px', padding: '12px 16px', backgroundColor: '#FDF3E3', border: '1px solid #F4E0B9', borderRadius: '8px' }}>
              <div style={{ fontSize: '13px', color: '#6B6357' }}>Total {libellePeriode}</div>
              <div style={{ fontSize: '22px', fontWeight: 700 }}>{fcfa(total)}</div>
              <div style={{ fontSize: '12px', color: '#6B6357', marginTop: '2px' }}>
                {ventes.length} vente{ventes.length > 1 ? 's' : ''}{totalRemises > 0 ? ` · remises ${fcfa(totalRemises)} déduites` : ''}
              </div>
            </div>
            {afficherBenefice && (
              <div style={{ flex: '1 1 200px', padding: '12px 16px', backgroundColor: '#EAF5EC', border: '1px solid #4CAF50', borderRadius: '8px' }}>
                <div style={{ fontSize: '13px', color: '#6B6357' }}>Bénéfice de la période</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: couleurMarge(totalMarge) }}>{fcfa(totalMarge)}</div>
              </div>
            )}
          </div>
          <p style={{ fontSize: '13px', color: '#6B6357', marginTop: 0, marginBottom: '16px' }}>
            {parMode.map((m) => `${m.nom} : ${fcfa(m.montant)}`).join(' · ')}
          </p>
          {afficherBenefice && produitsSansPrixAchat.length > 0 && (
            <p style={{ fontSize: '13px', color: '#6B6357', marginBottom: '16px' }}>
              Prix d'achat non renseigné pour : {produitsSansPrixAchat.join(', ')}. Ces ventes ne sont pas comptées
              dans le bénéfice (ajoutez le prix d'achat dans la page Produits).
            </p>
          )}

          <h3 style={{ fontSize: '15px', marginBottom: '8px' }}>Produits vendus</h3>
          <div style={{ overflowX: 'auto' }}>
            <table cellPadding="8" style={styleTable}>
              <thead>
                <tr style={{ backgroundColor: '#F7F5F2' }}>
                  <th style={styleTh}>Produit</th>
                  <th style={styleTh}>Qté</th>
                  <th style={styleTh}>Montant</th>
                  {afficherBenefice && <th style={styleTh}>Bénéfice</th>}
                </tr>
              </thead>
              <tbody>
                {parProduit.map((p) => (
                  <tr key={p.nom} style={{ borderTop: '1px solid #E6E0D6' }}>
                    <td>{p.nom}</td>
                    <td>{p.quantite}</td>
                    <td>{fcfa(p.montant)}</td>
                    {afficherBenefice && (
                      <td style={{ color: p.sansPrixAchat === p.lignes ? '#9E968A' : couleurMarge(p.marge), fontWeight: 600 }}>{margeProduit(p)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {totalRemises > 0 && (
                  <tr style={{ borderTop: '1px solid #E6E0D6', color: '#6B6357' }}>
                    <td colSpan={2}>Remises accordées</td>
                    <td>− {fcfa(totalRemises)}</td>
                    {afficherBenefice && <td>− {fcfa(totalRemises)}</td>}
                  </tr>
                )}
                <tr style={stylePied}>
                  <td>TOTAL</td>
                  <td>{totalQuantite}</td>
                  <td>{fcfa(total)}</td>
                  {afficherBenefice && <td style={{ color: couleurMarge(totalMarge) }}>{fcfa(totalMarge)}</td>}
                </tr>
              </tfoot>
            </table>
          </div>

          <h3 style={{ fontSize: '15px', marginBottom: '8px' }}>Par jour</h3>
          <div style={{ overflowX: 'auto' }}>
            <table cellPadding="8" style={styleTable}>
              <thead>
                <tr style={{ backgroundColor: '#F7F5F2' }}>
                  <th style={styleTh}>Date</th>
                  <th style={styleTh}>Ventes</th>
                  <th style={styleTh}>Qté</th>
                  <th style={styleTh}>Montant</th>
                  {afficherBenefice && <th style={styleTh}>Bénéfice</th>}
                </tr>
              </thead>
              <tbody>
                {parJour.map((j) => (
                  <tr key={j.nom} style={{ borderTop: '1px solid #E6E0D6' }}>
                    <td>{dateFr(j.nom)}</td>
                    <td>{j.ventes}</td>
                    <td>{j.quantite}</td>
                    <td>{fcfa(j.montant)}</td>
                    {afficherBenefice && <td style={{ color: couleurMarge(j.marge), fontWeight: 600 }}>{fcfa(j.marge)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={stylePied}>
                  <td>TOTAL</td>
                  <td>{ventes.length}</td>
                  <td>{totalQuantite}</td>
                  <td>{fcfa(total)}</td>
                  {afficherBenefice && <td style={{ color: couleurMarge(totalMarge) }}>{fcfa(totalMarge)}</td>}
                </tr>
              </tfoot>
            </table>
          </div>

          <button
            type="button"
            onClick={() => setDetailVisible((d) => !d)}
            style={{ ...styleBouton(false), cursor: 'pointer', opacity: 1, marginBottom: '12px' }}
          >
            {detailVisible ? 'Masquer le détail des ventes' : `Voir le détail des ${lignes.length} article${lignes.length > 1 ? 's' : ''} vendu${lignes.length > 1 ? 's' : ''}`}
          </button>
          {detailVisible && (
            <div style={{ overflowX: 'auto' }}>
              <table cellPadding="8" style={styleTable}>
                <thead>
                  <tr style={{ backgroundColor: '#F7F5F2' }}>
                    <th style={styleTh}>Date</th>
                    <th style={styleTh}>Heure</th>
                    <th style={styleTh}>N°</th>
                    <th style={styleTh}>Produit</th>
                    <th style={styleTh}>Qté</th>
                    <th style={styleTh}>Montant</th>
                    {afficherBenefice && <th style={styleTh}>Bénéfice</th>}
                    <th style={styleTh}>Paiement</th>
                    <th style={styleTh}>Vendeur</th>
                  </tr>
                </thead>
                <tbody>
                  {lignes.map((l) => (
                    <tr key={l.id} style={{ borderTop: '1px solid #E6E0D6' }}>
                      <td>{dateFr(l.jour)}</td>
                      <td>{heure(l)}</td>
                      <td>{l.numero}</td>
                      <td>{l.produit}</td>
                      <td>{l.quantite}</td>
                      <td>{fcfa(l.montant)}</td>
                      {afficherBenefice && (
                        <td style={{ color: l.marge === null ? '#9E968A' : couleurMarge(l.marge), fontWeight: 600 }}>
                          {l.marge === null ? '—' : fcfa(l.marge)}
                        </td>
                      )}
                      <td>{l.mode}</td>
                      <td>{l.vendeur}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default HistoriqueVentesPeriode
