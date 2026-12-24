import { useState } from 'react'
import HistoriqueVentesJour from './HistoriqueVentesJour'
import HistoriqueVentesPeriode from './HistoriqueVentesPeriode'

// Historique des ventes en bas de la Caisse, avec deux vues :
// « Jour » (une journée, comme avant) et « Période » (d'une date à une autre).
function HistoriqueVentes({ employe, boutiqueId, nomBoutique, version }) {
  const [vue, setVue] = useState('jour')

  const styleBouton = (actif) => ({
    padding: '6px 14px',
    border: 'none',
    backgroundColor: actif ? '#C9822A' : 'white',
    color: actif ? 'white' : '#6B6357',
    fontFamily: 'Poppins, Arial, sans-serif',
    fontWeight: 600,
    cursor: 'pointer',
  })

  const bascule = (
    <div style={{ display: 'inline-flex', border: '1px solid #C9822A', borderRadius: '6px', overflow: 'hidden' }}>
      <button type="button" style={styleBouton(vue === 'jour')} onClick={() => setVue('jour')}>Jour</button>
      <button type="button" style={styleBouton(vue === 'periode')} onClick={() => setVue('periode')}>Période</button>
    </div>
  )

  return vue === 'jour' ? (
    <HistoriqueVentesJour employe={employe} boutiqueId={boutiqueId} version={version} bascule={bascule} />
  ) : (
    <HistoriqueVentesPeriode employe={employe} boutiqueId={boutiqueId} nomBoutique={nomBoutique} version={version} bascule={bascule} />
  )
}

export default HistoriqueVentes
