# Accès aux jeux et gestion des comptes

Les pages des jeux et leur connexion WebSocket sont protégées côté serveur. Les abonnements et paiements PayPal ne créent plus de comptes et ne donnent aucun droit d'accès. Seul un accès accordé explicitement par un administrateur dans l'application autorise un compte membre. Les mots de passe sont stockés sous forme de hachages `scrypt`.

## Stockage durable sur Render

Pour conserver la base des comptes, les jeux importés et les autres données locales, ajoute un **Persistent Disk** à ton service Render avec le point de montage `/var/data`, puis définis :

```text
GAME_DATA_FILE=/var/data/gryphon-accounts.json
```

Si `GAME_DATA_FILE` n'est pas défini, le serveur utilise `/var/data/gryphon-accounts.json` lorsque `/var/data` est accessible en écriture. Si le disque persistant n'est pas monté ou accessible, il démarre en utilisant un stockage temporaire et affiche un avertissement explicite; comptes, accès accordés/révoqués et réglages temporaires peuvent alors être perdus au redémarrage. Configure `GAME_DATA_FILE=/var/data/gryphon-accounts.json` et monte le Persistent Disk Render sur `/var/data` pour conserver ces données après redéploiement. Si des données existent déjà, copie d'abord le fichier de comptes actuel vers le disque, sans écraser une base plus récente. Ne place pas ce fichier dans le dépôt.

Les comptes administrateurs sont `gryphon.agency` (principal) et `mrbobo`. Chacun doit disposer de ses propres identifiants via `GAME_USERS_JSON` ou d'un compte existant dans le stockage pour pouvoir se connecter :

```json
{"gryphon.agency":"choisir-un-mot-de-passe-long-et-unique"}
```

Utilise un mot de passe d'au moins 12 caractères et garde cette variable secrète. Les autres comptes configurés ou anciens comptes abonnés n'ont aucun droit d'administration; un compte non administrateur doit recevoir un accès explicite depuis l'application. `GAME_ADMIN_USERS` ne permet pas d'ajouter d'autres administrateurs.

## Jeux gratuits : connexion TikTok et limite quotidienne

Les 19 jeux actuellement marqués gratuits dans la vitrine demandent une connexion TikTok Login Kit aux visiteurs sans session Griffon Arcade autorisée à accéder aux jeux. Un membre connecté avec cet accès n'a pas besoin de se connecter à TikTok et n'est pas soumis au suivi de temps TikTok. Pour les joueurs TikTok, la limite par défaut est de 60 minutes cumulées sur l'ensemble de ces jeux, remise à zéro à minuit (heure de Paris); les pages renvoient une réponse HTTP 403 une fois la limite atteinte ou si le pseudo est banni. Les autres jeux, notamment les jeux réservés aux membres, ne passent pas par ce contrôle.

La variante **Live Photo Printer Studio réaliste** est réservée aux comptes membres; le jeu **Live Photo Printer Studio** original reste ouvert aux joueurs TikTok selon les règles des jeux publics.

Pour activer Login Kit, crée ou configure une application sur [TikTok for Developers](https://developers.tiktok.com/), active **Login Kit** et autorise les scopes `user.info.basic` et `user.info.profile`. Le scope `user.info.profile` est requis pour recevoir le pseudo `username` vérifié. Dans la configuration de l'application, enregistre exactement cette redirect URI :

```text
https://jeu6boite.onrender.com/auth/tiktok/callback
```

Dans **Render > ton service > Environment**, définis `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` et `TIKTOK_REDIRECT_URI` avec les valeurs de l'application et l'URL ci-dessus. Ne saisis jamais le secret dans le dépôt, le navigateur ou une conversation. Redéploie ensuite le service. Si le scope du pseudo n'a pas été approuvé, la connexion échoue sans créer de session de jeu.

L'administration distincte **Membres et jeux gratuits** permet de régler la limite par défaut et d'inspecter les jeux gratuits. La section **Pseudos TikTok** permet de bannir chaque compte ou de lui attribuer une limite quotidienne différente; laisser sa limite vide fait hériter la valeur par défaut. Les comptes des joueurs sont identifiés côté serveur par l'empreinte de leur identifiant TikTok immuable (`open_id`); le jeton OAuth n'est pas conservé. Le suivi du temps se fait par signaux réguliers pendant qu'un jeu gratuit est ouvert. Les sessions TikTok de jeu expirent au redémarrage du serveur; les réglages et temps quotidiens sont conservés dans le fichier de comptes, donc un Persistent Disk Render sur `/var/data` est requis pour une persistance fiable.

## Comptes administrateurs et gestion des jeux

Les comptes `gryphon.agency` et `mrbobo` voient le tableau de bord et peuvent appeler les API d'administration; les autres comptes restent sur les pages publiques et leur espace membre autorisé. Cette restriction est vérifiée côté serveur, pas seulement par masquage de l'interface. Les deux administrateurs peuvent remplacer l'image d'un jeu, modifier son titre et sa description, masquer/restaurer un jeu intégré, ou importer et supprimer un jeu. Les paiements et liens d'abonnement PayPal ne sont plus proposés ni traités par l'application. Les vignettes par défaut sont fournies dans `images-vitrine/` et livrées avec le site. Les images personnalisées de la vitrine sont envoyées sur Cloudinary. Le disque persistant Render reste nécessaire pour la base des comptes et les fichiers des jeux importés. Chaque jeu importé doit être un fichier HTML autonome de 2 Mo maximum et avoir une image PNG, JPG ou WebP de 10 Mo maximum. La bibliothèque Médias accepte les fichiers jusqu’à 100 Mo chacun, dans la limite de 300 Mo et 100 fichiers par compte.

### Créateurs, TTS, accès et salons

Créer ou autoriser un compte depuis l'application lui accorde un accès permanent à tous les jeux, au TTS et aux outils. Il n'y a pas de durée ni d'expiration automatique. L'administrateur peut ensuite limiter certains services ou jeux, ou révoquer tout l'accès; la révocation invalide les sessions, ferme immédiatement les WebSockets actifs, arrête les alertes et animations déjà lancées, puis bloque les liens d'overlay/TTS, les fichiers médias privés et le carrousel. Les fichiers médias privés ne sont pas mis en cache. Les comptes administrateurs sont `gryphon.agency` et `mrbobo`; tous les autres comptes doivent recevoir cette autorisation manuelle.

Le panneau **Membres et accès aux jeux** réunit les comptes enregistrés et les identifiants définis dans `GAME_USERS_JSON`. Un compte uniquement issu d'un ancien abonnement reste sans accès tant que l'administrateur ne lui accorde pas l'accès depuis le formulaire. Le formulaire crée un nouveau compte ou convertit/réactive un compte existant sans changer son mot de passe, avec tout le catalogue et les services activés. Les jeux et le TTS peuvent ensuite être révoqués séparément, et une sélection de jeux reste persistante si l'administrateur décide de la limiter. Le cadenas de réglages par membre enregistre et verrouille le pseudo TikTok, le numéro de salon, les accès aux jeux/TTS, les liens TTS et la sélection des jeux. Un verrouillage empêche leur modification mais ne bloque pas la révocation globale de l'accès.

Un accès manuel ouvre tous les jeux, le TTS, les overlays et les outils par défaut; les jeux ou services peuvent être limités après attribution. Toute sélection de jeux enregistrée reste appliquée après les déploiements et n'inclut pas automatiquement les nouveaux jeux. Les pages de jeu vérifient côté serveur l'accès global et la sélection individuelle. Dans son espace membre, un joueur TTS autorisé peut associer son pseudo TikTok, créer son lien/code privé et connecter directement la voix à son live.

Le panneau affiche le **salon hôte**, les membres qui y sont connectés, leur jeu ouvert, leur heure d'arrivée, leur durée de présence et leurs autorisations. La liste se rafraîchit toutes les 10 secondes. L'administrateur attribue un numéro de salon de 1 à 9999 à chaque compte; cette attribution persiste jusqu'à sa révocation manuelle. Les sessions actives peuvent également recevoir un numéro temporaire. **Révoquer accès salon** suspend uniquement l'accès au salon; **Fermer le salon** invalide immédiatement les sessions de l'hôte et coupe les connexions aux jeux et au TTS. **Retirer de l'application** supprime le compte et ses réglages. La suppression locale ou la révocation d'un accès ne résilie pas un contrat PayPal récurrent existant : l'administrateur doit le résilier dans PayPal.

Le menu administrateur comporte deux pages : **Administrateur · page 1** pour la gestion des accès, du TTS et des jeux, et **Administrateur · page 2** pour les chambres et la présence en direct. La deuxième page affiche les chambres actives, les membres autorisés, les connexions en cours, le jeu ouvert, l'heure de connexion ainsi que le temps écoulé sur l'arcade et dans le jeu courant. Ces données sont rafraîchies toutes les 10 secondes; le temps indiqué correspond à la session/au jeu actuellement ouvert et n'est pas un historique après déconnexion. L'administrateur peut y attribuer ou retirer un numéro de chambre sans modifier les droits de jeux ou de TTS. **Fermer le salon** invalide immédiatement les sessions et coupe les connexions aux jeux et au TTS. **Retirer de l'application** supprime le compte et ses réglages sans délai de période payée. Pour un utilisateur défini dans `GAME_USERS_JSON`, le blocage reste mémorisé même si le mot de passe figure toujours dans la configuration. Cette suppression locale ne résilie pas un contrat PayPal existant.

Les anciens comptes avec abonnement ne sont pas autorisés automatiquement. Accorder un accès à un compte existant le rend indépendant de son historique de paiement et supprime ses anciennes dates d'expiration manuelles. Les anciens contrats PayPal restent gérés par PayPal et peuvent continuer à facturer tant qu'ils ne sont pas résiliés dans le compte PayPal correspondant. Pour les comptes autorisés, retirer l'autorisation TTS révoque également leur lien privé et déconnecte leur source audio; la réautorisation ne recrée pas le lien, le membre devra en générer un nouveau.

Après connexion, les membres autorisés voient leur espace membre. Lorsque le TTS leur est accordé, ils peuvent associer ou modifier leur pseudo TikTok, créer ou renouveler leur lien privé puis utiliser **Connecter mon TTS au live** pour démarrer la commande vocale dans leur navigateur. Le renouvellement invalide l'ancien lien; le membre doit remplacer l'URL de sa source navigateur. Seul l'administrateur peut révoquer le lien. Les réglages verrouillés par l'administrateur restent modifiables uniquement après déverrouillage. Si le TTS n'est pas autorisé, l'espace membre indique que l'administrateur doit d'abord rétablir ce droit. La sélection de jeux de chaque membre reste indépendante du TTS et continue d'appliquer exactement les jeux choisis par l'administrateur.

Les liens TTS sont individuels, leurs jetons ne sont stockés que sous forme d'empreinte et l'adresse complète n'est affichée qu'au moment de sa création ou de son renouvellement. Le membre peut remplacer son propre lien et pseudo; l'ancien jeton est invalidé et l'administrateur seul peut révoquer le lien. L'administrateur peut révoquer le TTS ou tout l'accès sans attendre la fin d'une période de paiement; cette action coupe les sources TTS et commandes vocales actives. L'administrateur connecté conserve l'accès à ses jeux même si son compte est marqué révoqué; son mot de passe reste nécessaire pour ouvrir une session.

Les panneaux du bureau administrateur ne peuvent pas être masqués. Fais-les glisser avec le bouton **Déplacer** pour choisir leur ordre, puis clique sur **Épingler ici** pour verrouiller leur position. Clique sur **Enregistrer mon bureau** pour conserver la disposition et les épingles lors des prochaines visites. **Annuler mes changements** rétablit la dernière disposition enregistrée. Les préférences sont propres à chaque compte administrateur; les anciens panneaux masqués sont automatiquement réaffichés.

La loupe verte indique le nombre de comptes authentifiés présents dans l'application. Le tableau de présence affiche les pages de jeu ouvertes, leur durée et le salon attribué. La présence est actualisée toutes les 15 secondes et considérée terminée après 45 secondes sans signal ; les durées en cours ne sont pas conservées après le redémarrage du serveur.

Le panneau affiche aussi le nombre quotidien de comptes authentifiés distincts ayant ouvert l’accueil ou un jeu, selon le jour civil de Paris. Ce compteur est enregistré une seule fois par compte et par jour dans le stockage persistant; les journées précédentes sont conservées. Le suivi commence après le déploiement de cette fonctionnalité : les visites antérieures ne peuvent pas être reconstituées.

Les accès accordés et les révocations faites par l'administrateur sont enregistrés durablement et restent en place lors des actualisations et redémarrages. Sur Render, un disque persistant monté sur `/var/data` est requis pour conserver les comptes et décisions d'accès lors des redémarrages et redéploiements.

Pour utiliser le bouton **Enregistrer l’image**, crée un compte Cloudinary puis ajoute **soit** `CLOUDINARY_URL`, **soit** les trois variables séparées dans **Render > ton service > Environment**. Avec l'URL Cloudinary complète :

```text
CLOUDINARY_URL=cloudinary://<clé_api>:<secret_api>@<nom_du_cloud>
```

Ou avec les variables séparées :

```text
CLOUDINARY_CLOUD_NAME=<nom_du_cloud>
CLOUDINARY_API_KEY=<clé_api>
CLOUDINARY_API_SECRET=<secret_api>
```

Récupère les vrais identifiants dans les paramètres de ton compte Cloudinary. Garde le secret confidentiel : l'URL ou le secret est utilisé uniquement par le serveur, ne doit jamais être placé dans le HTML ni communiqué aux joueurs, et ne doit pas être partagé dans une conversation. Après avoir enregistré la variable et redéployé le service, connecte-toi comme administrateur, sélectionne un jeu, choisis une image PNG, JPG ou WebP de 10 Mo maximum, puis clique sur **Enregistrer l’image**. Le serveur signe l’envoi à Cloudinary et la vitrine utilise l’adresse sécurisée renvoyée par le fournisseur. Si Cloudinary n'est pas configuré ou refuse l'envoi, l'application affiche une erreur et n'annonce pas l'image comme enregistrée.

Les jeux HTML importés exécutent du JavaScript dans l'origine du site. Importe uniquement du code que tu as écrit ou vérifié ; ne télécharge jamais un fichier de jeu non fiable. Les fichiers HTML importés sont actuellement autonomes ; les ressources supplémentaires qu'ils référencent doivent déjà être disponibles par URL.

## Accès membres et contrats de paiement existants

L'inscription et les paiements PayPal sont désactivés dans l'application. Les anciennes routes de création et de confirmation d'abonnement refusent les nouvelles demandes; les notifications webhook PayPal sont ignorées et ne modifient aucun accès. Un ancien abonnement ne constitue pas une autorisation : l'administrateur doit accorder explicitement un accès membre depuis l'application.

Désactiver les paiements et révoquer un accès ne résilie pas automatiquement les contrats de paiement récurrents déjà établis chez PayPal. Pour arrêter ces prélèvements, ouvre le compte PayPal qui détient les contrats et annule chacun d'eux dans PayPal. Les variables `PAYPAL_*` ne sont plus nécessaires à l'application.

Les sessions durent 12 heures pour les comptes configurés et jusqu'à 30 jours pour les comptes membres; elles expirent au redémarrage du serveur. L'accès aux jeux et au TTS est vérifié côté serveur à partir de l'autorisation administrative persistante. L'accueil et les jeux explicitement ouverts au public restent accessibles sans compte membre.
