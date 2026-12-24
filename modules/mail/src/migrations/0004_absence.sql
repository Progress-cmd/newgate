-- Réponse d'absence (D-109). Stalwart garde des instants ; NewGate garde le fuseau où les jours ont
-- été choisis : relus depuis un autre fuseau, le premier et le dernier jours seraient décalés.
alter table mail.accounts
  add column absence_time_zone text check (char_length(absence_time_zone) between 1 and 64);
