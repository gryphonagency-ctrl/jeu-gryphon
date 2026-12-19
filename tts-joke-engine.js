(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.TtsJokeEngine = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const tones = ['gentil', 'drole', 'sarcastique', 'absurde'];
    const categories = ['devinette', 'jeu-de-mots', 'absurdite', 'spectateur'];
    const recent = new Set();

    function clean(value, maxLength = 240) {
        return String(value || '')
            .replace(/https?:\/\/\S+/gi, '')
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, maxLength);
    }

    function pick(items) {
        return items[Math.floor(Math.random() * items.length)];
    }

    function detectTone(comment, forcedTone) {
        if (tones.includes(forcedTone) && forcedTone !== 'adaptatif') return forcedTone;
        if (/gentil|doux|mignon|gentiment|sympa/iu.test(comment)) return 'gentil';
        if (/sarcastique|ironie|taquin|méchant|méchamment/iu.test(comment)) return 'sarcastique';
        if (/absurde|bizarre|n'importe quoi|pingouin|chaos/iu.test(comment)) return 'absurde';
        return pick(tones);
    }

    function detectCategory(comment) {
        if (/pourquoi|comment|devin|quelle est|quel est|qui est/iu.test(comment)) return 'devinette';
        if (/mot|jeu de mots|calembour|blague|humour/iu.test(comment)) return 'jeu-de-mots';
        if (/absurde|pingouin|chaos|bizarre|n'importe quoi/iu.test(comment)) return 'absurdite';
        return pick(categories);
    }

    function safeForHumor(comment) {
        return !/(\b(?:suicide|terror|terroris|viol|violence|nazi|hitler|racist|racisme|handicap mental)\b)/iu.test(comment);
    }

    function uniqueText(text) {
        const key = text.toLocaleLowerCase('fr');
        if (recent.has(key)) return false;
        recent.add(key);
        if (recent.size > 30) {
            const oldest = recent.values().next().value;
            recent.delete(oldest);
        }
        return true;
    }

    function withSubject(comment) {
        const words = clean(comment, 80)
            .replace(/^[^a-zA-ZÀ-ÿ0-9]+|[^a-zA-ZÀ-ÿ0-9]+$/g, '')
            .split(/\s+/)
            .filter(word => word.length >= 4);
        return words.length ? pick(words).replace(/[,.!?;:]/g, '') : 'ton commentaire';
    }

    function generate(options = {}) {
        const comment = clean(options.comment || 'Salut');
        const username = clean(options.username || '', 32).replace(/^@/, '');
        const replyToComment = clean(options.replyToComment || '', 120);
        const replyToUsername = clean(options.replyToUsername || '', 32).replace(/^@/, '');
        const forcedTone = clean(options.tone || 'adaptatif', 20).toLocaleLowerCase('fr');
        const subject = withSubject(replyToComment || comment);

        if (!safeForHumor(comment) || !safeForHumor(replyToComment)) {
            return {
                text: 'Cette conversation mérite une pause. Revenons à une blague légère, sans cible ni tristesse.',
                tone: 'gentil',
                category: 'spectateur'
            };
        }

        const tone = detectTone(comment, forcedTone);
        const category = detectCategory(replyToComment || comment);
        const prefix = username ? `@${username}, ` : '';
        let candidates = [];

        if (replyToComment) {
            const replyPrefix = replyToUsername ? `Tu réponds à @${replyToUsername} avec « ${replyToComment} » ? ` : 'Tu réponds à ça ? ';
            candidates = [
                `${prefix}${replyPrefix}${pick(['Ça, c’est une situation qui a besoin d’un mode manuel.', 'Même mon Wi-Fi a demandé la version courte.', 'C’est le genre de réponse qu’un pingouin approuverait avec un petit pas de côté.'])}`,
                `${prefix}Pour « ${subject} », ${pick(['j’ai trois réponses : aucune, une autre, et celle du pingouin.', 'la logique a quitté le groupe sans prévenir.', 'on peut appeler ça une démonstration absurde.'])}`,
                `${prefix}${pick(['D’accord.', 'Très bien.', 'Je note.'])} ${pick(['Ton argument est si rond qu’il pourrait rouler jusqu’à l’aube.', 'Cette idée porte des pantoufles : elle a décidé de ne pas s’arrêter.', 'Même le dictionnaire a mis cette réponse entre parenthèses.'])}`
            ];
        } else if (category === 'devinette') {
            candidates = [
                `${prefix}Devinette : pourquoi ${subject} ne répond jamais dans un ascenseur ? Il a peur des étages bizarres.`,
                `${prefix}Devinette : où le calendrier range-t-il ses vacances ? Dans son emploi du temps. Difficile à croire, mais lui aussi prend des congés.`,
                `${prefix}Devinette : pourquoi l’ordinateur a adopté un pingouin ? Parce qu’il cherchait une bonne fenêtre.`,
                `${prefix}Devinette : quelle est la différence entre ${subject} et une idée en direct ? Une idée peut se perdre en chemin.`
            ];
        } else if (category === 'jeu-de-mots') {
            candidates = [
                `${prefix}${pick(['Le pain', 'Le fromage', 'Le serveur', 'La souris', 'L’horloge'])} ${pick(['a démissionné', 'cherche sa moitié', 'a perdu son mot de passe', 'porte une cape', 'a ouvert une agence'])} : ${pick(['il voulait rester frais', 'c’était trop tranche', 'la souris avait déjà pris la souris', 'chaque seconde comptait', 'même les héros ont besoin de sauvegarde'])}.`,
                `${prefix}${subject} ? ${pick(['Joli mot.', 'Excellent jeu.', 'Ça mérite une majuscule.'])} ${pick(['Il vient de recevoir trois applaudissements en retard.', 'Le dictionnaire vient de demander une pause.', 'Même les virgules ont ri.'])}`,
                `${prefix}Je joue avec « ${subject} » : ${pick(['ça coupe court, ça coupe court aussi en cuisine.', 'c’est un mot si rond qu’il a besoin d’une roue.', 'c’est drôle jusqu’à la dernière lettre.'])}`
            ];
        } else if (category === 'absurdite') {
            candidates = [
                `${prefix}Aujourd’hui, ${subject} a demandé une facture au soleil. Le soleil a répondu qu’il avait déjà trop d’affaires brûlantes.`,
                `${prefix}Dans mon univers, les coussins ont organisé une réunion pour savoir qui allait porter les oreillers.`,
                `${prefix}Une idée vient de traverser la rue. Elle s’est perdue à mi-chemin et est devenue une théorie.`,
                `${prefix}Le chaos a réservé une table pour ${subject}. Deux chaises sont arrivées, mais aucune n’était sûre d’être réelle.`,
                `${prefix}Alerte absurde : les pingouins font du vélo. Ils ont pris les deux pieds dans le guidon.`
            ];
        } else {
            candidates = [
                `${prefix}${subject} arrive dans cette blague. À peine installé, il demande où est la sortie des bonnes idées.`,
                `${prefix}${pick(['Je note', 'Je retiens', 'Je valide'])} « ${subject} ». ${pick(['Cela fera une excellente anecdote pour le micro.', 'Même l’écran a levé un sourcil.', 'La blague suivante arrive avec une heure de retard.'])}`,
                `${prefix}Un spectateur dit « ${subject} », un autre écrit « suivant ». Le troisième a réservé un billet pour la morale.`,
                `${prefix}Voilà une réaction parfaite : ${subject}. On dirait un bouton qui lance une aventure sans manuel.`
            ];
        }

        if (tone === 'gentil') {
            candidates.push(`${prefix}C’est mignon : ${subject} aurait presque pu avoir sa propre petite fanfare.`);
        } else if (tone === 'sarcastique') {
            candidates.push(`${prefix}Ah oui, « ${subject} » : évidemment, cette idée était si originale qu’elle était déjà en tendance hier.`);
        } else if (tone === 'absurde') {
            candidates.push(`${prefix}Bon, pour « ${subject} », le café vient de demander ses congés. Personne ne sait où il est parti.`);
        } else {
            candidates.push(`${prefix}« ${subject} » entre sur scène. Les rideaux rient, le projecteur fait semblant de ne rien avoir vu.`);
        }

        for (let attempt = 0; attempt < 12; attempt++) {
            const text = pick(candidates);
            if (uniqueText(text)) return { text, tone, category };
        }
        return { text: `${prefix}Je garde cette blague dans mon tiroir à absurdités : elle sera parfaite au prochain direct.`, tone, category };
    }

    return Object.freeze({ generate, detectTone, detectCategory, tones, categories });
});
