# Biathlon

L’espace `/biathlon`, accessible depuis le menu, est commun aux comptes EJ Prono.
Il possède ses propres courses, pronostics et classements par saison, indépendants
des concours et des points de football. Il ne crée pas automatiquement de ligues
privées dans la table `concours`.

## Initialisation

1. Exécuter [`supabase/biathlon.sql`](../supabase/biathlon.sql), puis
   [`supabase/biathlon_ibu.sql`](../supabase/biathlon_ibu.sql) dans l’éditeur SQL
   du projet Supabase utilisé par l’application. Les scripts sont transactionnels
   et peuvent être rejoués **dans cet ordre**. Ils utilisent les tables existantes
   `auth.users` et `profiles` (`id`, `pseudo`).
2. Utiliser les variables déjà présentes : `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` et `SUPABASE_SERVICE_ROLE_KEY`.
3. Se connecter avec un profil `is_admin = true` et ouvrir `/biathlon`.

La migration n’est pas exécutée automatiquement au démarrage. Si elle manque,
l’interface affiche une erreur explicite. La clé de service reste exclusivement
sur le serveur. Aucun accès SQL direct n’est accordé aux clients anonymes ou
authentifiés ; les appels API vérifient la session et le rôle administrateur.

## Préparer une course

### Démarrage officiel après les essais

Le script [`supabase/biathlon_official_start.sql`](../supabase/biathlon_official_start.sql)
fixe le début du classement officiel 2026-2027 au **4 décembre 2026 à 00 h, heure
de Paris**, avant les premières courses d'Hochfilzen. Il doit être exécuté après
les autres migrations biathlon. Il prend effet immédiatement, sans déploiement.
Les courses précédentes, leurs pronostics et leurs points par course restent
dans l'historique mais ne contribuent plus au général ni aux classements par
spécialité, aux podiums trouvés et aux positions exactes. Les anciens participants
restent affichés à zéro. Les bilans d'étape utilisent le même classement corrigé.
Rejouer les migrations qui redéfinissent `biathlon_ranking` nécessite de rejouer
ce script en dernier pour conserver la prise en compte de cette date de départ.

### Saisie administrateur

Dans « Administration du biathlon », choisir la saison, la spécialité, la
catégorie et le départ. Le champ de date utilise l’heure locale du navigateur ;
la date enregistrée est en UTC et les courses sont affichées en heure de Paris.

Coller les partants sous la forme :

```text
identifiant-ibu;Nom du biathlète;FRA;2
autre-identifiant;Autre biathlète;NOR;15
troisieme-identifiant;Biathlète non classé;SWE;
```

Les noms ci-dessus sont un exemple de format, pas des données de course.
Pour un relais, les concurrents sont les nations ; utiliser `FRA`, `NOR`, etc.
comme identifiants. Le rang doit provenir du classement de **la spécialité et
de la catégorie sélectionnées**, jamais du classement général individuel.
Les deux relais mixtes sont distingués. Les individuels courts utilisent la
spécialité « Individuel ».

Avant le premier résultat de la spécialité et de la catégorie, sélectionner le
classement final de la saison précédente. Dès qu’un résultat officiel antérieur
est enregistré dans cette catégorie et cette spécialité, cette référence est
refusée à l’ouverture : il faut utiliser les rangs de la saison actuelle.
Le rang vide désigne un concurrent non classé dans la référence choisie.

Créer le brouillon, vérifier les rangs et les cotes dans l’aperçu administrateur,
puis cliquer « Figer les cotes et ouvrir ». L’ouverture est irréversible et
fige les cotes pour tous les joueurs. Un brouillon erroné peut être annulé et
recréé. Une course commencée ne peut pas être ouverte aux pronostics.

## Barème

| Rang de la spécialité | Course individuelle | Rang du relais | Relais |
| --- | ---: | --- | ---: |
| 1 à 3 | 5 | 1 à 3 | 2 |
| 4 à 10 | 6 | 4 à 6 | 3 |
| 11 à 20 | 8 | 7 à 10 | 4 |
| 21 à 40 | 10 | 11+ ou non classé | 5 |
| 41+ ou non classé | 12 | — | — |

Chaque joueur sélectionne trois concurrents distincts dans l’ordre.
Un concurrent sur le podium rapporte sa cote ; à la position exacte, deux fois
sa cote. Hors du podium ou sans classement : zéro. Aucun bonus de trio.
Le serveur vérifie la fermeture au départ avec l’horloge de PostgreSQL,
indépendamment de l’heure de l’appareil. La sauvegarde est un upsert par course
et par joueur. Les pronostics des autres joueurs ne sont jamais exposés.

## Résultats et classements

Après la course, saisir le classement officiel complet dans l’administration.
Une case vide signifie non partant, abandon ou disqualification ; toutes les
places du podium doivent être présentes (les ex æquo sont acceptés).
Les points sont calculés uniquement après publication du résultat officiel.

Le classement général additionne toutes les courses de la saison. Les filtres
affichent les classements par spécialité et, au besoin, par catégorie. Des points
identiques donnent le même rang. « Podiums trouvés » compte les concurrents
pronostiqués présents dans les trois premiers, pas les trios complets.

Une correction officielle remplace tous les rangs de la course dans une
transaction ; les classements sont calculés sur les résultats courants, donc
aucun double comptage n’est possible. Une annulation neutralise les points.
L’interface recharge les données toutes les 30 secondes lorsqu’elle est visible.

## Synchronisation IBU avec la clé publique

L’import utilise le [Datacenter officiel](https://www.biathlonresults.com/) et
son Sport API (`https://biathlonresults.com/modules/sportapi/api/`). Il récupère
la clé publiée dans les scripts du site et la conserve dans une table accessible
seulement au serveur. Après un refus `401`, il récupère la nouvelle clé et rejoue
la requête **une seule fois**. Aucune clé n’est codée en dur, envoyée aux joueurs,
incluse dans les réponses de l’API ou affichée dans les journaux.

Une variable serveur facultative `IBU_API_KEY` permet de fournir une clé explicite,
par exemple après obtention d’un accès personnel. Sans elle, la clé publique est
découverte automatiquement. Son accès n’est pas garanti par un contrat IBU.

Dans `/biathlon`, le panneau administrateur « Connexion IBU » permet de lancer
la synchronisation. Elle :

- importe le calendrier en brouillons, sans ouvrir de courses rétroactives ;
- récupère les listes de départ dans les 48 heures précédant chaque course ;
- utilise le classement **de la spécialité et de la catégorie**, puis celui de la
  saison précédente si cette spécialité n’a pas encore de résultat ;
- ouvre les pronostics et fige les cotes quand la liste des partants est prête ;
- ne publie les résultats que si le calendrier porte `FINISHED` et `OFFICIAL`,
  et si la réponse `Results` confirme un résultat et non une liste de départ ;
- corrige les résultats dont l’empreinte a changé, sans cumuler les points ;
- neutralise les courses déclarées annulées par la source.

Les rangs des relais hommes et femmes proviennent de leurs coupes respectives.
L’IBU regroupe les deux formats mixtes dans une coupe : EJ Prono reconstruit donc
deux classements séparés en additionnant les points `WC` de chaque nation dans
les résultats officiels de Coupe du monde du format concerné. Les points des
Championnats du monde ne sont pas ajoutés à ces classements. Des totaux égaux
donnent le même rang. Au premier relais d’un format, son historique de la saison
précédente sert de référence.

La liste et les cotes restent figées après ouverture. Un concurrent ajouté à
l’arrivée peut apparaître dans les résultats mais ne modifie aucun pari existant.
Un concurrent de la liste initiale absent du résultat officiel reçoit zéro point.
Un report met à jour l’horaire affiché sans prolonger la fenêtre de pronostic
initiale ; un départ avancé avance aussi sa fermeture. Une annulation manuelle
n’est jamais annulée automatiquement par l’import.

Les courses manuelles restent indépendantes : elles ne sont ni écrasées ni
rapprochées automatiquement d’une course IBU. Éviter de créer manuellement une
course qui sera également importée. Les brouillons IBU se trouvent dans le
panneau d’administration. Les prochaines courses IBU sont aussi visibles pour
les joueurs avec leur date et « En attente des partants », sans formulaire ni
cotes avant l'ouverture. Les six prochaines courses sont affichées par défaut,
avec un bouton pour dérouler le calendrier complet. Les brouillons créés
manuellement restent réservés aux administrateurs.

Les épreuves devenues officielles ou annulées passent automatiquement dans un
historique replié, trié des plus récentes aux plus anciennes. Les prochaines
courses restent en tête de la page ; les courses démarrées restent visibles
dans une section dédiée tant que leur résultat officiel n'a pas été reçu.
Le repli de l'historique ne supprime aucune donnée et ne change pas les points.

### Activer la tâche automatique avec Vercel Hobby

Les tâches Vercel Hobby ne permettent pas une fréquence de cinq minutes. La
planification fournie s’exécute depuis **Supabase Cron** et appelle une fonction
Next.js de l’application ; aucun abonnement Vercel Pro n’est nécessaire pour
utiliser ce mécanisme. Les quotas ordinaires Supabase et Vercel s’appliquent.

1. Déployer le code et appliquer les deux migrations dans l’ordre indiqué.
2. Créer une valeur aléatoire d’au moins 32 caractères pour `CRON_SECRET` dans les
   variables serveur Vercel, puis redéployer. Ne pas employer une clé Supabase.
3. Dans **Supabase Vault**, ajouter :
   - `ej_prono_app_url` : l’URL HTTPS publique de production, sans slash final ;
   - `ej_prono_cron_secret` : la même valeur que `CRON_SECRET`.
4. Exécuter [`supabase/biathlon_ibu_schedule.sql`](../supabase/biathlon_ibu_schedule.sql).
   Le script crée une tâche `ej-prono-ibu` toutes les cinq minutes. Le rejouer
   met à jour la tâche existante. La tâche nécessite les extensions Supabase
   `pg_cron`, `pg_net` et Vault. Utiliser le domaine de production accessible au
   planificateur ; une URL de prévisualisation protégée ne convient pas.
5. Lancer un premier import depuis le panneau administrateur et vérifier les
   deux prochaines exécutions dans Supabase Cron et le panneau « Connexion IBU ».

Endpoint : `POST /api/biathlon/ibu/sync`, autorisé avec un jeton de session
administrateur **ou** `Authorization: Bearer <CRON_SECRET>`. Le paramètre facultatif
`?season=2026-2027` sélectionne une saison ; sans lui, la saison actuelle est
déterminée automatiquement. Aucune route de synchronisation publique non
authentifiée n’est exposée. Une synchronisation simultanée ou lancée moins de
quatre minutes après la précédente est ignorée grâce à un verrou en base.

Arrêt de la planification :

```sql
select cron.unschedule('ej-prono-ibu');
```

### Surveillance et reprise

Le panneau affiche la dernière tentative, le dernier succès, l’erreur et le
nombre d’échecs consécutifs. Un import interrompu est détecté à l’expiration du
verrou ; une dernière réussite datant de plus de 30 minutes est signalée comme
ancienne. Ce suivi est visible dans l’administration et les erreurs sont
inscrites dans les logs serveur ; **aucun mail ni notification n’est envoyé**.

Un `403` ou un échec de renouvellement de clé suspend les tentatives pendant une
heure. Un `429` respecte `Retry-After` (au moins cinq minutes, au plus un jour ;
30 minutes en l’absence d’indication). Les autres erreurs attendent cinq minutes.
La prochaine tâche reprend automatiquement quand la pause est terminée.
Les dernières données restent disponibles ; aucun classement n’est effacé.
La saisie administrateur des courses et résultats reste utilisable en secours.

Les calendriers et classements sont mis en cache : les événements actifs et
résultats récents sont revérifiés à chaque passage de cinq minutes ; les anciens
résultats sont revérifiés au plus une fois par semaine. Le calendrier complet et
la liste des coupes sont conservés six heures. Il s’agit d’un import périodique,
pas du chronométrage tir par tir en temps réel.

Les migrations, secrets et la tâche doivent être configurés dans le projet
hébergé pour que cette surveillance fonctionne hors d’une session locale.

## États de course, participants et notifications

Après les deux migrations initiales, exécuter
[`supabase/biathlon_live_notifications.sql`](../supabase/biathlon_live_notifications.sql)
dans Supabase, puis déployer le code. La tâche Supabase toutes les cinq minutes
déjà installée est conservée. Cette migration nécessite la table
`push_subscriptions` du système de notifications existant ; elle est rejouable
et n'envoie pas de notifications pour les résultats déjà publiés à l'installation.

Les cartes affichent « Course en cours » lorsque l'IBU signale un direct, puis
« En attente du résultat officiel » lorsqu'elle signale une arrivée terminée ou
provisoire. Les pronostics restent fermés au départ même si le statut IBU tarde
à arriver. Sans état exploitable, le panneau indique qu'il attend des informations
IBU ; aucune durée de course n'est inventée. L'actualisation reste périodique,
pas un suivi des tirs en temps réel.

Le nombre de participants de la saison compte les comptes distincts ayant
enregistré au moins un pronostic, y compris pour une course ensuite annulée.
Chaque carte affiche le nombre de pronostics de sa course. Le détail des choix
est agrégé par concurrent et par position et ne devient accessible qu'à la
fermeture, vérifiée côté PostgreSQL. Les pourcentages ont pour dénominateur le
nombre de joueurs de la course. Aucun identifiant de joueur ni choix personnel
d'un autre joueur n'est exposé par cette API.

Les alertes sont réservées aux parieurs possédant un abonnement push actif :

- Résultat : points personnels du pronostic après publication officielle, y
  compris zéro point. Une correction avant l'envoi actualise le message en
  attente ; une correction après l'envoi ne déclenche pas de nouvelle alerte.
- Bilan : rang et total du classement général de la saison, figés à la fin de
  l'étape. L'import attend que toutes les courses du calendrier de cette étape
  soient officielles ou annulées et que les courses pronostiquées en local aient
  été jugées. L'heure `EndDate` fournie par l'IBU n'est pas utilisée pour couper
  prématurément le week-end. Les étapes terminées depuis plus de 48 heures ne
  déclenchent pas de bilan rétrospectif.

Chaque joueur peut désactiver séparément ces deux alertes dans « Mes notifications
biathlon » et activer son appareil. Les préférences sont liées au compte et
respectées à nouveau juste avant l'envoi. La permission du navigateur et un
abonnement enregistré sont nécessaires. Les comptes sans pronostic concerné ne
reçoivent rien : cela permet de tester avec deux ou trois participants avant
l'ouverture plus large, sans diffusion à l'ensemble des utilisateurs.

Les variables VAPID existantes (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, et facultativement `VAPID_SUBJECT`) sont réutilisées. Les
messages sont mis en file dans la même transaction que le résultat ; la tâche
IBU envoie ensuite au plus 20 notifications par passage, par lots de cinq.
Un échec push n'empêche pas l'enregistrement des résultats ni des points. Les
abonnements expirés sont désactivés, les erreurs temporaires réessayées jusqu'à
cinq tentatives, et les messages vieux de plus de deux jours ne sont plus envoyés.
Les envois sont dédoublonnés par course/étape, compte et appareil. Un identifiant
stable permet au navigateur de remplacer une éventuelle retransmission réseau
plutôt que d'empiler les mêmes alertes ; le transport push reste un service à
livraison non garantie.

Une notification ouvre directement le classement général de la bonne saison.
Les erreurs de configuration VAPID/migration sont consignées dans les logs de
la fonction `/api/biathlon/ibu/sync`. Aucun envoi réel n'est effectué par les
tests locaux : le transport est simulé et les fonctions métier utilisent une
base PostgreSQL en mémoire.

## Vérification locale

### Actualités

La page Biathlon affiche les trois dernières actualités issues des flux RSS de
Biathlon Live et de la rubrique Biathlon de la FFS. Un filtre permet de consulter
chaque source séparément. Les titres sont triés par date et dédoublonnés par URL ;
les articles restent sur leur site d’origine. Les flux sont mis en cache pendant
15 minutes et le panneau s’actualise périodiquement lorsqu’il est visible.
Si une source échoue, l’autre reste affichée. Si les deux échouent, les titres
déjà reçus dans la session restent visibles avec un message d’indisponibilité.
Ce panneau ne nécessite aucune migration SQL et n’envoie pas de notification.

### Commandes

```bash
npm run test:biathlon
npm run check:ibu -- 2026-2027
npm run build
```

Les tests nécessitent Node.js 22.18+ (lecture native de TypeScript) et utilisent
PGlite en mémoire, sans connexion ni modification du Supabase réel. Ils
exécutent la migration PostgreSQL et vérifient le barème, les cotes par
spécialité, le verrouillage, les résultats, les corrections, les classements,
les annulations et les permissions SQL. Ils testent aussi l’orchestrateur
complet avec une API de test : import, cotes, résultat officiel, blocage, reprise
et correction. `check:ibu` interroge réellement l’IBU en lecture seule et ne
modifie aucune base de données. Il ne produit ni ne conserve la valeur de la clé.
