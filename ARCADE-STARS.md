# Portefeuilles d’étoiles TikTok

Le serveur injecte automatiquement `arcade-stars.js` dans les pages de jeu Griffon Arcade, y compris les jeux importés. Les profils TikTok partagent une identité, mais les soldes sont séparés par compte de créateur : le même spectateur peut donc avoir un solde différent sur le live de chaque créateur. Ce script gère les commandes de chat `étoile`, `!étoile`, `*` et `run`. Une commande `run` débite le solde du créateur du live connecté en une fois, dans la limite de 44 000 étoiles par commande; un solde nul n’est pas débité.

Pour créditer un gain réellement attribué en étoiles dans un jeu, appelez le portefeuille au moment précis où la victoire est confirmée :

```js
if (amount > 0 && window.ArcadeStars) {
  window.ArcadeStars.award({ username, amount })
    .catch(error => console.error('Étoiles non enregistrées :', error));
}
```

N’appelez pas cette méthode pour des points, des dégâts, des pièces ou des gains de démonstration. `username` doit correspondre au pseudo TikTok vu sur le live connecté. Le serveur résout le profil stable et conserve le solde et l’avatar dans le stockage des données du compte.

Le solde peut être lu depuis un jeu avec `await window.ArcadeStars.getBalance(username)`. Les erreurs de lecture et d’attribution sont rejetées par les méthodes; les jeux doivent les signaler plutôt que présenter un crédit réussi.

Dans Montgolfières Tour, « étoile » affiche la bannière du portefeuille avec le pseudo, la photo et le solde. Le premier ballon LIVE à atteindre la stratosphère clôt la manche et reçoit 40 % des pièces des cadeaux LIVE de cette manche, converties en étoiles avec un arrondi à l’étoile inférieure. Les autres ballons LIVE sont retirés et le pot est remis à zéro. `RUN` dépense les étoiles du joueur pour accélérer son ballon, mais n’alimente pas le pot; son impulsion est volontairement inférieure à celle des cadeaux. Les ballons et cadeaux simulés ne peuvent pas gagner ni créditer d’étoiles.

Dans SQUID STORM, les étoiles d’un personnage tombé sont créditées au joueur associé au cadeau ou au `RUN` qui l’a lancé. Une étoile dépensée avec `RUN` lance un personnage; si la réserve ne permet pas de tous les jouer, les étoiles inutilisées sont remboursées. Les simulations ne créditent jamais le portefeuille. Le jeu ne présente une récompense comme créditée qu’après confirmation du serveur; les erreurs sont signalées dans le panneau de contrôle.

Dans Tower Up, un bonus d’une étoile est attribué au bâtisseur LIVE après chaque cinquième étage posé. Les actions simulées n’attribuent aucune étoile; `RUN` ajoute des étages à la file de construction et les éventuelles actions refusées sont remboursées.

Dans City Hunter, chaque cadeau TikTok déclenche une attaque dont la valeur correspond aux pièces du cadeau. Le choix « loup » ou « reine »/« renne » conserve le camp du spectateur; sans choix, l’attaque vise le camp en retard (Loup en cas d’égalité). À la fin d’une manche gagnée, le spectateur ayant le plus contribué au camp gagnant reçoit la récompense calculée dans le portefeuille du créateur connecté. La commande « étoile » affiche le solde de ce spectateur pour ce live.

Dans Train Gemini, la commande « étoiles » affiche le solde avec la photo et le pseudo du joueur. Un `RUN` dépense ses étoiles en une attaque de même valeur en PV. Lorsqu’un convoi est détruit, le joueur ayant infligé le plus de dégâts réels (dégâts collatéraux inclus) gagne 40 % des étoiles RUN dépensées contre ce convoi, arrondies à l’entier inférieur. En cas d’égalité, le dernier joueur ayant infligé des dégâts l’emporte. Le crédit est confirmé avec `ArcadeStars.award`; les actions simulées ne contribuent pas au classement ni aux récompenses.

Dans le Stand de tir néon, chaque étoile dépensée avec `RUN` ajoute un tir en attente; un toucher de l’écran consomme un tir. Par défaut, les cibles cachent 0 ou 1 étoile; les réglages permettent de sélectionner certaines animations pour garantir 2 étoiles. Après un impact, la cible révèle sa récompense. Une cible touchée en partie réelle crédite le portefeuille selon sa valeur; les simulations ne créditent jamais d’étoiles. Le jeu n’a ni limite de temps ni score.
Dans Pêche aux Canards TikTok, chaque pièce d

Dans Coin Pusher 2000, les cadeaux LIVE et les RUN alimentent le cycle automatique de cartes : 33 % des pièces cumulées dans le cycle forment la valeur totale des cartes. Cette valeur est répartie en plusieurs cartes selon les valeurs habituelles (300, 100, 30, 10, 2 et 1 étoiles); par exemple, 500 pièces RUN donnent 165 étoiles de cartes (100 + 30 + 30 + 2 + 2 + 1). Chaque carte est attribuée par un tirage aléatoire indépendant parmi toutes les personnes ayant des pièces LIVE dans le jeu (file d’attente ou plateau) au moment où elle tombe, sans priorité pour la personne qui a envoyé le cadeau. S’il n’y a aucun joueur actif, les cartes restent en attente jusqu’à ce qu’un joueur ait des pièces dans le jeu. Les anciennes récompenses en attente sont également réparties en cartes standard lors de leur dépôt et attribuées aux joueurs actifs au moment de la chute. Seules les cartes et les lingots réellement récupérés créditent le portefeuille avec `ArcadeStars.award`, au joueur tiré au sort pour la carte. Les anciennes cartes et lingots sans propriétaire sont retirés au chargement. Le stock initial comporte 256 cartes (100 à 1 étoile, 100 à 2, 25 à 10, 25 à 30, 5 à 100 et 1 à 300); un lingot vaut 50 étoiles et est ajouté par défaut après 10 cartes créditées. Le panneau permet de modifier les stocks, d’ajouter des valeurs de carte et de régler ou désactiver la fréquence des lingots. Les simulations n’ont pas de propriétaire LIVE et ne créditent jamais d’étoiles. Les gains non confirmés sont conservés dans le navigateur par compte et réessayés avec le même identifiant de transaction ; si le stockage local est indisponible, le panneau demande de ne pas fermer la page.

Sur Render, configurez un disque persistant monté sur `/var/data` pour conserver les profils, les étoiles et les photos après un redémarrage ou un nouveau déploiement.

Les comptes Arcade autorisés par l’administrateur conservent leur accès sans échéance jusqu’à révocation manuelle. L’accès complet et les révocations sont stockés avec les comptes dans le stockage persistant. Les profils TikTok sont communs pour reconnaître les spectateurs; leurs soldes sont stockés séparément par compte de créateur.
