-- Comptes des employés : détail de ce que l'employé remet lors du compte.
-- Le total de ces lignes est enregistré dans montant_remis, comme avant.
alter table comptes_employes add column if not exists remis_especes numeric not null default 0;
alter table comptes_employes add column if not exists remis_mobile_money numeric not null default 0;
alter table comptes_employes add column if not exists depenses numeric not null default 0;
alter table comptes_employes add column if not exists argent_boisson numeric not null default 0;
alter table comptes_employes add column if not exists argent_carnet numeric not null default 0;
