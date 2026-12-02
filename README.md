# Courses du mois 🛒

Application web installable (PWA) pour gérer la cagnotte des courses du mois d'une colocation.

- Chaque colocataire a son compte et rejoint le logement avec un lien ou un code d'invitation.
- Chaque mois, chacun déclare ce qu'il verse (plusieurs versements possibles).
- Cagnotte = reste du mois précédent + contributions du mois.
- Les dépenses (montant, date, description obligatoire, photo facultative) sont déduites de la cagnotte uniquement.
- La photo (ticket de caisse, courses…) est compressée sur le téléphone puis stockée dans un espace
  privé Supabase Storage, visible uniquement par les membres du logement.
- Le reste est reporté automatiquement sur le mois suivant.
- Une dépense qui dépasse le montant restant est refusée.
- Les mois terminés sont verrouillés (lecture seule).
- Chacun peut modifier ou supprimer ses propres saisies du mois en cours.
- Synchronisation en temps réel entre colocataires.

## Technique

- Front : HTML / CSS / JavaScript sans étape de build, hébergé sur Vercel.
- Données, comptes et temps réel : Supabase (offre gratuite).
- Toutes les règles (mois clos, solde jamais négatif, droits de modification) sont appliquées
  côté serveur dans `supabase/schema.sql` (triggers + Row Level Security).

## Mise en place

1. Créer un projet Supabase, exécuter `supabase/schema.sql` dans le SQL Editor.
   (Projet déjà en place avec les parties 1 et 2 ? Exécuter seulement `supabase/partie-3-photos.sql`.)
2. Authentication → Providers → Email : désactiver « Confirm email » (recommandé).
3. Renseigner l'URL du projet et la clé publishable dans `config.js`.
4. Importer le dépôt dans Vercel (aucun réglage nécessaire), puis déployer.
5. Dans Supabase → Authentication → URL Configuration, mettre l'adresse Vercel dans « Site URL »
   (utile pour les e-mails de réinitialisation du mot de passe).
