# Configuration Twitch de Griffon Arcade

> **Mise en attente :** aucun lien ni bouton Twitch n’est actuellement affiché dans l’application. Garde ces instructions pour une activation ultérieure, uniquement quand elle sera demandée.

Ce dossier contient les étapes pour activer les liens Twitch des overlays. **N’y inscris pas le Client Secret ni la clé de chiffrement.**

## 1. Créer l’application Twitch

Dans la console développeur Twitch, crée une application. Déclare cette URL comme URL de redirection OAuth :

```text
https://jeu6boite.onrender.com/auth/twitch/callback
```

Récupère le **Client ID** et génère un **Client Secret**.

## 2. Ajouter les variables dans Render

Dans Render, ouvre le service Griffon Arcade, puis **Environment**. Ajoute les quatre variables ci-dessous une par une :

| Clé | Valeur |
| --- | --- |
| `TWITCH_CLIENT_ID` | Le Client ID de l’application Twitch |
| `TWITCH_CLIENT_SECRET` | Le Client Secret généré dans Twitch |
| `TWITCH_REDIRECT_URI` | `https://jeu6boite.onrender.com/auth/twitch/callback` |
| `TWITCH_TOKEN_ENCRYPTION_KEY` | Une clé hexadécimale aléatoire de 64 caractères |

Pour générer la clé dans PowerShell, exécute :

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Colle les 64 caractères produits comme valeur de `TWITCH_TOKEN_ENCRYPTION_KEY`. Conserve cette clé durablement et ne la régénère pas après avoir connecté des comptes Twitch : les jetons Twitch enregistrés sont chiffrés avec elle.

## 3. Déployer le code

Les variables Render ne suffisent pas à elles seules : le code de l’intégration doit également être publié et déployé. Vérifie que le déploiement Render utilise la version qui contient les changements Twitch. Le callback retournera une erreur tant que cette version n’est pas en ligne.

## 4. Relier Twitch et récupérer les liens

Après le déploiement :

1. Connecte-toi à Griffon Arcade.
2. Ouvre **Configurer mon overlay** et clique sur **Connecter Twitch**.
3. Autorise les événements nécessaires.
4. Copie le lien Twitch correspondant à l’effet voulu.
5. Dans Streamlabs, ajoute une **Source navigateur** et colle ce lien.

Les liens TikTok restent distincts. Les liens Twitch couvrent les follows, abonnements, cadeaux d’abonnements, Bits, raids, messages du chat et récompenses de points. Le compteur d’objectifs Twitch utilise les follows à la place des likes TikTok. Twitch n’a pas d’équivalent direct aux likes ni aux cadeaux TikTok.
