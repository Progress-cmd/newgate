-- Coupure en cours (D-119) : vrai dès que le compte est désactivé, faux quand Stalwart n'a plus rien
-- d'ouvert. Une coupure ratée (Stalwart arrêté) se voit donc, et le rattrapage la refait.
alter table mail.accounts add column cut_pending boolean not null default false;
